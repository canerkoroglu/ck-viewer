import type { RuleLeaf, RuleNode, RuleCmp } from './query'

/**
 * Structured search syntax (SRCH-02):
 *   rating:>=4 tag:vacation person:"Alice" year:2025 camera:"X-T5" -tag:work label:red is:fav has:gps has:text
 *   month:2024-07 date:2024-07-01..2024-07-14 iso:>3200 f:<2.8 lens:50mm type:raw ext:cr3 place:Italy
 *   city:Rome country:IT folder:… name:IMG_ size:>10mb mp:>20 album:"Trip" event:12 faces:>2
 *   show:"Şebnem Ferah" cast:Ferah venue:"Küçük Çiftlik" (event details; Turkish- and diacritics-insensitive)
 * Remaining words become free text (FTS). Leading '-' (or `NOT`) negates a token. Unknown keys are kept as text.
 * Tokens are ANDed; `OR` between two tokens matches either (`person:Alice OR person:Bob`), and a comma list is an OR
 * within one key (`person:Alice,Bob`, `person:"Lee, Ann",Bob`). An explicit `AND` is accepted and ignored.
 */

export interface ParsedSearch {
  rules: RuleNode[]
  text: string
  /** Normalised chips for display (token → human label). */
  chips: { token: string; label: string; negated: boolean }[]
}

function tokenize(input: string): string[] {
  const out: string[] = []
  const value = `(?:"[^"]*"|'[^']*'|[^\\s,]+)`
  const re = new RegExp(`(-?[a-zA-Z_]+:${value}(?:,${value})*)|("[^"]*")|(\\S+)`, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(input))) out.push(m[0])
  return out
}

const unquote = (s: string) => s.replace(/^["']|["']$/g, '')

function cmpOf(v: string): { cmp: RuleCmp; rest: string } {
  const m = /^(>=|<=|!=|>|<|=)(.*)$/.exec(v)
  if (!m) return { cmp: '=', rest: v }
  return { cmp: m[1] as RuleCmp, rest: m[2] }
}

function sizeBytes(v: string): number | null {
  const m = /^([\d.]+)\s*(b|kb|k|mb|m|gb|g)?$/i.exec(v)
  if (!m) return null
  const n = Number(m[1])
  const unit = (m[2] ?? 'b').toLowerCase()
  const mul = unit.startsWith('g') ? 1024 ** 3 : unit.startsWith('m') ? 1024 ** 2 : unit.startsWith('k') ? 1024 : 1
  return Math.round(n * mul)
}

const LABELS = ['red', 'yellow', 'green', 'blue', 'purple']

function keyed(key: string, raw: string): RuleLeaf | RuleNode | null {
  const v = unquote(raw)
  const { cmp, rest } = cmpOf(v)
  const num = Number(rest)
  switch (key) {
    case 'rating':
    case 'stars':
    case 'r':
      return Number.isFinite(num) ? { field: 'rating', cmp, value: num } : null
    case 'tag':
    case 'tags':
    case 'keyword':
    case 'kw':
      return { field: 'tag', cmp: 'has', value: v }
    case 'person':
    case 'people':
    case 'who': {
      const names = listOf(raw)
      if (!names.length) return null
      return { field: 'person', cmp: 'has', value: names.length === 1 ? names[0] : names }
    }
    case 'year':
      return /^\d{4}$/.test(v) ? { field: 'taken', cmp: 'year', value: Number(v) } : null
    case 'month':
      return /^\d{4}-\d{1,2}$/.test(v) ? { field: 'taken', cmp: 'month', value: v } : null
    case 'day':
      return /^\d{4}-\d{1,2}-\d{1,2}$/.test(v) ? { field: 'taken', cmp: 'day', value: v } : null
    case 'date': {
      const range = /^(\d{4}-\d{1,2}-\d{1,2})\.\.(\d{4}-\d{1,2}-\d{1,2})$/.exec(v)
      if (range) {
        const a = Date.parse(range[1] + 'T00:00:00Z')
        const b = Date.parse(range[2] + 'T00:00:00Z') + 86400000
        return { field: 'taken', cmp: 'between', value: [a, b - 1] }
      }
      if (/^\d{4}$/.test(v)) return { field: 'taken', cmp: 'year', value: Number(v) }
      if (/^\d{4}-\d{1,2}$/.test(v)) return { field: 'taken', cmp: 'month', value: v }
      if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) return { field: 'taken', cmp: 'day', value: v }
      return null
    }
    case 'camera':
    case 'cam':
      return { field: 'camera', cmp: 'contains', value: v }
    case 'lens':
      return { field: 'lens', cmp: 'contains', value: v }
    case 'iso':
      return Number.isFinite(num) ? { field: 'iso', cmp, value: num } : null
    case 'f':
    case 'aperture':
      return Number.isFinite(num) ? { field: 'aperture', cmp, value: num } : null
    case 'focal':
    case 'mm':
      return Number.isFinite(Number(rest.replace(/mm$/i, ''))) ? { field: 'focal', cmp, value: Number(rest.replace(/mm$/i, '')) } : null
    case 'label':
    case 'color':
      return LABELS.includes(v.toLowerCase())
        ? { field: 'label', cmp: '=', value: v.toLowerCase() }
        : v === 'none'
          ? { field: 'label', cmp: 'is_null', value: null }
          : null
    case 'flag':
      return v === 'pick' || v === 'reject' ? { field: 'flag', cmp: '=', value: v } : v === 'none' ? { field: 'flag', cmp: 'is_null', value: null } : null
    case 'type':
    case 'kind':
      if (v === 'photo' || v === 'image') return { field: 'media_type', cmp: '=', value: 'image' }
      if (v === 'raw' || v === 'video') return { field: 'media_type', cmp: '=', value: v }
      return null
    case 'ext':
    case 'format':
      return { field: 'format', cmp: '=', value: v.toLowerCase().replace(/^\./, '') }
    case 'place':
    case 'where':
      return {
        op: 'or',
        rules: [
          { field: 'city', cmp: 'contains', value: v },
          { field: 'admin1', cmp: 'contains', value: v },
          { field: 'country', cmp: v.length <= 3 ? '=' : 'contains', value: v },
          { field: 'text', cmp: 'has', value: v }
        ]
      }
    case 'city':
      return { field: 'city', cmp: 'contains', value: v }
    case 'country':
      return { field: 'country', cmp: v.length <= 3 ? '=' : 'contains', value: v }
    case 'name':
    case 'file':
      return { field: 'filename', cmp: 'contains', value: v }
    case 'size': {
      const b = sizeBytes(rest)
      return b === null ? null : { field: 'size', cmp, value: b }
    }
    case 'mp':
      return Number.isFinite(num) ? { field: 'megapixels', cmp, value: num } : null
    case 'faces':
      return Number.isFinite(num) ? { field: 'face_count', cmp, value: num } : null
    case 'album':
      return { field: 'album', cmp: 'in', value: [Number.isFinite(num) && rest !== '' ? num : v] }
    case 'event':
      return Number.isFinite(num) ? { field: 'event', cmp: '=', value: num } : null
    case 'show':
    case 'performance':
      return v.trim() ? { field: 'event_name', cmp: 'contains', value: v } : null
    case 'cast':
    case 'performer': {
      const names = listOf(raw)
      if (!names.length) return null
      const rules: RuleLeaf[] = names.map((n) => ({ field: 'event_cast', cmp: 'contains', value: n }))
      return rules.length === 1 ? rules[0] : { op: 'or', rules }
    }
    case 'venue':
      return v.trim() ? { field: 'event_venue', cmp: 'contains', value: v } : null
    case 'is':
      if (v === 'fav' || v === 'favorite' || v === 'favourite') return { field: 'favorite', cmp: '=', value: true }
      if (v === 'pick' || v === 'picked') return { field: 'flag', cmp: '=', value: 'pick' }
      if (v === 'rejected' || v === 'reject') return { field: 'flag', cmp: '=', value: 'reject' }
      if (v === 'hidden') return { field: 'hidden', cmp: '=', value: true }
      if (v === 'missing') return { field: 'missing', cmp: '=', value: true }
      if (v === 'blurry') return { field: 'blur', cmp: '<', value: 40 }
      if (v === 'underexposed' || v === 'dark') return { field: 'exposure_quality', cmp: '=', value: 'under' }
      if (v === 'overexposed' || v === 'blown') return { field: 'exposure_quality', cmp: '=', value: 'over' }
      if (v === 'duplicate' || v === 'dup') return { field: 'duplicate', cmp: '=', value: 'any' }
      if (v === 'unrated') return { field: 'rating', cmp: '=', value: 0 }
      return null
    case 'has':
      if (v === 'gps' || v === 'location') return { field: 'has_gps', cmp: '=', value: true }
      if (v === 'faces' || v === 'face') return { field: 'has_faces', cmp: '=', value: true }
      if (v === 'unnamed') return { field: 'unnamed_faces', cmp: '=', value: true }
      if (v === 'text' || v === 'ocr') return { field: 'has_text', cmp: '=', value: true }
      return null
    case 'no':
      if (v === 'gps' || v === 'location') return { field: 'has_gps', cmp: '=', value: false }
      if (v === 'faces') return { field: 'has_faces', cmp: '=', value: false }
      if (v === 'text') return { field: 'has_text', cmp: '=', value: false }
      return null
  }
  return null
}

function describe(rule: RuleNode, token: string): string {
  if (!('field' in rule)) return token
  const v = Array.isArray(rule.value) ? rule.value.join('–') : String(rule.value)
  switch (rule.field) {
    case 'rating':
      return `★${rule.cmp === '=' ? '' : rule.cmp}${v}`
    case 'person':
      return `👤 ${Array.isArray(rule.value) ? rule.value.join(' or ') : v}`
    case 'tag':
      return `# ${v}`
    default:
      return token
  }
}

/** Comma list of (optionally quoted) values: `Alice,"Lee, Ann",'Bob'`. */
function listOf(raw: string): string[] {
  const out: string[] = []
  for (const m of raw.matchAll(/"([^"]*)"|'([^']*)'|([^,]+)/g)) {
    const s = (m[1] ?? m[2] ?? m[3]).trim()
    if (s) out.push(s)
  }
  return out
}

/** `a OR b`: positive person tokens merge into one list (one subquery); otherwise an OR group (flattened). */
function either(a: RuleNode, b: RuleNode): RuleNode {
  if ('field' in a && 'field' in b && a.field === 'person' && b.field === 'person' && a.cmp === 'has' && b.cmp === 'has')
    return { field: 'person', cmp: 'has', value: [a.value, b.value].flat() as (string | number)[] }
  return { op: 'or', rules: 'op' in a && a.op === 'or' ? [...a.rules, b] : [a, b] }
}

export function parseSearch(input: string): ParsedSearch {
  const rules: RuleNode[] = []
  const text: string[] = []
  const chips: ParsedSearch['chips'] = []
  // `OR` joins the previous rule with the next one; `NOT` negates the next token. Dangling operators stay text.
  let or = false
  let not = false
  let lastRule = false
  const flush = () => {
    if (or) text.push('OR')
    or = false
  }
  const add = (node: RuleNode, chip: ParsedSearch['chips'][number]) => {
    if (or && lastRule) {
      rules.push(either(rules.pop()!, node))
      const prev = chips.pop()!
      chips.push({ token: `${prev.token} OR ${chip.token}`, label: `${prev.label} or ${chip.label}`, negated: prev.negated && chip.negated })
    } else {
      rules.push(node)
      chips.push(chip)
    }
    or = false
    lastRule = true
  }
  for (const tok of tokenize(input.trim())) {
    if (tok === 'OR' && lastRule && !or && !not) {
      or = true
      continue
    }
    if (tok === 'AND' && lastRule && !or && !not) continue
    if (tok === 'NOT' && !not) {
      not = true
      continue
    }
    const neg = not || (tok.startsWith('-') && tok.length > 1)
    const body = tok.startsWith('-') && tok.length > 1 ? tok.slice(1) : tok
    const token = neg ? `-${body}` : body
    not = false
    const m = /^([a-zA-Z_]+):(.+)$/.exec(body)
    if (m) {
      const r = keyed(m[1].toLowerCase(), m[2])
      if (r) {
        const node: RuleNode = neg && 'field' in r && (r.field === 'tag' || r.field === 'person') ? { ...r, cmp: 'not_has' } : neg ? { op: 'not', rule: r } : r
        add(node, { token, label: describe(r, body), negated: neg })
        continue
      }
    }
    if (neg) {
      add({ field: 'text', cmp: 'not_has', value: unquote(body) }, { token, label: `−${unquote(body)}`, negated: true })
      continue
    }
    flush()
    lastRule = false
    text.push(unquote(tok))
  }
  flush()
  if (not) text.push('NOT')
  return { rules, text: text.join(' '), chips }
}

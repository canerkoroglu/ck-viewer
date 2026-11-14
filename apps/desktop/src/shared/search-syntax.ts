import type { RuleLeaf, RuleNode, RuleCmp } from './query'

/**
 * Structured search syntax (SRCH-02):
 *   rating:>=4 tag:vacation person:"Alice" year:2025 camera:"X-T5" -tag:work label:red is:fav has:gps
 *   month:2024-07 date:2024-07-01..2024-07-14 iso:>3200 f:<2.8 lens:50mm type:raw ext:cr3 place:Italy
 *   city:Rome country:IT folder:… name:IMG_ size:>10mb mp:>20 album:"Trip" event:12 faces:>2
 * Remaining words become free text (FTS). Leading '-' negates a token. Unknown keys are kept as text.
 */

export interface ParsedSearch {
  rules: RuleNode[]
  text: string
  /** Normalised chips for display (token → human label). */
  chips: { token: string; label: string; negated: boolean }[]
}

function tokenize(input: string): string[] {
  const out: string[] = []
  const re = /(-?[a-zA-Z_]+:(?:"[^"]*"|'[^']*'|\S+))|("[^"]*")|(\S+)/g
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
    case 'who':
      return { field: 'person', cmp: 'has', value: v }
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
      return LABELS.includes(v.toLowerCase()) ? { field: 'label', cmp: '=', value: v.toLowerCase() } : v === 'none' ? { field: 'label', cmp: 'is_null', value: null } : null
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
    case 'is':
      if (v === 'fav' || v === 'favorite' || v === 'favourite') return { field: 'favorite', cmp: '=', value: true }
      if (v === 'pick' || v === 'picked') return { field: 'flag', cmp: '=', value: 'pick' }
      if (v === 'rejected' || v === 'reject') return { field: 'flag', cmp: '=', value: 'reject' }
      if (v === 'hidden') return { field: 'hidden', cmp: '=', value: true }
      if (v === 'missing') return { field: 'missing', cmp: '=', value: true }
      if (v === 'blurry') return { field: 'blur', cmp: '<', value: 40 }
      if (v === 'duplicate' || v === 'dup') return { field: 'duplicate', cmp: '=', value: 'any' }
      if (v === 'unrated') return { field: 'rating', cmp: '=', value: 0 }
      return null
    case 'has':
      if (v === 'gps' || v === 'location') return { field: 'has_gps', cmp: '=', value: true }
      if (v === 'faces' || v === 'face') return { field: 'has_faces', cmp: '=', value: true }
      if (v === 'unnamed') return { field: 'unnamed_faces', cmp: '=', value: true }
      return null
    case 'no':
      if (v === 'gps' || v === 'location') return { field: 'has_gps', cmp: '=', value: false }
      if (v === 'faces') return { field: 'has_faces', cmp: '=', value: false }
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
      return `👤 ${v}`
    case 'tag':
      return `# ${v}`
    default:
      return token
  }
}

export function parseSearch(input: string): ParsedSearch {
  const rules: RuleNode[] = []
  const text: string[] = []
  const chips: ParsedSearch['chips'] = []
  for (const tok of tokenize(input.trim())) {
    const neg = tok.startsWith('-') && tok.length > 1
    const body = neg ? tok.slice(1) : tok
    const m = /^([a-zA-Z_]+):(.+)$/.exec(body)
    if (m) {
      const r = keyed(m[1].toLowerCase(), m[2])
      if (r) {
        const node: RuleNode =
          neg && 'field' in r && (r.field === 'tag' || r.field === 'person')
            ? { ...r, cmp: 'not_has' }
            : neg
              ? { op: 'not', rule: r }
              : r
        rules.push(node)
        chips.push({ token: tok, label: describe(r, body), negated: neg })
        continue
      }
    }
    if (neg) {
      rules.push({ field: 'text', cmp: 'not_has', value: unquote(body) })
      chips.push({ token: tok, label: `−${unquote(body)}`, negated: true })
      continue
    }
    text.push(unquote(tok))
  }
  return { rules, text: text.join(' '), chips }
}

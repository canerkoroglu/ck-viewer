import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { RuleLeaf } from '@shared/query'
import { foldText } from '@shared/event-details'
import { countryNamesAll } from './util'

/** Pure building blocks of the rule compiler (rules-sql.ts): value coercion and per-type comparison SQL. */

export interface Compiled {
  sql: string
  params: unknown[]
}

const NUM_CMP: Record<string, string> = { '=': '=', '!=': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=' }

export function bad(l: RuleLeaf): never {
  throw new RpcError('VALIDATION', t('core.search.rules.unsupported', { field: l.field, cmp: l.cmp }))
}

export const asNum = (l: RuleLeaf): number => {
  const n = typeof l.value === 'number' ? l.value : Number(l.value)
  if (!Number.isFinite(n)) bad(l)
  return n
}
export const asStr = (l: RuleLeaf): string => {
  if (typeof l.value !== 'string' && typeof l.value !== 'number') bad(l)
  return String(l.value)
}
export const asBool = (l: RuleLeaf): boolean => l.value === true || l.value === 1 || l.value === 'true' || l.value === 'yes'
export const asList = (l: RuleLeaf): (string | number)[] => (Array.isArray(l.value) ? l.value : [l.value as string | number])
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export function numeric(expr: string, l: RuleLeaf): Compiled {
  if (l.cmp === 'between') {
    const [a, b] = asList(l).map(Number)
    return { sql: `(${expr} BETWEEN ? AND ?)`, params: [a, b] }
  }
  if (l.cmp === 'is_null') return { sql: `${expr} IS NULL`, params: [] }
  if (l.cmp === 'not_null') return { sql: `${expr} IS NOT NULL`, params: [] }
  const op = NUM_CMP[l.cmp]
  if (!op) bad(l)
  return { sql: `${expr} ${op} ?`, params: [asNum(l)] }
}

export function textCmp(expr: string, l: RuleLeaf): Compiled {
  const v = asStr(l)
  switch (l.cmp) {
    case '=':
      return { sql: `${expr} = ? COLLATE NOCASE`, params: [v] }
    case '!=':
      return { sql: `coalesce(${expr}, '') <> ? COLLATE NOCASE`, params: [v] }
    case 'contains':
      return { sql: `${expr} LIKE ? ESCAPE '\\'`, params: [`%${likeEscape(v)}%`] }
    case 'starts':
      return { sql: `${expr} LIKE ? ESCAPE '\\'`, params: [`${likeEscape(v)}%`] }
    case 'is_null':
      return { sql: `${expr} IS NULL`, params: [] }
    case 'not_null':
      return { sql: `${expr} IS NOT NULL`, params: [] }
    default:
      return bad(l)
  }
}

/** Date bounds in "local as UTC" milliseconds (taken_local convention). */
function dateRange(l: RuleLeaf): [number, number] | null {
  const v = String(l.value)
  if (l.cmp === 'year') {
    const y = Number(v)
    return [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)]
  }
  if (l.cmp === 'month') {
    const m = /^(\d{4})-(\d{1,2})$/.exec(v)
    if (!m) return null
    return [Date.UTC(+m[1], +m[2] - 1, 1), Date.UTC(+m[1], +m[2], 1)]
  }
  if (l.cmp === 'day') {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v)
    if (!m) return null
    const s = Date.UTC(+m[1], +m[2] - 1, +m[3])
    return [s, s + 86400000]
  }
  return null
}

export function dateField(expr: string, l: RuleLeaf, localTime: boolean): Compiled {
  const r = dateRange(l)
  if (r) return { sql: `(${expr} >= ? AND ${expr} < ?)`, params: r }
  if (l.cmp === 'within_days') {
    const now = localTime ? Date.now() - new Date().getTimezoneOffset() * 60000 : Date.now()
    return { sql: `${expr} >= ?`, params: [now - asNum(l) * 86400000] }
  }
  return numeric(expr, l)
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** 'YYYY-MM-DD' from a date string or a local-as-UTC timestamp. */
function dayValue(l: RuleLeaf, v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString().slice(0, 10)
  if (typeof v === 'string' && DAY.test(v)) return v
  return bad(l)
}

/**
 * Condition on a 'YYYY-MM-DD' text column (event dates). Positive form only: callers negate `!=` / `is_null`
 * (`negate: true`) so photos without a row are handled by their subquery.
 */
export function dayCmp(expr: string, l: RuleLeaf): Compiled & { negate?: boolean } {
  if (l.cmp === 'is_null' || l.cmp === 'not_null') return { sql: `${expr} IS NOT NULL`, params: [], negate: l.cmp === 'is_null' }
  if (l.cmp === '=' || l.cmp === '!=') return { sql: `${expr} = ?`, params: [dayValue(l, l.value)], negate: l.cmp === '!=' }
  if (l.cmp === 'day') return { sql: `${expr} = ?`, params: [dayValue(l, String(l.value).replace(/-(\d)(?=-|$)/g, '-0$1'))] }
  const r = l.cmp === 'year' || l.cmp === 'month' ? dateRange(l) : null
  if (r) return { sql: `(${expr} >= ? AND ${expr} < ?)`, params: r.map((ms) => dayValue(l, ms)) }
  if (l.cmp === 'between') {
    const [a, b] = asList(l)
    return { sql: `(${expr} BETWEEN ? AND ?)`, params: [dayValue(l, a), dayValue(l, b)] }
  }
  if (l.cmp === 'within_days') {
    const now = Date.now() - new Date().getTimezoneOffset() * 60000
    return { sql: `${expr} >= ?`, params: [dayValue(l, now - asNum(l) * 86400000)] }
  }
  const op = NUM_CMP[l.cmp]
  if (!op || op === '<>') bad(l)
  return { sql: `${expr} ${op} ?`, params: [dayValue(l, l.value)] }
}

let countryNames: [string, string][] | null = null
/**
 * ISO 3166 alpha-2 codes whose ICU name in any UI language matches `text` (`country:Italy` and `country:İtalya`),
 * compared folded (case, diacritics, Turkish dotted/dotless i).
 */
export function countryCodes(text: string, mode: 'equals' | 'contains' | 'starts'): string[] {
  if (!countryNames) {
    countryNames = []
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const cc = String.fromCharCode(a, b)
        for (const name of countryNamesAll(cc)) countryNames.push([cc, foldText(name)])
      }
  }
  const key = foldText(text)
  const codes = countryNames.filter(([, n]) => (mode === 'equals' ? n === key : mode === 'starts' ? n.startsWith(key) : n.includes(key))).map(([cc]) => cc)
  return [...new Set(codes)]
}

/**
 * FTS5 query from free text: each token quoted, prefix-matched, AND-ed. unicode61 folds case and diacritics but keeps
 * the Turkish dotless ı / dotted İ apart from i, so such tokens also match their folded form ("Işık" → "isik"; event
 * details are indexed folded too).
 */
export function ftsQuery(text: string): string | null {
  const tokens = text
    .normalize('NFC')
    .split(/[\s,;]+/)
    .map((tok) => tok.replace(/["*^():]/g, '').trim())
    .filter(Boolean)
  if (!tokens.length) return null
  return tokens.map((tok) => (/[ıİ]/.test(tok) ? `("${tok}"* OR "${foldText(tok)}"*)` : `"${tok}"*`)).join(' AND ')
}

import { RpcError } from '@shared/rpc'
import { isLeaf, type RuleLeaf, type RuleNode, type BuiltinKey } from '@shared/query'

/**
 * Whitelist compiler: rule AST → parameterised SQL over `photos p` (DATABASE_DESIGN §8.3).
 * No user string is ever interpolated; values become bound parameters.
 */

export interface Compiled {
  sql: string
  params: unknown[]
}

const NUM_CMP: Record<string, string> = { '=': '=', '!=': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=' }

function bad(l: RuleLeaf): never {
  throw new RpcError('VALIDATION', `Unsupported rule ${l.field} ${l.cmp}`)
}

const asNum = (l: RuleLeaf): number => {
  const n = typeof l.value === 'number' ? l.value : Number(l.value)
  if (!Number.isFinite(n)) bad(l)
  return n
}
const asStr = (l: RuleLeaf): string => {
  if (typeof l.value !== 'string' && typeof l.value !== 'number') bad(l)
  return String(l.value)
}
const asBool = (l: RuleLeaf): boolean => l.value === true || l.value === 1 || l.value === 'true' || l.value === 'yes'
const asList = (l: RuleLeaf): (string | number)[] => (Array.isArray(l.value) ? l.value : [l.value as string | number])
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',')

function numeric(expr: string, l: RuleLeaf): Compiled {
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

function textCmp(expr: string, l: RuleLeaf): Compiled {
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

function dateField(expr: string, l: RuleLeaf, localTime: boolean): Compiled {
  const r = dateRange(l)
  if (r) return { sql: `(${expr} >= ? AND ${expr} < ?)`, params: r }
  if (l.cmp === 'within_days') {
    const now = localTime ? Date.now() - new Date().getTimezoneOffset() * 60000 : Date.now()
    return { sql: `${expr} >= ?`, params: [now - asNum(l) * 86400000] }
  }
  return numeric(expr, l)
}

const META = (col: string) => `(SELECT m.${col} FROM photo_metadata m WHERE m.photo_id = p.id)`
const LOC = (col: string) => `(SELECT l.${col} FROM photo_location l WHERE l.photo_id = p.id)`
const PRIMARY_FILE = (col: string) => `(SELECT f.${col} FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1)`

let countryNames: [string, string][] | null = null
/** ISO 3166 alpha-2 codes whose English (ICU) name matches `text`. */
function countryCodes(text: string, mode: 'equals' | 'contains' | 'starts'): string[] {
  if (!countryNames) {
    const dn = new Intl.DisplayNames(['en'], { type: 'region' })
    countryNames = []
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const cc = String.fromCharCode(a, b)
        try {
          const name = dn.of(cc)
          if (name && name !== cc) countryNames.push([cc, name.toLowerCase()])
        } catch {
          /* not a region code */
        }
      }
  }
  const t = text.toLowerCase().trim()
  return countryNames.filter(([, n]) => (mode === 'equals' ? n === t : mode === 'starts' ? n.startsWith(t) : n.includes(t))).map(([cc]) => cc)
}

/**
 * Tag ids by id, folded name, full path ('A|B' or 'A/B', compared segment-wise on name_fold so non-ASCII
 * case folding matches), or synonym.
 */
function tagIds(l: RuleLeaf): Compiled {
  const vals = asList(l)
  const ids = vals.filter((v): v is number => typeof v === 'number')
  const raw = vals.filter((v): v is string => typeof v === 'string').map((s) => s.normalize('NFC').trim())
  const names = raw.map((s) => s.toLowerCase())
  const parts: string[] = []
  const params: unknown[] = []
  if (ids.length) {
    parts.push(`id IN (${placeholders(ids.length)})`)
    params.push(...ids)
  }
  // Path-looking values are also tried as plain names (a tag may be named "AC/DC").
  if (names.length) {
    parts.push(`name_fold IN (${placeholders(names.length)})`)
    params.push(...names)
  }
  for (const n of names.filter((x) => /[|/]/.test(x))) {
    const segs = n.split(/\s*[|/]\s*/).filter(Boolean)
    parts.push(
      `(name_fold = ? AND (SELECT group_concat(a.name_fold, '|' ORDER BY c.depth DESC) FROM tag_closure c JOIN tags a ON a.id = c.ancestor_id WHERE c.descendant_id = tags.id) = ?)`
    )
    params.push(segs[segs.length - 1] ?? '', segs.join('|'))
  }
  if (raw.length) {
    parts.push(
      `EXISTS (SELECT 1 FROM json_each(tags.synonyms) j WHERE lower(j.value) IN (${placeholders(names.length)}) OR j.value IN (${placeholders(raw.length)}))`
    )
    params.push(...names, ...raw)
  }
  return { sql: `SELECT id FROM tags WHERE ${parts.join(' OR ') || '0'}`, params }
}

function personIds(l: RuleLeaf): Compiled {
  const vals = asList(l)
  const ids = vals.filter((v): v is number => typeof v === 'number')
  const names = vals.filter((v): v is string => typeof v === 'string').map((s) => s.normalize('NFC').toLowerCase())
  const parts: string[] = []
  const params: unknown[] = []
  if (ids.length) {
    parts.push(`id IN (${placeholders(ids.length)})`)
    params.push(...ids)
  }
  if (names.length) {
    parts.push(`name_fold IN (${placeholders(names.length)})`)
    params.push(...names)
  }
  return { sql: `SELECT id FROM people WHERE ${parts.join(' OR ') || '0'}`, params }
}

/** FTS5 query from free text: each token quoted, prefix-matched, AND-ed. */
export function ftsQuery(text: string): string | null {
  const tokens = text
    .normalize('NFC')
    .split(/[\s,;]+/)
    .map((t) => t.replace(/["*^():]/g, '').trim())
    .filter(Boolean)
  if (!tokens.length) return null
  return tokens.map((t) => `"${t}"*`).join(' AND ')
}

function leaf(l: RuleLeaf): Compiled {
  switch (l.field) {
    case 'rating':
      return numeric('p.rating', l)
    case 'label': {
      // 'none'/null mean "no label"; `!=`/not_null invert it.
      const none = l.cmp === 'is_null' || l.cmp === 'not_null' || l.value === null || l.value === 'none'
      if (none) return { sql: l.cmp === 'not_null' || l.cmp === '!=' ? 'p.color_label IS NOT NULL' : 'p.color_label IS NULL', params: [] }
      if (l.cmp === 'in') return { sql: `p.color_label IN (${placeholders(asList(l).length)})`, params: asList(l) }
      if (l.cmp === '!=') return { sql: `coalesce(p.color_label,'') <> ?`, params: [asStr(l)] }
      return { sql: 'p.color_label = ?', params: [asStr(l)] }
    }
    case 'flag': {
      const none = l.cmp === 'is_null' || l.cmp === 'not_null' || l.value === null || l.value === 'none'
      if (none) return { sql: l.cmp === 'not_null' || l.cmp === '!=' ? 'p.flag IS NOT NULL' : 'p.flag IS NULL', params: [] }
      if (l.cmp === '!=') return { sql: `coalesce(p.flag,'') <> ?`, params: [asStr(l)] }
      return { sql: 'p.flag = ?', params: [asStr(l)] }
    }
    case 'favorite':
      return { sql: 'p.favorite = ?', params: [asBool(l) ? 1 : 0] }
    case 'hidden':
      return { sql: 'p.hidden = ?', params: [asBool(l) ? 1 : 0] }
    case 'media_type':
      return l.cmp === 'in' ? { sql: `p.media_type IN (${placeholders(asList(l).length)})`, params: asList(l) } : textCmp('p.media_type', l)
    case 'format':
      if (l.cmp === 'in') return { sql: `p.format IN (${placeholders(asList(l).length)})`, params: asList(l).map((s) => String(s).toLowerCase()) }
      return { sql: l.cmp === '!=' ? 'p.format <> ?' : 'p.format = ?', params: [asStr(l).toLowerCase().replace(/^\./, '')] }
    case 'taken':
      return dateField('p.taken_local', l, true)
    case 'imported':
      return dateField('p.imported_at', l, false)
    case 'viewed':
      return dateField('p.last_viewed_at', l, false)
    case 'camera':
      return textCmp(`(SELECT trim(coalesce(m.camera_make,'') || ' ' || coalesce(m.camera_model,'')) FROM photo_metadata m WHERE m.photo_id = p.id)`, l)
    case 'lens':
      return textCmp(META('lens_model'), l)
    case 'iso':
      return numeric(META('iso'), l)
    case 'focal':
      return numeric(`coalesce(${META('focal_35mm')}, ${META('focal_mm')})`, l)
    case 'aperture':
      return numeric(META('f_number'), l)
    case 'exposure':
      return numeric(META('exposure_s'), l)
    case 'tag': {
      const t = tagIds(l)
      const sub = `SELECT pt.photo_id FROM photo_tags pt WHERE pt.status = 'accepted' AND pt.tag_id IN (${
        l.cmp === 'has_exact' ? t.sql : `SELECT c.descendant_id FROM tag_closure c WHERE c.ancestor_id IN (${t.sql})`
      })`
      return { sql: `p.id ${l.cmp === 'not_has' ? 'NOT IN' : 'IN'} (${sub})`, params: t.params }
    }
    case 'person': {
      const pp = personIds(l)
      return {
        sql: `p.id ${l.cmp === 'not_has' ? 'NOT IN' : 'IN'} (SELECT pp.photo_id FROM photo_people pp WHERE pp.person_id IN (${pp.sql}))`,
        params: pp.params
      }
    }
    case 'album': {
      // Numbers are album ids; strings match album names (case-insensitive), e.g. album:"Trip".
      const vals = asList(l)
      const ids = vals.filter((v): v is number => typeof v === 'number')
      const names = vals.filter((v): v is string => typeof v === 'string').map((s) => s.normalize('NFC').trim().toLowerCase())
      const byName = names.length ? ` OR ap.album_id IN (SELECT a.id FROM albums a WHERE lower(a.name) IN (${placeholders(names.length)}))` : ''
      return {
        sql: `p.id ${l.cmp === 'not_in' ? 'NOT IN' : 'IN'} (SELECT ap.photo_id FROM album_photos ap WHERE ap.album_id IN (${placeholders(ids.length)})${byName})`,
        params: [...ids, ...names]
      }
    }
    case 'folder': {
      const id = asNum(l)
      if (l.cmp === 'has_exact') return { sql: `p.id IN (SELECT f.photo_id FROM files f WHERE f.role = 'primary' AND f.folder_id = ?)`, params: [id] }
      return {
        sql: `p.id IN (SELECT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id JOIN folders t ON t.id = ?
              WHERE f.role = 'primary' AND d.root_id = t.root_id
              AND (t.rel_path = '' OR d.rel_path = t.rel_path OR (d.rel_path >= t.rel_path || '/' AND d.rel_path < t.rel_path || '0')))`,
        params: [id]
      }
    }
    case 'root':
      return {
        sql: `p.id IN (SELECT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id WHERE f.role = 'primary' AND d.root_id = ?)`,
        params: [asNum(l)]
      }
    case 'has_gps':
      return { sql: 'p.has_gps = ?', params: [asBool(l) ? 1 : 0] }
    case 'has_faces':
      return asBool(l) ? { sql: 'p.face_count > 0', params: [] } : { sql: 'coalesce(p.face_count, 0) = 0', params: [] }
    case 'face_count':
      return numeric('p.face_count', l)
    case 'unnamed_faces':
      return {
        sql: `${asBool(l) ? '' : 'NOT '}EXISTS (SELECT 1 FROM faces fa WHERE fa.photo_id = p.id AND fa.person_id IS NULL AND fa.assignment IN ('none','suggested'))`,
        params: []
      }
    case 'country': {
      const v = asStr(l)
      if (l.cmp === 'is_null' || l.cmp === 'not_null') return textCmp(LOC('country_cc'), l)
      if (v.length <= 3) {
        const sql = `${LOC('country_cc')} = ? COLLATE NOCASE`
        return l.cmp === '!=' ? { sql: `NOT coalesce(${sql}, 0)`, params: [v] } : { sql, params: [v] }
      }
      // Country names: match ISO codes whose English (ICU) name fits, plus the IPTC country field.
      // No matching code → previous behaviour (text comparison on the stored code).
      const positive: RuleLeaf = l.cmp === '!=' ? { ...l, cmp: '=' } : l
      const codes = countryCodes(v, l.cmp === 'contains' ? 'contains' : l.cmp === 'starts' ? 'starts' : 'equals')
      const loc = codes.length ? { sql: `${LOC('country_cc')} IN (${placeholders(codes.length)})`, params: codes } : textCmp(LOC('country_cc'), positive)
      const iptc = textCmp(META('iptc_country'), positive)
      const sql = `(coalesce(${loc.sql}, 0) OR coalesce(${iptc.sql}, 0))`
      return { sql: l.cmp === '!=' ? `NOT ${sql}` : sql, params: [...loc.params, ...iptc.params] }
    }
    case 'admin1':
      return textCmp(LOC('admin1'), l)
    case 'city':
      return textCmp(LOC('city'), l)
    case 'bbox': {
      const [minLat, minLon, maxLat, maxLon] = asList(l).map(Number)
      if ([minLat, minLon, maxLat, maxLon].some((n) => !Number.isFinite(n))) bad(l)
      if (minLon <= maxLon)
        return {
          sql: `p.id IN (SELECT g.photo_id FROM photo_geo g WHERE g.min_lat >= ? AND g.max_lat <= ? AND g.min_lon >= ? AND g.max_lon <= ?)`,
          params: [minLat, maxLat, minLon, maxLon]
        }
      // Crosses the antimeridian.
      return {
        sql: `p.id IN (SELECT g.photo_id FROM photo_geo g WHERE g.min_lat >= ? AND g.max_lat <= ? AND (g.min_lon >= ? OR g.max_lon <= ?))`,
        params: [minLat, maxLat, minLon, maxLon]
      }
    }
    case 'event':
      return { sql: 'p.event_id = ?', params: [asNum(l)] }
    case 'text': {
      const q = ftsQuery(asStr(l))
      if (!q) return { sql: '1', params: [] }
      return { sql: `p.id ${l.cmp === 'not_has' ? 'NOT IN' : 'IN'} (SELECT rowid FROM photos_fts WHERE photos_fts MATCH ?)`, params: [q] }
    }
    case 'filename':
      return textCmp(PRIMARY_FILE('name'), l)
    case 'size':
      return numeric(PRIMARY_FILE('size'), l)
    case 'width':
      return numeric('p.width', l)
    case 'height':
      return numeric('p.height', l)
    case 'megapixels':
      return numeric('(p.width * p.height / 1000000.0)', l)
    case 'blur':
      return numeric('p.blur_score', l)
    case 'duplicate': {
      const v = asStr(l)
      if (v === 'none')
        return {
          sql: `p.id NOT IN (SELECT dm.photo_id FROM duplicate_members dm JOIN duplicate_groups g ON g.id = dm.group_id WHERE g.resolved = 0)`,
          params: []
        }
      if (v === 'any')
        return { sql: `p.id IN (SELECT dm.photo_id FROM duplicate_members dm JOIN duplicate_groups g ON g.id = dm.group_id WHERE g.resolved = 0)`, params: [] }
      return {
        sql: `p.id IN (SELECT dm.photo_id FROM duplicate_members dm JOIN duplicate_groups g ON g.id = dm.group_id WHERE g.resolved = 0 AND g.kind = ?)`,
        params: [v]
      }
    }
    case 'ai_label':
      return { sql: `p.id IN (SELECT al.photo_id FROM ai_labels al WHERE al.label = ? AND al.score >= ?)`, params: [asStr(l), 0] }
    case 'missing':
      return {
        sql: `${asBool(l) ? '' : 'NOT '}EXISTS (SELECT 1 FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' AND f.status = 'missing')`,
        params: []
      }
    case 'ids': {
      const ids = asList(l).map(Number).filter(Number.isFinite)
      if (!ids.length) return { sql: '0', params: [] }
      return { sql: `p.id IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(ids)] }
    }
  }
  return bad(l)
}

export function compileRule(node: RuleNode, depth = 0): Compiled {
  if (depth > 20) throw new RpcError('VALIDATION', 'Rule nesting too deep')
  if (isLeaf(node)) return leaf(node)
  if (node.op === 'not') {
    const c = compileRule(node.rule, depth + 1)
    return { sql: `NOT (${c.sql})`, params: c.params }
  }
  if (!node.rules.length) return { sql: node.op === 'and' ? '1' : '0', params: [] }
  const parts = node.rules.map((r) => compileRule(r, depth + 1))
  return { sql: parts.map((p) => `(${p.sql})`).join(node.op === 'and' ? ' AND ' : ' OR '), params: parts.flatMap((p) => p.params) }
}

/** Built-in collections (COL-03/04) as rules. */
export function builtinRule(key: BuiltinKey): RuleNode | null {
  switch (key) {
    case 'all':
      return null
    case 'favorites':
      return { field: 'favorite', cmp: '=', value: true }
    case 'recent_imported':
      return { field: 'imported', cmp: 'within_days', value: 30 }
    case 'recent_viewed':
      return { field: 'viewed', cmp: 'not_null', value: null }
    case 'unrated':
      return {
        op: 'and',
        rules: [
          { field: 'rating', cmp: '=', value: 0 },
          { field: 'flag', cmp: '!=', value: 'reject' }
        ]
      }
    case 'picks':
      return { field: 'flag', cmp: '=', value: 'pick' }
    case 'rejected':
      return { field: 'flag', cmp: '=', value: 'reject' }
    case 'hidden':
      return { field: 'hidden', cmp: '=', value: true }
    case 'missing':
      return { field: 'missing', cmp: '=', value: true }
    case 'no_gps':
      return { field: 'has_gps', cmp: '=', value: false }
    case 'has_gps':
      return { field: 'has_gps', cmp: '=', value: true }
    case 'videos':
      return { field: 'media_type', cmp: '=', value: 'video' }
    case 'raw':
      return { field: 'media_type', cmp: '=', value: 'raw' }
    case 'unidentified_faces':
      return { field: 'unnamed_faces', cmp: '=', value: true }
    case 'blurry':
      return {
        op: 'and',
        rules: [
          { field: 'blur', cmp: '<', value: 40 },
          { field: 'media_type', cmp: '!=', value: 'video' }
        ]
      }
  }
}

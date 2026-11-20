import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { isLeaf, type RuleLeaf, type RuleNode, type BuiltinKey } from '@shared/query'
import { EXPOSURE_FLAG } from '@shared/exposure'
import { foldText } from '@shared/event-details'
import { fold, nameKey, qs } from './util'
import { asBool, asList, asNum, asStr, bad, countryCodes, dateField, dayCmp, ftsQuery, likeEscape, numeric, textCmp, type Compiled } from './rules-sql-base'

/**
 * Whitelist compiler: rule AST → parameterised SQL over `photos p` (DATABASE_DESIGN §8.3).
 * No user string is ever interpolated; values become bound parameters.
 */

const META = (col: string) => `(SELECT m.${col} FROM photo_metadata m WHERE m.photo_id = p.id)`
const LOC = (col: string) => `(SELECT l.${col} FROM photo_location l WHERE l.photo_id = p.id)`
const PRIMARY_FILE = (col: string) => `(SELECT f.${col} FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1)`

/**
 * Event details (photo_event_details / photo_event_cast, keys folded with foldText): `cond` filters the details (d) or
 * cast (c) rows; negated forms select photos without a matching row, so photos without any details match them too.
 */
const EVENT_SUB = { d: 'SELECT d.photo_id FROM photo_event_details d WHERE ', c: 'SELECT c.photo_id FROM photo_event_cast c WHERE ' } as const
const inEvent = (table: keyof typeof EVENT_SUB, cond: Compiled, negate = false): Compiled => ({
  sql: `p.id ${negate ? 'NOT IN' : 'IN'} (${EVENT_SUB[table]}${cond.sql})`,
  params: cond.params
})

/** Folded text comparison on an event column (`d.name_fold`, `c.name_fold`, …); Turkish- and diacritics-insensitive. */
function eventText(table: keyof typeof EVENT_SUB, col: string, l: RuleLeaf): Compiled {
  const key = () => foldText(asStr(l))
  switch (l.cmp) {
    case 'is_null':
    case 'not_null':
      return inEvent(table, { sql: `${col} IS NOT NULL`, params: [] }, l.cmp === 'is_null')
    case '=':
    case '!=':
      return inEvent(table, { sql: `${col} = ?`, params: [key()] }, l.cmp === '!=')
    case 'has':
    case 'not_has':
    case 'in':
    case 'not_in': {
      const keys = asList(l).map((v) => foldText(String(v)))
      return inEvent(table, { sql: `${col} IN (${qs(keys.length)})`, params: keys }, l.cmp === 'not_has' || l.cmp === 'not_in')
    }
    case 'contains':
      return inEvent(table, { sql: `${col} LIKE ? ESCAPE '\\'`, params: [`%${likeEscape(key())}%`] })
    case 'starts':
      return inEvent(table, { sql: `${col} LIKE ? ESCAPE '\\'`, params: [`${likeEscape(key())}%`] })
    default:
      return bad(l)
  }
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
    parts.push(`id IN (${qs(ids.length)})`)
    params.push(...ids)
  }
  // Path-looking values are also tried as plain names (a tag may be named "AC/DC").
  if (names.length) {
    parts.push(`name_fold IN (${qs(names.length)})`)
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
    parts.push(`EXISTS (SELECT 1 FROM json_each(tags.synonyms) j WHERE lower(j.value) IN (${qs(names.length)}) OR j.value IN (${qs(raw.length)}))`)
    params.push(...names, ...raw)
  }
  return { sql: `SELECT id FROM tags WHERE ${parts.join(' OR ') || '0'}`, params }
}

function personIds(l: RuleLeaf): Compiled {
  const vals = asList(l)
  const ids = vals.filter((v): v is number => typeof v === 'number')
  const names = vals.filter((v): v is string => typeof v === 'string').map(nameKey)
  const parts: string[] = []
  const params: unknown[] = []
  if (ids.length) {
    parts.push(`id IN (${qs(ids.length)})`)
    params.push(...ids)
  }
  if (names.length) {
    parts.push(`name_fold IN (${qs(names.length)})`)
    params.push(...names)
  }
  return { sql: `SELECT id FROM people WHERE ${parts.join(' OR ') || '0'}`, params }
}

function leaf(l: RuleLeaf): Compiled {
  switch (l.field) {
    case 'rating':
      return numeric('p.rating', l)
    case 'label': {
      // 'none'/null mean "no label"; `!=`/not_null invert it.
      const none = l.cmp === 'is_null' || l.cmp === 'not_null' || l.value === null || l.value === 'none'
      if (none) return { sql: l.cmp === 'not_null' || l.cmp === '!=' ? 'p.color_label IS NOT NULL' : 'p.color_label IS NULL', params: [] }
      if (l.cmp === 'in') return { sql: `p.color_label IN (${qs(asList(l).length)})`, params: asList(l) }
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
      return l.cmp === 'in' ? { sql: `p.media_type IN (${qs(asList(l).length)})`, params: asList(l) } : textCmp('p.media_type', l)
    case 'format':
      if (l.cmp === 'in') return { sql: `p.format IN (${qs(asList(l).length)})`, params: asList(l).map((s) => String(s).toLowerCase()) }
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
      const tags = tagIds(l)
      const sub = `SELECT pt.photo_id FROM photo_tags pt WHERE pt.status = 'accepted' AND pt.tag_id IN (${
        l.cmp === 'has_exact' ? tags.sql : `SELECT c.descendant_id FROM tag_closure c WHERE c.ancestor_id IN (${tags.sql})`
      })`
      return { sql: `p.id ${l.cmp === 'not_has' ? 'NOT IN' : 'IN'} (${sub})`, params: tags.params }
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
      const names = vals.filter((v): v is string => typeof v === 'string').map(fold)
      const byName = names.length ? ` OR ap.album_id IN (SELECT a.id FROM albums a WHERE lower(a.name) IN (${qs(names.length)}))` : ''
      return {
        sql: `p.id ${l.cmp === 'not_in' ? 'NOT IN' : 'IN'} (SELECT ap.photo_id FROM album_photos ap WHERE ap.album_id IN (${qs(ids.length)})${byName})`,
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
    case 'has_text':
      return {
        sql: `${asBool(l) ? '' : 'NOT '}EXISTS (SELECT 1 FROM ai_descriptions ad WHERE ad.photo_id = p.id AND ad.kind = 'ocr_text' AND ad.status <> 'rejected')`,
        params: []
      }
    case 'country': {
      const v = asStr(l)
      if (l.cmp === 'is_null' || l.cmp === 'not_null') return textCmp(LOC('country_cc'), l)
      if (v.length <= 3) {
        const sql = `${LOC('country_cc')} = ? COLLATE NOCASE`
        return l.cmp === '!=' ? { sql: `NOT coalesce(${sql}, 0)`, params: [v] } : { sql, params: [v] }
      }
      // Country names: match ISO codes whose ICU name in any UI language fits, plus the IPTC country field.
      // No matching code → previous behaviour (text comparison on the stored code).
      const positive: RuleLeaf = l.cmp === '!=' ? { ...l, cmp: '=' } : l
      const codes = countryCodes(v, l.cmp === 'contains' ? 'contains' : l.cmp === 'starts' ? 'starts' : 'equals')
      const loc = codes.length ? { sql: `${LOC('country_cc')} IN (${qs(codes.length)})`, params: codes } : textCmp(LOC('country_cc'), positive)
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
    case 'direction': {
      // Seeks ix_meta_gps_dir; a `between` whose min exceeds max is a range through north (e.g. 330..30).
      const sub = (cond: string) => `p.id IN (SELECT m.photo_id FROM photo_metadata m WHERE ${cond})`
      if (l.cmp === 'is_null') return { sql: `p.id NOT IN (SELECT m.photo_id FROM photo_metadata m WHERE m.gps_dir IS NOT NULL)`, params: [] }
      if (l.cmp === 'between') {
        const [a, b] = asList(l).map(Number)
        if (!Number.isFinite(a) || !Number.isFinite(b)) bad(l)
        if (a > b) return { sql: sub('(m.gps_dir >= ? OR m.gps_dir <= ?)'), params: [a, b] }
      }
      const c = numeric('m.gps_dir', l)
      return { sql: sub(c.sql), params: c.params }
    }
    case 'event':
      return { sql: 'p.event_id = ?', params: [asNum(l)] }
    case 'event_type': {
      if (l.cmp === 'is_null' || l.cmp === 'not_null') return inEvent('d', { sql: 'd.event_type IS NOT NULL', params: [] }, l.cmp === 'is_null')
      const types = asList(l).map(String)
      const neg = l.cmp === '!=' || l.cmp === 'not_in'
      if (!neg && l.cmp !== '=' && l.cmp !== 'in') bad(l)
      return inEvent('d', { sql: `d.event_type IN (${qs(types.length)})`, params: types }, neg)
    }
    case 'event_name':
      return eventText('d', 'd.name_fold', l)
    case 'event_venue':
      return eventText('d', 'd.venue_fold', l)
    case 'event_city':
      return eventText('d', 'd.city_fold', l)
    case 'event_cast':
      return eventText('c', 'c.name_fold', l)
    case 'event_date': {
      const c = dayCmp('d.event_date', l)
      return inEvent('d', c, c.negate)
    }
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
    case 'exposure_quality': {
      // Same 0–1 severity cut-off the search tokens and the inspector use (shared/exposure.ts).
      const v = asStr(l)
      const cond =
        v === 'under'
          ? `p.exposure_under >= ${EXPOSURE_FLAG}`
          : v === 'over'
            ? `p.exposure_over >= ${EXPOSURE_FLAG}`
            : v === 'ok'
              ? `(p.exposure_under < ${EXPOSURE_FLAG} AND p.exposure_over < ${EXPOSURE_FLAG})`
              : bad(l)
      if (l.cmp === '=') return { sql: cond, params: [] }
      if (l.cmp === '!=') return { sql: `NOT coalesce(${cond}, 0)`, params: [] }
      return bad(l)
    }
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
    case 'ai_label': {
      // Value: 'label' (any stored score) or ['label', minScore] with minScore 0–1 (calibrated zero-shot score).
      const [label, min] = Array.isArray(l.value) ? l.value : [l.value, 0]
      const minScore = Number(min)
      if (typeof label !== 'string' || !label.trim() || !Number.isFinite(minScore)) bad(l)
      return {
        sql: `p.id IN (SELECT al.photo_id FROM ai_labels al WHERE al.label = ? AND al.score >= ?)`,
        params: [label.trim().toLowerCase(), Math.min(1, Math.max(0, minScore))]
      }
    }
    case 'custom_label': {
      if (l.cmp === 'is_null' || l.cmp === 'not_null')
        return { sql: `${l.cmp === 'is_null' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM photo_custom_labels pcl WHERE pcl.photo_id = p.id)`, params: [] }
      const vals = asList(l)
      const ids = vals.filter((v): v is number => typeof v === 'number')
      const names = vals.filter((v): v is string => typeof v === 'string').map((s) => fold(s.trim()))
      const neg = l.cmp === 'not_has' || l.cmp === '!=' || l.cmp === 'not_in'
      return {
        sql: `p.id ${neg ? 'NOT IN' : 'IN'} (SELECT pcl.photo_id FROM photo_custom_labels pcl WHERE pcl.label_id IN
               (SELECT id FROM custom_labels WHERE id IN (${qs(ids.length)}) OR name_fold IN (${qs(names.length)})))`,
        params: [...ids, ...names]
      }
    }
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
  if (depth > 20) throw new RpcError('VALIDATION', t('core.search.rules.tooDeep'))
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

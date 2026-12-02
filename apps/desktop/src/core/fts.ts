import { core } from './ctx'
import { log } from '../node/log'

/**
 * FTS indexer: drains fts_dirty and rebuilds photos_fts rows (DATABASE_DESIGN §5.10).
 * Eventually consistent (≤ ~1 s lag).
 */

interface FtsRow {
  id: number
  name: string | null
  folder: string | null
  title: string | null
  caption: string | null
  tags: string | null
  people: string | null
  places: string | null
  camera: string | null
  ai_text: string | null
}

const BUILD_SQL = `
  SELECT p.id,
    (SELECT f.name FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) AS name,
    (SELECT d.rel_path || ' ' || r.display_name FROM files f JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id
      WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) AS folder,
    p.title, p.caption,
    (SELECT group_concat(replace(t.path, '|', ' '), ' ') FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
      WHERE pt.photo_id = p.id AND pt.status = 'accepted') AS tags,
    (SELECT group_concat(pe.name, ' ') FROM photo_people pp JOIN people pe ON pe.id = pp.person_id WHERE pp.photo_id = p.id) AS people,
    (SELECT trim(coalesce(l.landmark,'') || ' ' || coalesce(l.city,'') || ' ' || coalesce(l.admin2,'') || ' ' || coalesce(l.admin1,'') || ' ' ||
       coalesce(l.country_cc,'')) FROM photo_location l WHERE l.photo_id = p.id)
      || ' ' || coalesce((SELECT coalesce(m.iptc_city,'') || ' ' || coalesce(m.iptc_state,'') || ' ' || coalesce(m.iptc_country,'')
                          FROM photo_metadata m WHERE m.photo_id = p.id), '')
      || ' ' || coalesce((SELECT e.title || ' ' || coalesce(e.place_name, '') FROM events e WHERE e.id = p.event_id), '') AS places,
    (SELECT trim(coalesce(m.camera_make,'') || ' ' || coalesce(m.camera_model,'') || ' ' || coalesce(m.lens_model,''))
      FROM photo_metadata m WHERE m.photo_id = p.id) AS camera,
    (SELECT group_concat(a.text, ' ') FROM ai_descriptions a WHERE a.photo_id = p.id AND a.status <> 'rejected') AS ai_text
  FROM photos p WHERE p.id IN (SELECT value FROM json_each(?))`

/** Extra FTS text contributors (e.g. country names from the geocoder). Return text per photo id. */
type Contributor = (ids: number[]) => Map<number, string>
const contributors: Contributor[] = []
export function addFtsContributor(fn: Contributor): void {
  contributors.push(fn)
}

export function drainFts(max = 1000): number {
  const ids = core.sql.col('SELECT photo_id FROM fts_dirty LIMIT ?', max)
  if (!ids.length) return 0
  const rows = core.sql.db.prepare<unknown[], FtsRow>(BUILD_SQL).all(JSON.stringify(ids))
  const extra = contributors.map((c) => c(ids))
  const del = core.sql.q('DELETE FROM photos_fts WHERE rowid = ?')
  const ins = core.sql.q('INSERT INTO photos_fts(rowid, name, folder, title, caption, tags, people, places, camera, ai_text) VALUES (?,?,?,?,?,?,?,?,?,?)')
  const clear = core.sql.q('DELETE FROM fts_dirty WHERE photo_id = ?')
  core.sql.tx(() => {
    for (const r of rows) {
      const more = extra.map((m) => m.get(r.id) ?? '').join(' ')
      del.run(r.id)
      ins.run(
        r.id,
        r.name,
        r.folder?.replace(/[/_-]/g, ' ') ?? null,
        r.title,
        r.caption,
        r.tags,
        r.people,
        `${r.places ?? ''} ${more}`.trim(),
        r.camera,
        r.ai_text
      )
    }
    for (const id of ids) clear.run(id)
  })
  return ids.length
}

let timer: ReturnType<typeof setInterval> | null = null
export function startFtsIndexer(): void {
  timer = setInterval(() => {
    try {
      drainFts()
    } catch (err) {
      log.error('fts drain failed', err)
    }
  }, 800)
  timer.unref?.()
}

import type { HandlerModule } from '@shared/contract'
import type { ShowGroupDTO } from '@shared/contract/shows'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import {
  EMPTY_EVENT_DETAILS,
  countryTags,
  dayOfLocal,
  foldText,
  isEmptyDetails,
  normDetails,
  sameDetails,
  showRule,
  type EventDetails
} from '@shared/event-details'
import { core } from '../ctx'
import { addFtsContributor } from '../fts'
import { afterUserChange } from '../mutate'
import { registerSourceCompiler, resolveSelection } from '../query'
import { likeEscape } from '../rules-sql-base'
import { readDetails, readMany, writeDetails, xmpFieldsDiffer } from '../shows/store'
import { pushUndo } from '../undo'

/**
 * Event details ("Shows"): per-photo performance details with bulk edit + undo, autocomplete, the Shows sidebar
 * groups (`show` source) and free-text indexing. XMP sync of the owned fields runs through core/xmp (user_rev).
 */

const plural = (count: number) => t('common.photos', { count })

/** Store `values` (null = no details); photos whose XMP-relevant fields change get a user edit so the sidecar follows. */
function apply(values: Map<number, EventDetails | null>, current: Map<number, EventDetails | null>): void {
  const now = Date.now()
  const bump = core.sql.q('UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?')
  const exists = core.sql.q('SELECT 1 FROM photos WHERE id = ?')
  core.sql.tx(() => {
    for (const [id, d] of values) {
      // Removed since the edit (undo/redo later): nothing to restore.
      if (!exists.get(id)) continue
      writeDetails(core.sql.db, id, d, now)
      if (xmpFieldsDiffer(current.get(id) ?? null, d)) bump.run(now, id)
    }
  })
}

/** Change the details of `ids` to `nextOf(prev)` as one undo step; returns the photos that changed. */
async function change(ids: number[], nextOf: (prev: EventDetails | null, id: number) => EventDetails, label: string): Promise<number> {
  const prev = readMany(ids)
  const before = new Map<number, EventDetails | null>()
  const after = new Map<number, EventDetails | null>()
  for (const id of ids) {
    const p = prev.get(id) ?? null
    const n = nextOf(p, id)
    const next = isEmptyDetails(n) ? null : n
    if (sameDetails(p, next)) continue
    before.set(id, p)
    after.set(id, next)
  }
  if (!after.size) return 0
  apply(after, before)
  const changed = [...after.keys()]
  pushUndo({
    label,
    undo: async () => {
      apply(before, after)
      await afterUserChange(changed)
    },
    redo: async () => {
      apply(after, before)
      await afterUserChange(changed)
    }
  })
  await afterUserChange(changed)
  return changed.length
}

/** Capture day ('YYYY-MM-DD') per photo with a capture time. */
function captureDays(ids: number[]): Map<number, string> {
  const rows = core.sql.all<{ id: number; taken_local: number }>(
    'SELECT id, taken_local FROM photos WHERE taken_local IS NOT NULL AND id IN (SELECT value FROM json_each(?))',
    JSON.stringify(ids)
  )
  return new Map(rows.map((r) => [r.id, dayOfLocal(r.taken_local)]))
}

const SUGGEST = {
  name: { table: 'photo_event_details', value: 'event_name', key: 'name_fold' },
  venue: { table: 'photo_event_details', value: 'event_venue', key: 'venue_fold' },
  city: { table: 'photo_event_details', value: 'event_city', key: 'city_fold' },
  country: { table: 'photo_event_details', value: 'event_country', key: 'lower(event_country)' },
  cast: { table: 'photo_event_cast', value: 'name', key: 'name_fold' }
} as const

const GROUPS = `FROM photo_event_details d JOIN photos p ON p.id = d.photo_id AND p.hidden = 0
  WHERE d.name_fold IS NOT NULL GROUP BY d.name_fold, d.event_date, d.venue_fold`

export const handlers: HandlerModule = {
  'shows.get': ({ id }) => readDetails(core.sql.db, id),

  async 'shows.set'({ sel, fillDate, ...fields }) {
    const ids = resolveSelection(sel)
    const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<EventDetails>
    const days = fillDate ? captureDays(ids) : null
    const n = await change(
      ids,
      (prev, id) => {
        const d = normDetails({ ...(prev ?? EMPTY_EVENT_DETAILS), ...patch })
        // The editor's default date: the capture day, for photos that now have details.
        if (days && !d.date && !isEmptyDetails(d)) d.date = days.get(id) ?? null
        return d
      },
      t('core.photo.eventDetails.editUndo', { photos: plural(ids.length) })
    )
    return { count: n, undoable: n > 0, label: n ? t('core.photo.eventDetails.updated', { photos: plural(n) }) : t('core.photo.eventDetails.unchanged') }
  },

  async 'shows.applyToEvent'({ photoId }) {
    const eventId = core.sql.val<number | null>('SELECT event_id FROM photos WHERE id = ?', photoId)
    if (eventId === undefined) throw new RpcError('NOT_FOUND', t('core.photo.notFound'))
    if (eventId === null) throw new RpcError('VALIDATION', t('core.photo.eventDetails.noEvent'))
    const src = readDetails(core.sql.db, photoId)
    if (!src) throw new RpcError('VALIDATION', t('core.photo.eventDetails.nothingToCopy'))
    const ids = core.sql.col('SELECT id FROM photos WHERE event_id = ?', eventId)
    const n = await change(ids, () => src, t('core.photo.eventDetails.applyUndo', { photos: plural(ids.length) }))
    return { count: n, undoable: n > 0, label: t('core.photo.eventDetails.applied', { photos: plural(n) }) }
  },

  'shows.suggest'({ field, q, limit }) {
    const s = SUGGEST[field]
    const key = field === 'country' ? q.trim().toLowerCase() : foldText(q)
    return core.sql.col<string>(
      `SELECT min(${s.value}) FROM ${s.table} WHERE ${s.key} IS NOT NULL AND ${s.key} LIKE ? ESCAPE '\\'
       GROUP BY ${s.key} ORDER BY instr(${s.key}, ?) <> 1, count(*) DESC, min(${s.value}) LIMIT ?`,
      `%${likeEscape(key)}%`,
      key,
      limit ?? 12
    )
  },

  'shows.list'({ limit }) {
    const items = core.sql.all<ShowGroupDTO>(
      `SELECT min(d.event_name) AS name, d.event_date AS date, min(d.event_venue) AS venue, min(d.event_city) AS city,
         max(d.event_type) AS type, count(*) AS count ${GROUPS}
       ORDER BY d.event_date IS NULL, d.event_date DESC, count(*) DESC LIMIT ?`,
      limit ?? 200
    )
    const total = core.sql.val<number>(`SELECT count(*) FROM (SELECT 1 ${GROUPS})`) ?? 0
    return { items, total }
  }
}

export function init(): void {
  registerSourceCompiler('show', (src) => {
    if (src.kind !== 'show') return {}
    return { rule: showRule(src), label: src.name, order: 'p.taken_local ASC, p.id ASC' }
  })
  // Free text finds photos by event name, cast, venue, city and country — also typed without Turkish letters or accents.
  addFtsContributor((ids) => {
    const out = new Map<number, string>()
    for (const [id, d] of readMany(ids)) {
      const raw = [d.name, ...d.cast, d.venue, d.city, d.country, countryTags(d.country).name].filter(Boolean).join(' ')
      const folded = foldText(raw)
      out.set(id, folded === raw.toLowerCase() ? raw : `${raw} ${folded}`)
    }
    return out
  })
}

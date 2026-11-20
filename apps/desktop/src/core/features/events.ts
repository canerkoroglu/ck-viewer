import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type { EventDTO } from '@shared/contract/events'
import { core } from '../ctx'
import { countryNameOf } from '../util'
import { initEventsAuto, touchEvents } from '../events'
import { recomputeEvents } from '../events/store'
import { onLocationsChanged } from '../geo/locations'

/** Automatic events/trips — feature module (handlers + init). */

interface EventRow {
  id: number
  kind: 'event' | 'trip'
  title: string
  auto_title: string | null
  user_title: number
  start_local: number
  end_local: number
  day_count: number
  photo_count: number
  cover_photo_id: number | null
  cover_tv: number | null
  country_cc: string | null
  place_name: string | null
  center_lat: number | null
  center_lon: number | null
  distance_km: number | null
}

const SELECT = `SELECT e.*, p.thumb_rev AS cover_tv FROM events e LEFT JOIN photos p ON p.id = e.cover_photo_id`

function dto(r: EventRow): EventDTO {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    userTitle: !!r.user_title,
    autoTitle: r.auto_title,
    start: r.start_local,
    end: r.end_local,
    dayCount: r.day_count,
    photoCount: r.photo_count,
    coverPhotoId: r.cover_photo_id,
    coverTv: r.cover_tv ?? 0,
    countryCode: r.country_cc,
    country: r.country_cc ? (countryNameOf(r.country_cc) ?? r.country_cc) : null,
    placeName: r.place_name,
    center: r.center_lat !== null && r.center_lon !== null ? { lat: r.center_lat, lon: r.center_lon } : null,
    distanceKm: r.distance_km
  }
}

const getEvent = (id: number): EventDTO | null => {
  const r = core.sql.get<EventRow>(`${SELECT} WHERE e.id = ?`, id)
  return r ? dto(r) : null
}

export const handlers: HandlerModule = {
  'events.list': ({ kind, year, offset, limit }) => {
    const where: string[] = []
    const params: (string | number)[] = []
    if (kind !== 'all') {
      where.push('e.kind = ?')
      params.push(kind)
    }
    if (year !== undefined) {
      where.push('e.end_local >= ? AND e.start_local < ?')
      params.push(Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1))
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total =
      core.sql.db
        .prepare<unknown[], number>(`SELECT count(*) AS n FROM events e ${w}`)
        .pluck()
        .get(...params) ?? 0
    const rows = core.sql.db.prepare<unknown[], EventRow>(`${SELECT} ${w} ORDER BY e.start_local DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
    return { items: rows.map(dto), total }
  },
  'events.get': ({ id }) => getEvent(id),
  'events.rename': ({ id, title }) => {
    const row = core.sql.get<{ auto_title: string | null; title: string }>('SELECT auto_title, title FROM events WHERE id = ?', id)
    if (!row) throw new RpcError('NOT_FOUND', t('core.events.notFound'))
    const name = title.trim()
    if (name) core.sql.q('UPDATE events SET title = ?, user_title = 1 WHERE id = ?').run(name, id)
    else core.sql.q('UPDATE events SET title = coalesce(auto_title, title), user_title = 0 WHERE id = ?').run(id)
    core.emit('events.changed', {})
    return getEvent(id)
  },
  'events.recompute': () => {
    const r = recomputeEvents()
    return { events: r.events, trips: r.trips }
  }
}

export function init(): void {
  initEventsAuto()
  onLocationsChanged(touchEvents)
}

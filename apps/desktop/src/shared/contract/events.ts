import { z } from 'zod'
import { def } from './def'

/** Automatic events/trips. */

export interface EventDTO {
  id: number
  kind: 'event' | 'trip'
  title: string
  /** True when the user renamed it (kept across recomputes). */
  userTitle: boolean
  /** Generated title (shown as a hint when renamed). */
  autoTitle: string | null
  /** taken_local range (wall clock as UTC ms). */
  start: number
  end: number
  dayCount: number
  photoCount: number
  coverPhotoId: number | null
  coverTv: number
  countryCode: string | null
  country: string | null
  placeName: string | null
  center: { lat: number; lon: number } | null
  /** Distance of the center from home. */
  distanceKm: number | null
}

export interface EventsListDTO {
  items: EventDTO[]
  total: number
}

export const eventsMethods = {
  'events.list': def<EventsListDTO>()(
    z
      .object({
        kind: z.enum(['all', 'event', 'trip']).default('all'),
        year: z.number().int().optional(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(2000).default(500)
      })
      .strict()
  ),
  'events.get': def<EventDTO | null>()(z.object({ id: z.number().int() }).strict()),
  /** Rename; an empty title restores the automatic one. */
  'events.rename': def<EventDTO | null>()(z.object({ id: z.number().int(), title: z.string().max(200) }).strict()),
  /** Full recompute (also runs automatically). */
  'events.recompute': def<{ events: number; trips: number }>()(z.object({}).strict())
}

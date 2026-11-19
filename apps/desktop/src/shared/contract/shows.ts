import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'
import type { MutationResult } from './photo'
import { EVENT_CAST_MAX, EVENT_TEXT_MAX, EVENT_TYPES, isEventDate, type EventDetails, type EventType } from '../event-details'

/** Event details of photos ("Shows": concerts, plays, festivals, matches, talks) — shared/event-details.ts. */

/** One "Shows" sidebar entry: photos sharing event name + date + venue (folded). */
export interface ShowGroupDTO {
  name: string
  date: string | null
  venue: string | null
  city: string | null
  /** Most frequent type in the group. */
  type: EventType | null
  count: number
}

const Text = z.string().max(EVENT_TEXT_MAX).nullable().optional()

/** Fields to change; omitted fields stay as they are, null / empty clears. */
const Patch = {
  type: z.enum(EVENT_TYPES).nullable().optional(),
  name: Text,
  cast: z.array(z.string().max(EVENT_TEXT_MAX)).max(EVENT_CAST_MAX).optional(),
  date: z.string().refine(isEventDate, 'Expected a date YYYY-MM-DD').nullable().optional(),
  venue: Text,
  city: Text,
  country: Text
}

export const showsMethods = {
  /** One photo's event details (null: none). */
  'shows.get': def<EventDetails | null>()(z.object({ id: Id }).strict()),
  /**
   * Set event fields on every selected photo (one undo step). `fillDate`: photos that end up with details but no date
   * get their capture date (the editor's default).
   */
  'shows.set': def<MutationResult>()(z.object({ sel: SelectionSchema, ...Patch, fillDate: z.boolean().optional() }).strict()),
  /** Copy one photo's event details to every photo of its automatic event (events feature). */
  'shows.applyToEvent': def<MutationResult>()(z.object({ photoId: Id }).strict()),
  /** Autocomplete from existing values (most used first; prefix matches before inner matches). */
  'shows.suggest': def<string[]>()(
    z
      .object({ field: z.enum(['name', 'cast', 'venue', 'city', 'country']), q: z.string().max(200), limit: z.number().int().min(1).max(50).optional() })
      .strict()
  ),
  /** "Shows" sidebar: groups by event name + date + venue, newest first. */
  'shows.list': def<{ items: ShowGroupDTO[]; total: number }>()(z.object({ limit: z.number().int().min(1).max(5000).optional() }).strict())
}

import { z } from 'zod'
import { def } from './def'
import type { RuleNode, Source } from '../query'
import type { EventDTO } from './events'

/** "For You" start screen (On this day, trips, this month N years ago, people, best of) + saved-search helpers. */

export interface MemoryCoverDTO {
  id: number
  /** thumb_rev (cache-busting version for ck://thumb). */
  tv: number
}

export interface MemoryCardDTO {
  key: string
  kind: 'on_this_day' | 'event' | 'month' | 'person' | 'best'
  title: string
  /** taken_local range covered by the card (wall clock as UTC ms, end exclusive). */
  start: number
  end: number
  count: number
  /** 2–4 cover photos, best first (picks, favorites, rating, sharpness; spread in time). */
  covers: MemoryCoverDTO[]
  /** Click target: grid source, extra rules applied as filters, nav label. */
  source: Source
  rules: RuleNode | null
  label: string
  /** Years before `today` (on this day / this month cards). */
  yearsAgo?: number
  /** Person cards: face crop for the avatar. */
  faceId?: number | null
  /** Event cards: the event (title, place, trip info). */
  event?: EventDTO
}

export interface MemoriesHomeDTO {
  today: string
  /** On this day (±1 day) in previous years, newest year first. */
  onThisDay: MemoryCardDTO[]
  /** Every on-this-day year combined (null when none). */
  onThisDayAll: MemoryCardDTO | null
  trips: MemoryCardDTO[]
  /** This month N years ago, newest first. */
  months: MemoryCardDTO[]
  people: MemoryCardDTO[]
  bestOf: MemoryCardDTO | null
  /** Photos (not hidden) in the library. */
  libraryCount: number
}

export interface ImportSessionDTO {
  /** imported_at bounds (UTC ms) of the latest import session. */
  start: number
  end: number
  count: number
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const memoriesMethods = {
  /** `today` is the renderer's local date (YYYY-MM-DD); taken dates are wall clock. */
  'memories.home': def<MemoriesHomeDTO>()(z.object({ today: Day }).strict()),
  /** Latest import session: photos added with no gap longer than 30 minutes before the newest one. */
  'memories.lastImport': def<ImportSessionDTO | null>()(z.object({}).strict())
}

import { z } from 'zod'
import { SourceSchema } from '@shared/query'
import { VIEW_KEYS } from '../../stores/session'
import { GROUPS, type Dest } from './results'
import { SavedRefSchema } from './saved'

/** Go to recents: the last picks (newest first) in localStorage; they head the empty listing and boost ranking. */

const RECENT_KEY = 'ck.goto.recent'
const MAX_RECENT = 12

const DestSchema: z.ZodType<Dest> = z.object({
  key: z.string(),
  group: z.enum(GROUPS),
  label: z.string(),
  sub: z.string().optional(),
  count: z.number().nullable().optional(),
  view: z.enum(VIEW_KEYS),
  source: SourceSchema,
  folder: z.object({ rootId: z.number(), ancestors: z.array(z.number()), folderId: z.number() }).optional(),
  saved: SavedRefSchema.optional()
})

/** Stored recents; malformed storage or entries are dropped. */
export function parseRecent(raw: string | null): Dest[] {
  let v: unknown
  try {
    v = JSON.parse(raw ?? '[]')
  } catch {
    // Corrupt storage (hand-edited / truncated): start over with no recents.
    return []
  }
  if (!Array.isArray(v)) return []
  return v.flatMap((d) => {
    const r = DestSchema.safeParse(d)
    return r.success ? [r.data] : []
  })
}

/** `d` moved to the front (only its serializable fields), capped. */
export function withRecent(list: Dest[], d: Dest): Dest[] {
  const keep: Dest = {
    key: d.key,
    group: d.group,
    label: d.label,
    sub: d.sub,
    count: d.count,
    view: d.view,
    source: d.source,
    folder: d.folder,
    saved: d.saved
  }
  return [keep, ...list.filter((r) => r.key !== d.key)].slice(0, MAX_RECENT)
}

export const loadRecent = (): Dest[] => parseRecent(localStorage.getItem(RECENT_KEY))

export function pushRecent(d: Dest): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify(withRecent(loadRecent(), d)))
}

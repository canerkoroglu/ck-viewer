import { z } from 'zod'

/** Validation of browsing-UX preferences persisted in localStorage (pure: no storage access here). */

/** JSON from storage, or `undefined` when missing or corrupt (corrupt prefs fall back to defaults). */
export function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined // hand-edited / truncated value: treat as unset
  }
}

const SlideshowOptionsSchema = z.object({
  /** Seconds per photo. */
  interval: z.number().min(1).max(120).catch(5),
  shuffle: z.boolean().catch(false),
  loop: z.boolean().catch(true),
  transition: z.enum(['crossfade', 'none']).catch('crossfade'),
  captions: z.boolean().catch(true)
})

export type SlideshowOptions = z.infer<typeof SlideshowOptionsSchema>

export const DEFAULT_SLIDESHOW_OPTIONS: SlideshowOptions = { interval: 5, shuffle: false, loop: true, transition: 'crossfade', captions: true }

/** Stored slideshow options; each invalid field falls back to its default on its own. */
export function parseSlideshowOptions(raw: string | null): SlideshowOptions {
  const r = SlideshowOptionsSchema.safeParse(parseJson(raw) ?? {})
  return r.success ? r.data : DEFAULT_SLIDESHOW_OPTIONS
}

const RecentSchema = z.array(z.string())

/** Recently chosen palette item ids, most recent first. */
export function parseRecent(raw: string | null): string[] {
  const r = RecentSchema.safeParse(parseJson(raw))
  return r.success ? r.data : []
}

/** `id` moved to the front of `recent`, capped at `max` entries. */
export const pushRecent = (recent: string[], id: string, max = 12): string[] => [id, ...recent.filter((x) => x !== id)].slice(0, max)

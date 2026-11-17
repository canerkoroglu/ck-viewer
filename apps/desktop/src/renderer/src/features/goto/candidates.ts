import type { ResultOf } from '@shared/contract'
import { getLocale, t } from '@shared/i18n'
import { builtinSearches, refKey, type SavedRef, type SavedSearch } from './saved'
import { cand, type Candidate, type Loaded } from './results'

/**
 * Go to bar candidates (pure): every non-folder destination built from what Core returned. A missing
 * (failed / unavailable) feature list just drops that group. Unit-tested in tests/goto-results.test.ts.
 */

export interface CandidateSources {
  albums?: ResultOf<'albums.list'>
  smart?: ResultOf<'smart.list'>
  people?: ResultOf<'people.list'>
  places?: ResultOf<'geo.places'>
  events?: ResultOf<'events.list'>
  tags?: ResultOf<'tags.list'>
  roots?: ResultOf<'library.listRoots'>
  saved: SavedSearch[]
  lastImport: ResultOf<'find.lastImport'>
  now: Date
}

/** People offered in the "Photos of <person> this year" template. */
const TEMPLATE_PEOPLE = 3
const EVENT_DATE: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }

export function describeSaved(s: SavedSearch, smartAlive: boolean): string {
  if (smartAlive) return t('goto.describe.smart')
  const parts = [
    s.text && t('goto.saveSub.quoted', { text: s.text }),
    s.rules && t('goto.saveSub.filters'),
    s.source.kind !== 'builtin' && s.source.kind
  ].filter(Boolean)
  return parts.length ? t('goto.describe.withParts', { parts: parts.join(' + ') }) : t('goto.describe.plain')
}

/** "Saved searches" section: user searches (smart-album count when backed), then built-in relative ones. */
function savedCandidates(src: CandidateSources, smartById: ReadonlyMap<number, { count: number }>, named: ResultOf<'people.list'>): Candidate[] {
  const out: Candidate[] = []
  for (const s of src.saved) {
    const backing = s.smartId === null ? undefined : smartById.get(s.smartId)
    const ref: SavedRef = { kind: 'user', id: s.id }
    out.push({
      ...cand({
        key: refKey(ref),
        group: 'Search',
        label: s.name,
        sub: describeSaved(s, !!backing),
        count: backing?.count,
        view: 'browse',
        source: s.source,
        saved: ref
      }),
      entry: s
    })
  }
  const top = [...named].sort((a, b) => b.photoCount - a.photoCount).slice(0, TEMPLATE_PEOPLE)
  for (const b of builtinSearches({ now: src.now, lastImport: src.lastImport, people: top }))
    out.push({
      ...cand({ key: refKey(b.ref), group: 'Search', label: b.name, sub: b.sub, view: 'browse', source: { kind: 'builtin', key: 'all' }, saved: b.ref }),
      icon: 'relative'
    })
  return out
}

function placeCandidates(places: ResultOf<'geo.places'>): Candidate[] {
  const out: Candidate[] = []
  for (const c of places) {
    out.push(cand({ key: `place:${c.cc}`, group: 'Place', label: c.name, count: c.count, view: 'browse', source: { kind: 'place', cc: c.cc } }))
    for (const r of c.regions) {
      if (r.admin1)
        out.push(
          cand(
            {
              key: `place:${c.cc}:${r.admin1}`,
              group: 'Place',
              label: r.admin1,
              sub: c.name,
              count: r.count,
              view: 'browse',
              source: { kind: 'place', cc: c.cc, admin1: r.admin1 }
            },
            [c.name]
          )
        )
      for (const city of r.cities)
        out.push(
          cand(
            {
              key: `place:${c.cc}:${r.admin1 ?? ''}:${city.city}`,
              group: 'Place',
              label: city.city,
              sub: [r.admin1, c.name].filter(Boolean).join(', '),
              count: city.count,
              view: 'browse',
              source: { kind: 'place', cc: c.cc, ...(r.admin1 ? { admin1: r.admin1 } : {}), city: city.city }
            },
            [c.name, r.admin1 ?? '']
          )
        )
    }
  }
  return out
}

function tagCandidates(tags: ResultOf<'tags.list'>): Candidate[] {
  return tags.map((tag) => {
    const segs = tag.path.split('|')
    return cand(
      {
        key: `tag:${tag.id}`,
        group: 'Tag',
        label: tag.name,
        sub: segs.length > 1 ? segs.slice(0, -1).join(' › ') : undefined,
        count: tag.count,
        view: 'browse',
        source: { kind: 'tag', id: tag.id }
      },
      [...segs.slice(0, -1), ...tag.synonyms]
    )
  })
}

/** Searchable destinations in listing order: saved searches, albums, smart albums, people, places, events, tags. */
export function buildCandidates(src: CandidateSources): Loaded {
  const smartById = new Map((src.smart ?? []).map((s) => [s.id, s]))
  const named = (src.people ?? []).filter((p) => !p.hidden && p.name)
  const searches = savedCandidates(src, smartById, named)
  const list: Candidate[] = [...searches]
  for (const a of src.albums ?? [])
    if (a.kind === 'album')
      list.push(cand({ key: `album:${a.id}`, group: 'Album', label: a.name, count: a.count, view: 'browse', source: { kind: 'album', id: a.id } }))
  // Smart albums that back a saved search are listed once, as the saved search.
  const backed = new Set(src.saved.flatMap((s) => (s.smartId === null ? [] : [s.smartId])))
  for (const s of smartById.values())
    if (!backed.has(s.id))
      list.push(cand({ key: `smart:${s.id}`, group: 'Smart Album', label: s.name, count: s.count, view: 'browse', source: { kind: 'smart', id: s.id } }))
  for (const p of named)
    list.push(cand({ key: `person:${p.id}`, group: 'Person', label: p.name, count: p.photoCount, view: 'browse', source: { kind: 'person', id: p.id } }))
  list.push(...placeCandidates(src.places ?? []))
  for (const e of src.events?.items ?? [])
    list.push({
      ...cand({
        key: `event:${e.id}`,
        group: 'Event',
        label: e.title,
        sub: new Date(e.start).toLocaleDateString(getLocale(), EVENT_DATE),
        count: e.photoCount,
        view: 'browse',
        source: { kind: 'event', id: e.id }
      }),
      icon: e.kind === 'trip' ? 'trip' : undefined
    })
  list.push(...tagCandidates(src.tags ?? []))
  return { list, roots: (src.roots ?? []).filter((r) => r.status !== 'removed'), searches }
}

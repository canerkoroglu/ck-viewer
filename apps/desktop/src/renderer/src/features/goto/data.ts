import { rpc } from '../../lib/rpc'
import { reportError } from '../../lib/report'
import { buildCandidates } from './candidates'
import type { Loaded } from './results'

/** A failed list drops that group from the Go to bar (the rest stays usable); the failure is journalled. */
function settled<T>(r: PromiseSettledResult<T>, what: string): T | undefined {
  if (r.status === 'fulfilled') return r.value
  reportError(`goto.load.${what}`, r.reason)
  return undefined
}

/** Load every non-folder destination once per open. */
export async function loadCandidates(): Promise<Loaded> {
  const [albums, smart, people, places, events, tags, roots, settings, lastImport] = await Promise.allSettled([
    rpc('albums.list', {}),
    rpc('smart.list', {}),
    rpc('people.list', {}),
    rpc('geo.places', {}),
    rpc('events.list', { limit: 2000 }),
    rpc('tags.list', {}),
    rpc('library.listRoots', {}),
    rpc('settings.getAll', {}),
    rpc('find.lastImport', {})
  ])
  return buildCandidates({
    albums: settled(albums, 'albums'),
    smart: settled(smart, 'smart'),
    people: settled(people, 'people'),
    places: settled(places, 'places'),
    events: settled(events, 'events'),
    tags: settled(tags, 'tags'),
    roots: settled(roots, 'roots'),
    saved: settled(settings, 'settings')?.['search.saved'] ?? [],
    lastImport: settled(lastImport, 'lastImport') ?? null,
    now: new Date()
  })
}

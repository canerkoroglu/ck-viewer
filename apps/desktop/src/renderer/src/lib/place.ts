import type { LocationDTO } from '@shared/types'

/**
 * A photo's place as one line: the landmark it was taken at first ("Pamukkale"), then the settlement, district,
 * region and country. `short` keeps landmark, settlement and country. Repeated names (a district called like its
 * town) appear once.
 */
export function placeLine(l: Pick<LocationDTO, 'landmark' | 'city' | 'admin2' | 'admin1' | 'country'> | null | undefined, short = false): string {
  if (!l) return ''
  const parts = short ? [l.landmark, l.city, l.country] : [l.landmark, l.city, l.admin2, l.admin1, l.country]
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parts) {
    const k = p?.trim().toLocaleLowerCase()
    if (!p || !k || seen.has(k)) continue
    seen.add(k)
    out.push(p.trim())
  }
  return out.join(', ')
}

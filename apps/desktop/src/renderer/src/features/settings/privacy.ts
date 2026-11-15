import { z } from 'zod'

/** Privacy › Network activity log (pure): validation of main's egress journal rows and the per-host summary. */

const EgressSchema = z.object({ t: z.string(), host: z.string(), purpose: z.string(), bytes: z.number(), status: z.string() })
export type Egress = z.infer<typeof EgressSchema>

export interface EgressSummary {
  host: string
  purpose: string
  n: number
  bytes: number
  last: string
}

/** Keep the well-formed rows (the journal is a file main appends to; a torn or foreign line is skipped). */
export function parseEgressRows(rows: readonly unknown[]): Egress[] {
  return rows.flatMap((r) => {
    const p = EgressSchema.safeParse(r)
    return p.success ? [p.data] : []
  })
}

/** One row per host + purpose: request count, bytes received, last request (ISO time); newest first. */
export function summarizeEgress(log: readonly Egress[]): EgressSummary[] {
  const m = new Map<string, EgressSummary>()
  for (const r of log) {
    const k = `${r.host}\u0000${r.purpose}`
    const e = m.get(k) ?? { host: r.host, purpose: r.purpose, n: 0, bytes: 0, last: r.t }
    e.n++
    e.bytes += r.bytes
    if (r.t > e.last) e.last = r.t
    m.set(k, e)
  }
  return [...m.values()].sort((a, b) => b.last.localeCompare(a.last))
}

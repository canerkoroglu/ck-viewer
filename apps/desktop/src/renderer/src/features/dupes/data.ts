import type { DupGroupDTO, DupKind, DupSummaryDTO } from '@shared/contract/dupes'
import { rpc } from '../../lib/rpc'

export interface DupPage {
  summary: DupSummaryDTO
  groups: DupGroupDTO[]
  /** All groups matching the scope (not just the fetched ones). */
  total: number
}

const BATCH = 200

/** Summary plus `want` groups from offset `from`, fetched in RPC batches of {@link BATCH}. */
export async function fetchDupes(kind: DupKind | undefined, photoIds: number[] | undefined, from: number, want: number): Promise<DupPage> {
  const summary = await rpc('dupes.summary', { photoIds })
  const groups: DupGroupDTO[] = []
  let total = 0
  for (let off = from; off < from + want; off += BATCH) {
    const page = await rpc('dupes.groups', { kind, photoIds, offset: off, limit: Math.min(BATCH, from + want - off) })
    groups.push(...page.groups)
    total = page.total
    if (page.groups.length < BATCH) break
  }
  return { summary, groups, total }
}

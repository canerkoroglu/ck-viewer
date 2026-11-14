import { z } from 'zod'
import { def } from './def'

/** Duplicate groups (exact/size/content/near) and bulk resolution. */

export const DUP_KINDS = ['exact', 'size', 'content', 'near'] as const
export type DupKind = (typeof DUP_KINDS)[number]

export interface DupKindStats {
  groups: number
  photos: number
  /** Bytes freed by keeping only each group's keeper. */
  reclaimable: number
}

export interface DupSummaryDTO {
  kinds: Record<DupKind, DupKindStats>
  /** Unresolved groups across kinds. */
  groups: number
  scanning: boolean
  lastScanAt: number | null
  /** Files still waiting for a content hash (exact duplicates appear as "same size" until hashed). */
  hashing: number
  /** Photos still waiting for an embedding (similar shots need them). */
  embedding: number
}

export interface DupMemberDTO {
  id: number
  name: string
  /** Root name + folder path. */
  folder: string
  ext: string
  format: string
  w: number | null
  h: number | null
  size: number
  taken: number | null
  mtime: number
  rating: number
  label: 'red' | 'yellow' | 'green' | 'blue' | 'purple' | null
  flag: 'pick' | 'reject' | null
  fav: boolean
  sidecar: boolean
  tags: number
  albums: number
  /** Content hash known (BLAKE3). */
  hashed: boolean
  /** Visual distance to the closest other member (dHash bits) for content groups; cosine for near groups. */
  distance: number | null
  off: boolean
  tv: number
  th: string | null
}

export interface DupGroupDTO {
  id: number
  kind: DupKind
  score: number | null
  keeperId: number | null
  keeperManual: boolean
  totalBytes: number
  /** Keeper first. */
  members: DupMemberDTO[]
}

const Kind = z.enum(DUP_KINDS)
const Ids = z.array(z.number().int()).max(100000)
/** Groups addressed explicitly, or every unresolved group matching the view filter. */
const Target = z
  .object({
    groupIds: z.array(z.number().int()).max(100000).optional(),
    filter: z.object({ kind: Kind.optional(), photoIds: Ids.optional() }).strict().optional()
  })
  .strict()
  .refine((t) => !!t.groupIds !== !!t.filter, 'pass groupIds or filter')

export const dupesMethods = {
  'dupes.summary': def<DupSummaryDTO>()(z.object({ photoIds: Ids.optional() }).strict()),
  /** Unresolved groups, largest reclaimable first; `photoIds` restricts to groups touching those photos. */
  'dupes.groups': def<{ total: number; groups: DupGroupDTO[] }>()(
    z
      .object({
        kind: Kind.optional(),
        photoIds: Ids.optional(),
        offset: z.number().int().min(0),
        limit: z.number().int().min(1).max(200)
      })
      .strict()
  ),
  /** Full detection pass (exact/size/content/near); resolves when done. */
  'dupes.scan': def<DupSummaryDTO>()(z.object({}).strict()),
  'dupes.setKeeper': def<void>()(z.object({ groupId: z.number().int(), photoId: z.number().int() }).strict()),
  /** "Not duplicates": mark groups resolved (rescans won't propose them again). Undoable. */
  'dupes.resolve': def<{ groups: number }>()(Target),
  /** Catalog-only union of rating (max), label, flag, favorite, tags and albums into each keeper. Undoable. */
  'dupes.merge': def<{ groups: number; keepers: number }>()(Target),
  /** Photos to trash when keeping only the keepers (a photo kept by any targeted group is never trashed). */
  'dupes.trashPlan': def<{ trash: number[]; bytes: number; groups: number }>()(Target)
}

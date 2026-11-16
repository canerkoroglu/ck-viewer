import type { DupKind } from '@shared/contract/dupes'
import { core } from '../ctx'

/** Shared duplicate-group lookups (source compiler, bulk actions, store maintenance). */

export interface GroupHeadRow {
  kind: DupKind
  keeper_photo_id: number | null
  keeper_manual: number
}

export const groupHead = (groupId: number): GroupHeadRow | undefined =>
  core.sql.get<GroupHeadRow>('SELECT kind, keeper_photo_id, keeper_manual FROM duplicate_groups WHERE id = ?', groupId)

/** Member photo ids of a group, ascending (the WITHOUT ROWID primary key order). */
export const groupMemberIds = (groupId: number): number[] =>
  core.sql.col('SELECT photo_id FROM duplicate_members WHERE group_id = ? ORDER BY photo_id', groupId)

/**
 * Hidden photos (LIB-13) never show in duplicate groups: listings, the group source and bulk actions use visible
 * members only, and a group needs two visible members to be listed. Store maintenance keeps using all members.
 */
export const visibleMemberIds = (groupId: number): number[] =>
  core.sql.col(
    'SELECT m.photo_id FROM duplicate_members m JOIN photos p ON p.id = m.photo_id WHERE m.group_id = ? AND p.hidden = 0 ORDER BY m.photo_id',
    groupId
  )

/** SQL condition on `duplicate_groups g`: at least two members are not hidden. */
export const VISIBLE_GROUP_SQL = `(SELECT count(*) FROM duplicate_members vm JOIN photos vp ON vp.id = vm.photo_id WHERE vm.group_id = g.id AND vp.hidden = 0) >= 2`

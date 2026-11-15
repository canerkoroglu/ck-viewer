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

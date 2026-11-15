import type { Database } from 'better-sqlite3'

/** Smart albums (`collections` rows, COL-02): row shape and the reinsert used by undo of album/smart-album deletes. */

export interface CollectionRow {
  id: number
  uuid: string
  parent_album_id: number | null
  name: string
  rule_json: string
  rule_version: number
  sort_json: string | null
  builtin_key: string | null
  position: number
  created_at: number
  updated_at: number
}

/** Reinsert snapshotted collection rows with their original ids. */
export function insertCollections(db: Database, rows: CollectionRow[]): void {
  const ins = db.prepare(
    `INSERT INTO collections(id, uuid, parent_album_id, name, rule_json, rule_version, sort_json, builtin_key, position, created_at, updated_at)
     VALUES (@id, @uuid, @parent_album_id, @name, @rule_json, @rule_version, @sort_json, @builtin_key, @position, @created_at, @updated_at)`
  )
  for (const c of rows) ins.run(c)
}

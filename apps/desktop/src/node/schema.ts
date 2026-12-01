/**
 * Catalog schema migrations bundled with this build (shared by Core, which applies them, and main, which refuses a
 * catalog written by a newer app before starting Core on it). No Electron imports.
 */
export const migrationFiles = import.meta.glob<string>('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true })

/**
 * The step-by-step history the `NNNN_init.sql` baseline in migrations/ replaces: only catalogs created before that
 * baseline run these (from their own version up to the baseline), never new catalogs.
 */
export const legacyMigrationFiles = import.meta.glob<string>('../../migrations/legacy/*.sql', { query: '?raw', import: 'default', eager: true })

/** Highest migration version this build knows (`PRAGMA user_version` of a fully migrated catalog). */
export function latestSchemaVersion(files: Record<string, string> = migrationFiles): number {
  let max = 0
  for (const path of Object.keys(files)) {
    const m = /\/(\d{4})_[^/]+\.sql$/.exec(path)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

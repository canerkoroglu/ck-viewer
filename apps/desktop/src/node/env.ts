import { join } from 'node:path'

/** Paths handed from main to utility processes via environment variables. */
export interface ProcEnv {
  userData: string
  resources: string
  /** The open catalog's database folder (catalog.sqlite, vectors.sqlite, restore markers). */
  catalogDir: string
  /** The open catalog's backups folder (absent: `userData/backups`, the default catalog's). */
  backupDir?: string
  /** Folder of a movable catalog (`<Name>.ckcatalog`); null/absent for the default catalog in userData. */
  catalogRoot?: string | null
  cacheDir: string
  modelsDir: string
  logsDir: string
  dev: boolean
}

export function procEnv(): ProcEnv {
  const userData = process.env.CK_USER_DATA
  const resources = process.env.CK_RESOURCES
  if (!userData || !resources) throw new Error('CK_USER_DATA / CK_RESOURCES not set')
  return {
    userData,
    resources,
    // Main resolves the open catalog at launch (main/catalog.ts); without it, the default catalog in userData.
    catalogDir: process.env.CK_CATALOG_DIR || join(userData, 'catalog'),
    backupDir: process.env.CK_BACKUP_DIR || join(userData, 'backups'),
    catalogRoot: process.env.CK_CATALOG_ROOT || null,
    // Settings › Maintenance › Cache location (main resolves it at launch); default inside userData.
    cacheDir: process.env.CK_CACHE_DIR || join(userData, 'cache'),
    modelsDir: join(userData, 'models'),
    logsDir: join(userData, 'logs'),
    dev: !!process.env.CK_DEV
  }
}

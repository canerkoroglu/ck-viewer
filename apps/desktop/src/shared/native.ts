/** Renderer → main privileged operations (ipcRenderer.invoke allowlist). Types shared by preload/renderer/main. */

import type { HiddenLockDTO } from './contract/privacy'

export interface MenuItemSpec {
  id?: string
  label?: string
  type?: 'normal' | 'separator' | 'checkbox'
  checked?: boolean
  enabled?: boolean
  accelerator?: string
  submenu?: MenuItemSpec[]
}

export interface PathToken {
  token: string
  /** Display-only path (grants nothing). */
  path: string
  isDir: boolean
}

export interface AppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  userData: string
  offline: boolean
  /** macOS accent colour as `#rrggbb` (System Settings › Appearance), null elsewhere. */
  accent: string | null
  /** "Install Update from File…" (SYS-07): null when not offered (only macOS has it; the Microsoft Store updates Windows). */
  update: UpdateSupport | null
  /** Active UI locale for this launch and the chosen language ('system' or a locale tag; changes apply at restart). */
  locale: string
  language: string
  /** Locales with a message catalog. */
  locales: string[]
}

export interface UpdateSupport {
  /** Why the item is disabled (null: enabled), e.g. a development build. */
  disabled: string | null
}

/** Local crash reports (SYS-01): minidumps kept on this Mac, never uploaded. */
export interface CrashReportsInfo {
  /** Setting (applies at the next launch). */
  enabled: boolean
  /** The crash reporter is running in this launch. */
  active: boolean
  /** Minidumps on disk. */
  count: number
}

/** Cache folder (SYS-04): `active` is used now; `next` from the next launch on. */
export interface CacheLocationInfo {
  active: string
  next: string
  isDefault: boolean
  /** The chosen folder could not be used at launch (e.g. drive not connected); the default is in use. */
  fallback: boolean
  /** The open catalog isn't the default one: its caches live where the catalog keeps them (Settings › Catalogs). */
  catalogManaged: boolean
}

/** A catalog in Settings › Catalogs / File › Open Recent. `key` identifies it in catalog.* ops (not a path capability). */
export interface CatalogEntryInfo {
  key: string
  /** Display name (the default catalog's is localized). */
  name: string
  /** Display path of the catalog folder (grants nothing). */
  path: string
  isDefault: boolean
  current: boolean
  /** The folder is reachable now (an external drive may be disconnected). */
  available: boolean
}

export interface CatalogsInfo {
  current: CatalogEntryInfo & {
    /** Thumbnails and previews live in the catalog folder (portable) rather than on this Mac. */
    cachesInside: boolean
    cacheDir: string
    backupDir: string
    /** Volume holding the catalog: kind 'internal' | 'removable' | 'network' | 'unknown'. */
    volume: { label: string; kind: string } | null
  }
  /** The default catalog first, then recent catalogs (most recent first). */
  catalogs: CatalogEntryInfo[]
}

export type ThemeSource = 'dark' | 'light' | 'system'

/** A file or folder handed to the app by Finder ("Open With", dock drop, `open -a`). */
export interface OpenedItem {
  /** Display/lookup path. */
  path: string
  isDir: boolean
  /** Token for the folder to add when it is outside the library: the folder itself, or a file's parent folder. */
  folder: PathToken
}

export interface NativeOps {
  'dialog.addFolder': { args: Record<string, never>; result: PathToken | null }
  /** Pick an Apple Photos library (`*.photoslibrary` bundle), starting at ~/Pictures/Photos Library.photoslibrary. */
  'dialog.openPhotosLibrary': { args: Record<string, never>; result: PathToken | null }
  'dialog.openFile': {
    args: { title?: string; filters?: { name: string; extensions: string[] }[]; directory?: boolean }
    result: PathToken | null
  }
  /** Multi-select file picker; [] when cancelled. */
  'dialog.openFiles': { args: { title?: string; filters?: { name: string; extensions: string[] }[] }; result: PathToken[] }
  'dialog.confirm': { args: { message: string; detail?: string; buttons?: string[]; destructive?: boolean }; result: number }
  'drop.token': { args: { path: string }; result: PathToken | null }
  'shell.reveal': { args: { id: number }; result: void }
  'shell.openDefault': { args: { id: number }; result: void }
  'shell.trash': { args: { ids: number[] }; result: { trashed: number; failed: number } | null }
  /** Opens (and creates) the folder a model's files belong in. */
  'models.openFolder': { args: { id: string }; result: void }
  'shell.openExternal': { args: { url: string }; result: void }
  'menu.popup': { args: { items: MenuItemSpec[] }; result: string | null }
  /** `resized`: ⌥⇧-drag — Core renders resized JPEG copies (≤ 50) into a temp folder first. */
  'drag.start': { args: { ids: number[]; resized?: boolean }; result: void }
  'app.info': { args: Record<string, never>; result: AppInfo }
  'app.egressLog': { args: { limit?: number }; result: unknown[] }
  /** Settings › General › Language: stored for the next launch. */
  'app.setLanguage': { args: { language: string }; result: void }
  'app.relaunch': { args: Record<string, never>; result: void }
  'window.fullscreen': { args: { on?: boolean }; result: boolean }
  'secrets.seal': { args: { plain: string }; result: string }
  /** Files/folders opened from Finder since the last call (queued before the window was ready too). */
  'app.takeOpened': { args: Record<string, never>; result: OpenedItem[] }
  /** Native appearance (window chrome, `prefers-color-scheme`): follows the theme setting. */
  'app.setTheme': { args: { mode: ThemeSource }; result: void }
  /** Recently Deleted: reveal the item in the Trash (or open the Trash when it can't be located). */
  'shell.showTrashed': { args: { id: number }; result: void }
  /** System Settings › Privacy & Security › Full Disk Access (needed to list the Trash for Put Back). */
  'shell.openFullDiskAccess': { args: Record<string, never>; result: void }
  'crash.info': { args: Record<string, never>; result: CrashReportsInfo }
  'crash.setEnabled': { args: { on: boolean }; result: CrashReportsInfo }
  'crash.reveal': { args: Record<string, never>; result: void }
  'crash.delete': { args: Record<string, never>; result: CrashReportsInfo }
  'cache.location': { args: Record<string, never>; result: CacheLocationInfo }
  /** Folder picker; null when cancelled. Applies at the next launch. */
  'cache.chooseLocation': { args: Record<string, never>; result: CacheLocationInfo | null }
  'cache.resetLocation': { args: Record<string, never>; result: CacheLocationInfo }
  /** SYS-07: pick a downloaded .dmg/.zip, verify it, confirm, then quit and install (native dialogs report every outcome). */
  'update.installFromFile': { args: Record<string, never>; result: void }
  /** Hidden photos lock: what this Mac can authenticate with. */
  'privacy.authInfo': { args: Record<string, never>; result: AuthInfo }
  /** Finder Quick Action "Open in CK Viewer" (~/Library/Services). */
  'finder.quickAction': { args: Record<string, never>; result: QuickActionInfo }
  /** Mounted cards/cameras (volumes with DCIM), each with a fresh path token for `ingest.open`. */
  'ingest.cards': { args: Record<string, never>; result: CardInfo[] }
  /** Eject a card listed by `ingest.cards`; false when it could not be ejected (in use). */
  'ingest.eject': { args: { id: string }; result: boolean }
  'finder.setQuickAction': { args: { installed: boolean }; result: QuickActionInfo }
  /** Authenticate (Touch ID, or the password with `password`) and unlock Hidden; null = not authenticated. */
  'privacy.unlockHidden': { args: { password?: boolean }; result: HiddenLockDTO | null }
  /** Authenticate and switch the lock on/off; null = not authenticated. */
  'privacy.setHiddenLock': { args: { on: boolean; password?: boolean }; result: HiddenLockDTO | null }
  /** Settings › Catalogs: the open catalog and the known ones. */
  'catalog.info': { args: Record<string, never>; result: CatalogsInfo }
  /** New Catalog… / Open Catalog…: native panels; on success the app relaunches into the catalog. */
  'catalog.new': { args: Record<string, never>; result: void }
  'catalog.open': { args: Record<string, never>; result: void }
  /** Switch to a known catalog (confirmation, checks, then relaunch). */
  'catalog.switch': { args: { key: string }; result: void }
  /** Show a catalog folder in Finder (the open one when `key` is omitted). */
  'catalog.reveal': { args: { key?: string }; result: void }
  /** Remove a catalog from the recent list (its folder is not touched). */
  'catalog.forget': { args: { key: string }; result: CatalogsInfo }
}

export type NativeOp = keyof NativeOps

/** App-menu / global shortcut commands sent main → renderer. */
/** Hidden photos lock: `available` = some owner authentication works here; `touchId` = Touch ID can be prompted. */
export interface AuthInfo {
  available: boolean
  touchId: boolean
}

/** `available` = bundled with this build (macOS); `installed` = present in ~/Library/Services. */
export interface QuickActionInfo {
  available: boolean
  installed: boolean
}

/** A mounted memory card or camera; `id` is its mount point (display only), `token` opens it for an import. */
export interface CardInfo {
  id: string
  name: string
  token: PathToken
}

export type MenuCommand =
  | 'add-folder'
  | 'settings'
  | 'find'
  | 'select-all'
  | 'select-none'
  | 'undo'
  | 'redo'
  | 'view-grid'
  | 'view-list'
  | 'view-timeline'
  | 'view-map'
  | 'toggle-sidebar'
  | 'toggle-inspector'
  | 'job-center'
  | 'slideshow'
  | 'import-lightroom'
  | 'import-digikam'
  | 'import-applephotos'
  | 'find-duplicates'
  | 'zoom-in'
  | 'zoom-out'
  | 'shortcuts'
  | 'command-palette'
  | 'go-to'
  | 'next-folder'
  | 'prev-folder'
  | 'parent-folder'
  | 'quick-look'
  | 'tile-style'
  | 'preview-pane'
  | 'step-all'
  | 'rotate-right'
  | 'rotate-left'
  /** File › Import from Card or Folder…; `card-detected`: main saw a card mounted. */
  | 'import-card'
  | 'card-detected'
  /** Main queued Finder-opened paths: renderer fetches them with `app.takeOpened`. */
  | 'open-pending'
  /** macOS accent colour changed: renderer re-reads `app.info`. */
  | 'accent-changed'
  | 'tour'
  | 'view-default-all-folders'
  /** File › Open Recent ▸ Catalog Settings…: Settings › Catalogs. */
  | 'catalog-settings'

/** Renderer → main privileged operations (ipcRenderer.invoke allowlist). Types shared by preload/renderer/main. */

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
  'shell.openExternal': { args: { url: string }; result: void }
  'menu.popup': { args: { items: MenuItemSpec[] }; result: string | null }
  /** `resized`: ⌥⇧-drag — Core renders resized JPEG copies (≤ 50) into a temp folder first. */
  'drag.start': { args: { ids: number[]; resized?: boolean }; result: void }
  'app.info': { args: Record<string, never>; result: AppInfo }
  'app.egressLog': { args: { limit?: number }; result: unknown[] }
  'app.setOffline': { args: { on: boolean }; result: void }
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
}

export type NativeOp = keyof NativeOps

/** App-menu / global shortcut commands sent main → renderer. */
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
  /** Main queued Finder-opened paths: renderer fetches them with `app.takeOpened`. */
  | 'open-pending'
  /** macOS accent colour changed: renderer re-reads `app.info`. */
  | 'accent-changed'
  | 'tour'
  | 'view-default-all-folders'

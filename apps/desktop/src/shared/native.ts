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
}

export interface NativeOps {
  'dialog.addFolder': { args: Record<string, never>; result: PathToken | null }
  'dialog.openFile': {
    args: { title?: string; filters?: { name: string; extensions: string[] }[]; directory?: boolean }
    result: PathToken | null
  }
  'dialog.confirm': { args: { message: string; detail?: string; buttons?: string[]; destructive?: boolean }; result: number }
  'drop.token': { args: { path: string }; result: PathToken | null }
  'shell.reveal': { args: { id: number }; result: void }
  'shell.openDefault': { args: { id: number }; result: void }
  'shell.trash': { args: { ids: number[] }; result: { trashed: number; failed: number } | null }
  'shell.openExternal': { args: { url: string }; result: void }
  'menu.popup': { args: { items: MenuItemSpec[] }; result: string | null }
  'drag.start': { args: { ids: number[] }; result: void }
  'app.info': { args: Record<string, never>; result: AppInfo }
  'app.egressLog': { args: { limit?: number }; result: unknown[] }
  'app.setOffline': { args: { on: boolean }; result: void }
  'window.fullscreen': { args: { on?: boolean }; result: boolean }
  'secrets.seal': { args: { plain: string }; result: string }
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

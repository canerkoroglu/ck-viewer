import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions
} from 'electron'
import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { z } from 'zod'
import type { MenuItemSpec, NativeOp, NativeOps, OpenedItem, PathToken } from '@shared/native'
import { peer } from './supervisor'
import { isOffline, readEgressLog, setOffline } from './net'
import { sealSecret } from './secrets'
import { log } from '../node/log'

/**
 * Privileged renderer → main operations (SYSTEM_ARCHITECTURE §3.4): fixed allowlist, zod-validated,
 * sender-frame checked. Paths never cross from the renderer as capabilities: they become short-lived tokens.
 */

const TOKEN_TTL = 60_000
const tokens = new Map<string, { path: string; at: number }>()

function issueToken(path: string, isDir: boolean): PathToken {
  const token = randomBytes(16).toString('hex')
  tokens.set(token, { path, at: Date.now() })
  for (const [k, v] of tokens) if (Date.now() - v.at > TOKEN_TTL) tokens.delete(k)
  return { token, path, isDir }
}

export function resolvePathToken(token: string): string | null {
  const t = tokens.get(token)
  if (!t || Date.now() - t.at > TOKEN_TTL) return null
  tokens.delete(token)
  return t.path
}

const MenuItemSchema: z.ZodType<MenuItemSpec> = z.lazy(() =>
  z
    .object({
      id: z.string().max(100).optional(),
      label: z.string().max(200).optional(),
      type: z.enum(['normal', 'separator', 'checkbox']).optional(),
      checked: z.boolean().optional(),
      enabled: z.boolean().optional(),
      accelerator: z.string().max(40).optional(),
      submenu: z.array(MenuItemSchema).max(80).optional()
    })
    .strict()
)

const Schemas: { [K in NativeOp]: z.ZodType<NativeOps[K]['args']> } = {
  'dialog.addFolder': z.object({}).strict(),
  'dialog.openFile': z
    .object({
      title: z.string().max(200).optional(),
      filters: z
        .array(z.object({ name: z.string().max(80), extensions: z.array(z.string().max(16)).max(20) }))
        .max(10)
        .optional(),
      directory: z.boolean().optional()
    })
    .strict(),
  'dialog.confirm': z
    .object({
      message: z.string().max(500),
      detail: z.string().max(4000).optional(),
      buttons: z.array(z.string().max(60)).max(4).optional(),
      destructive: z.boolean().optional()
    })
    .strict(),
  'drop.token': z.object({ path: z.string().min(1).max(4096) }).strict(),
  'shell.reveal': z.object({ id: z.number().int().positive() }).strict(),
  'shell.openDefault': z.object({ id: z.number().int().positive() }).strict(),
  'shell.trash': z.object({ ids: z.array(z.number().int().positive()).min(1).max(100000) }).strict(),
  'shell.openExternal': z.object({ url: z.string().url().max(2000) }).strict(),
  'menu.popup': z.object({ items: z.array(MenuItemSchema).max(80) }).strict(),
  'drag.start': z.object({ ids: z.array(z.number().int().positive()).min(1).max(2000), resized: z.boolean().optional() }).strict(),
  'app.info': z.object({}).strict(),
  'app.egressLog': z.object({ limit: z.number().int().max(5000).optional() }).strict(),
  'app.setOffline': z.object({ on: z.boolean() }).strict(),
  'window.fullscreen': z.object({ on: z.boolean().optional() }).strict(),
  'secrets.seal': z.object({ plain: z.string().max(4096) }).strict(),
  'app.takeOpened': z.object({}).strict(),
  'app.setTheme': z.object({ mode: z.enum(['dark', 'light', 'system']) }).strict(),
  'shell.showTrashed': z.object({ id: z.number().int().positive() }).strict(),
  'shell.openFullDiskAccess': z.object({}).strict()
}

type Impl = { [K in NativeOp]: (args: NativeOps[K]['args'], e: IpcMainInvokeEvent) => Promise<NativeOps[K]['result']> | NativeOps[K]['result'] }

interface PathInfo {
  id: number
  path: string
  online: boolean
  size: number
  sidecar: string | null
}

const winOf = (e: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender) ?? undefined

function buildMenu(items: MenuItemSpec[], pick: (id: string) => void): MenuItemConstructorOptions[] {
  return items.map((i) =>
    i.type === 'separator'
      ? { type: 'separator' }
      : {
          label: i.label,
          type: i.type === 'checkbox' ? 'checkbox' : 'normal',
          checked: i.checked,
          enabled: i.enabled !== false,
          accelerator: i.accelerator,
          registerAccelerator: false,
          submenu: i.submenu ? buildMenu(i.submenu, pick) : undefined,
          click: i.id ? () => pick(i.id!) : undefined
        }
  )
}

const humanSize = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)

const impl: Impl = {
  async 'dialog.addFolder'(_a, e) {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: 'Add a folder to your library',
      defaultPath: app.getPath('pictures'),
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled || !r.filePaths[0] ? null : issueToken(r.filePaths[0], true)
  },
  async 'dialog.openFile'(a, e) {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: a.title,
      filters: a.filters,
      properties: a.directory ? ['openDirectory'] : ['openFile']
    })
    return r.canceled || !r.filePaths[0] ? null : issueToken(r.filePaths[0], !!a.directory)
  },
  async 'dialog.confirm'(a, e) {
    const buttons = a.buttons ?? ['OK', 'Cancel']
    const r = await dialog.showMessageBox(winOf(e)!, {
      type: a.destructive ? 'warning' : 'question',
      message: a.message,
      detail: a.detail,
      buttons,
      defaultId: a.destructive ? buttons.length - 1 : 0,
      cancelId: buttons.length - 1
    })
    return r.response
  },
  async 'drop.token'({ path }) {
    const s = await stat(path).catch(() => null)
    if (!s) return null
    return issueToken(path, s.isDirectory())
  },
  async 'shell.reveal'({ id }) {
    const [p] = await peer('core').call<PathInfo[]>('asset.paths', { ids: [id] })
    if (p?.online) shell.showItemInFolder(p.path)
  },
  async 'shell.openDefault'({ id }) {
    const [p] = await peer('core').call<PathInfo[]>('asset.paths', { ids: [id] })
    if (p?.online) await shell.openPath(p.path)
  },
  async 'shell.trash'({ ids }, e) {
    const paths = (await peer('core').call<PathInfo[]>('asset.paths', { ids })).filter((p) => p.online)
    if (!paths.length) return { trashed: 0, failed: 0 }
    const total = paths.reduce((s, p) => s + p.size, 0)
    const sample = paths
      .slice(0, 6)
      .map((p) => `• ${basename(p.path)}`)
      .join('\n')
    const more = paths.length > 6 ? `\n… and ${paths.length - 6} more` : ''
    const r = await dialog.showMessageBox(winOf(e)!, {
      type: 'warning',
      message: `Move ${paths.length} ${paths.length === 1 ? 'file' : 'files'} (${humanSize(total)}) to the Trash?`,
      detail: `${sample}${more}\n\nOriginal files and their XMP sidecars are moved to the system Trash and removed from the catalog. Recently Deleted keeps them for 30 days: Put Back restores the files with their ratings, labels, keywords and albums.`,
      buttons: ['Move to Trash', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    })
    if (r.response !== 0) return null
    const done: number[] = []
    let failed = 0
    for (const p of paths) {
      try {
        await shell.trashItem(p.path)
        if (p.sidecar) await shell.trashItem(p.sidecar).catch(() => undefined)
        done.push(p.id)
      } catch (err) {
        failed++
        log.warn('trash failed', String(err))
      }
    }
    if (done.length) await peer('core').call('asset.trashed', { ids: done, batchId: Date.now() })
    return { trashed: done.length, failed }
  },
  async 'shell.openExternal'({ url }) {
    const u = new URL(url)
    if (u.protocol !== 'https:') return
    await shell.openExternal(u.toString())
  },
  'menu.popup'({ items }, e) {
    const { promise, resolve } = Promise.withResolvers<string | null>()
    let chosen: string | null = null
    const menu = Menu.buildFromTemplate(buildMenu(items, (id) => (chosen = id)))
    menu.popup({ window: winOf(e), callback: () => setImmediate(() => resolve(chosen)) })
    return promise
  },
  async 'drag.start'({ ids, resized }, e) {
    // ⌥⇧-drag: Core renders resized copies first (the user keeps the mouse down while a toast shows progress).
    const files = resized
      ? await peer('core').call<string[]>('asset.dragCopies', { ids }, { timeoutMs: 180_000 })
      : (await peer('core').call<PathInfo[]>('asset.paths', { ids })).filter((p) => p.online).map((p) => p.path)
    if (!files.length) return
    const icon = nativeImage.createFromPath(files[0]).resize({ width: 64 })
    e.sender.startDrag({ file: files[0], files, icon: icon.isEmpty() ? nativeImage.createEmpty() : icon })
  },
  'app.info': () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath('userData'),
    offline: isOffline(),
    accent: accentColor()
  }),
  'app.egressLog': ({ limit }) => readEgressLog(limit),
  'app.setOffline': ({ on }) => setOffline(on),
  'window.fullscreen'({ on }, e) {
    const w = winOf(e)
    if (!w) return false
    w.setFullScreen(on ?? !w.isFullScreen())
    return w.isFullScreen()
  },
  async 'secrets.seal'({ plain }) {
    return (await sealSecret(plain)).toString('base64')
  },
  async 'app.takeOpened'() {
    const out: OpenedItem[] = []
    for (const path of openedQueue.splice(0)) {
      const s = await stat(path).catch(() => null)
      if (!s) continue
      const isDir = s.isDirectory()
      out.push({ path, isDir, folder: issueToken(isDir ? path : dirname(path), true) })
    }
    return out
  },
  'app.setTheme'({ mode }) {
    nativeTheme.themeSource = mode
    const bg = nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7'
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(bg)
  },
  async 'shell.showTrashed'({ id }) {
    const r = await peer('core').call<{ path: string | null; dir: string }>('asset.trashPath', { id })
    if (r.path) shell.showItemInFolder(r.path)
    else await shell.openPath(r.dir)
  },
  async 'shell.openFullDiskAccess'() {
    if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')
  }
}

/** Paths Finder opened with the app (open-file / second instance), waiting for the renderer to take them. */
const openedQueue: string[] = []
export function queueOpened(paths: string[]): void {
  for (const p of paths) if (!openedQueue.includes(p)) openedQueue.push(p)
}

/** macOS accent colour (`getAccentColor()` is `rrggbbaa`) as `#rrggbb`. */
export function accentColor(): string | null {
  if (process.platform !== 'darwin') return null
  try {
    const c = systemPreferences.getAccentColor()
    return /^[0-9a-f]{6}/i.test(c) ? `#${c.slice(0, 6).toLowerCase()}` : null
  } catch {
    return null
  }
}

export function registerIpc(isAppUrl: (url: string) => boolean): void {
  ipcMain.handle('ck:invoke', async (e, op: unknown, args: unknown) => {
    if (!e.senderFrame || !isAppUrl(e.senderFrame.url)) throw new Error('forbidden sender')
    if (typeof op !== 'string' || !(op in Schemas)) throw new Error('unknown op')
    const key = op as NativeOp // checked against the allowlist above
    const parsed = Schemas[key].safeParse(args ?? {})
    if (!parsed.success) throw new Error(`invalid args for ${op}`)
    return (impl[key] as (a: unknown, e: IpcMainInvokeEvent) => unknown)(parsed.data, e)
  })
}

import type { MenuItemConstructorOptions } from 'electron'
import { basename } from 'node:path'
import { z } from 'zod'
import type { MenuItemSpec, NativeOp, NativeOps } from '@shared/native'
import { getLocale, t } from '@shared/i18n'

/**
 * Pure half of the privileged renderer → main bridge (SYSTEM_ARCHITECTURE §3.4; unit-tested in tests/main-ipc.test.ts):
 * sender check, op allowlist, zod argument schemas, and the data shaping behind native menus/dialogs.
 */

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

const photoId = z.number().int().positive()
/** `default` or a 16-hex-digit hash of a recent catalog's folder (catalogs.ts `catalogKey`). */
const catalogKey = z.string().regex(/^(default|[0-9a-f]{16})$/)

/** Argument schema per op; the keys are the op allowlist. */
export const NATIVE_SCHEMAS: { [K in NativeOp]: z.ZodType<NativeOps[K]['args']> } = {
  'dialog.addFolder': z.object({}).strict(),
  'dialog.openPhotosLibrary': z.object({}).strict(),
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
  'dialog.openFiles': z
    .object({
      title: z.string().max(200).optional(),
      filters: z
        .array(z.object({ name: z.string().max(80), extensions: z.array(z.string().max(16)).max(20) }))
        .max(10)
        .optional()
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
  'shell.reveal': z.object({ id: photoId }).strict(),
  'shell.openDefault': z.object({ id: photoId }).strict(),
  'shell.trash': z.object({ ids: z.array(photoId).min(1).max(100000) }).strict(),
  // A plain name: the id becomes a folder name under userData/models.
  'models.openFolder': z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/) }).strict(),
  'shell.openExternal': z.object({ url: z.string().url().max(2000) }).strict(),
  'menu.popup': z.object({ items: z.array(MenuItemSchema).max(80) }).strict(),
  'drag.start': z.object({ ids: z.array(photoId).min(1).max(2000), resized: z.boolean().optional() }).strict(),
  'app.info': z.object({}).strict(),
  'app.egressLog': z.object({ limit: z.number().int().max(5000).optional() }).strict(),
  'app.setLanguage': z.object({ language: z.string().min(1).max(35) }).strict(),
  'app.relaunch': z.object({}).strict(),
  'window.fullscreen': z.object({ on: z.boolean().optional() }).strict(),
  'secrets.seal': z.object({ plain: z.string().max(4096) }).strict(),
  'app.takeOpened': z.object({}).strict(),
  'app.setTheme': z.object({ mode: z.enum(['dark', 'light', 'system']) }).strict(),
  'shell.showTrashed': z.object({ id: photoId }).strict(),
  'shell.openFullDiskAccess': z.object({}).strict(),
  'crash.info': z.object({}).strict(),
  'crash.setEnabled': z.object({ on: z.boolean() }).strict(),
  'crash.reveal': z.object({}).strict(),
  'crash.delete': z.object({}).strict(),
  'cache.location': z.object({}).strict(),
  'cache.chooseLocation': z.object({}).strict(),
  'cache.resetLocation': z.object({}).strict(),
  'update.installFromFile': z.object({}).strict(),
  'privacy.authInfo': z.object({}).strict(),
  'finder.quickAction': z.object({}).strict(),
  'ingest.cards': z.object({}).strict(),
  'ingest.eject': z.object({ id: z.string().startsWith('/Volumes/').max(1024) }).strict(),
  'finder.setQuickAction': z.object({ installed: z.boolean() }).strict(),
  'privacy.unlockHidden': z.object({ password: z.boolean().optional() }).strict(),
  'privacy.setHiddenLock': z.object({ on: z.boolean(), password: z.boolean().optional() }).strict(),
  'catalog.info': z.object({}).strict(),
  'catalog.new': z.object({}).strict(),
  'catalog.open': z.object({}).strict(),
  'catalog.switch': z.object({ key: catalogKey }).strict(),
  'catalog.reveal': z.object({ key: catalogKey.optional() }).strict(),
  'catalog.forget': z.object({ key: catalogKey }).strict()
}

/** Own keys only: `'toString' in NATIVE_SCHEMAS` is true, `Object.hasOwn` is not. */
export const isNativeOp = (op: unknown): op is NativeOp => typeof op === 'string' && Object.hasOwn(NATIVE_SCHEMAS, op)

/**
 * Gate for `ck:invoke`: the calling frame must be the app (not an iframe/navigated page) and the op must be on the
 * allowlist. Returns the op; throws `forbidden sender` / `unknown op`.
 */
export function checkNativeOp(frameUrl: string | null | undefined, isAppUrl: (url: string) => boolean, op: unknown): NativeOp {
  if (!frameUrl || !isAppUrl(frameUrl)) throw new Error('forbidden sender')
  if (!isNativeOp(op)) throw new Error('unknown op')
  return op
}

/** Validated arguments for `op` (missing args = `{}`); throws `invalid args for <op>`. */
export function parseNativeArgs<K extends NativeOp>(op: K, args: unknown): NativeOps[K]['args'] {
  const parsed = NATIVE_SCHEMAS[op].safeParse(args ?? {})
  if (!parsed.success) throw new Error(`invalid args for ${op}`)
  return parsed.data
}

/** Electron menu template for a renderer menu spec; `pick` receives the clicked item's id. */
export function buildMenu(items: MenuItemSpec[], pick: (id: string) => void): MenuItemConstructorOptions[] {
  return items.map((i): MenuItemConstructorOptions => {
    if (i.type === 'separator') return { type: 'separator' }
    const id = i.id
    return {
      label: i.label,
      type: i.type === 'checkbox' ? 'checkbox' : 'normal',
      checked: i.checked,
      enabled: i.enabled !== false,
      accelerator: i.accelerator,
      registerAccelerator: false,
      submenu: i.submenu ? buildMenu(i.submenu, pick) : undefined,
      click: id ? () => pick(id) : undefined
    }
  })
}

function humanSize(n: number): string {
  const one = new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (n > 1e9) return t('format.bytes.gb', { n: one.format(n / 1e9) })
  if (n > 1e6) return t('format.bytes.mb', { n: one.format(n / 1e6) })
  return t('format.bytes.kb', { n: new Intl.NumberFormat(getLocale()).format(Math.max(1, Math.round(n / 1e3))) })
}

/** Native confirm text for moving files to the Trash: count + total size, up to six names, what Put Back restores. */
export function trashPrompt(paths: readonly { path: string; size: number }[]): { message: string; detail: string } {
  const total = paths.reduce((s, p) => s + p.size, 0)
  const sample = paths
    .slice(0, 6)
    .map((p) => `• ${basename(p.path)}`)
    .join('\n')
  const more = paths.length > 6 ? `\n${t('dialogs.trash.more', { count: paths.length - 6 })}` : ''
  return {
    message: t('dialogs.trash.message', { count: paths.length, size: humanSize(total) }),
    detail: `${sample}${more}\n\n${t('dialogs.trash.detail')}`
  }
}

/** macOS `getAccentColor()` (`rrggbbaa`) as `#rrggbb`; null when it is not a hex colour. */
export const accentHex = (c: string): string | null => (/^[0-9a-f]{6}/i.test(c) ? `#${c.slice(0, 6).toLowerCase()}` : null)

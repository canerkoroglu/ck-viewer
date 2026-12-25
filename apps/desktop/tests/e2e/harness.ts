/**
 * End-to-end harness: launches the built app (`out/main/index.js`) with Playwright's Electron driver, an isolated
 * profile and a throwaway copy of the fixture library, and exposes typed RPC / native / command helpers that run in
 * the renderer. Assertions go through DOM and RPC state; screenshots are failure artifacts only.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import sharp from 'sharp'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import type { Method, ParamsIn, ResultOf } from '@shared/contract'
import type { NativeOp, NativeOps } from '@shared/native'
import type { CkApi } from '../../src/preload/api'

export const APP_DIR = resolve(import.meta.dirname, '../..')
const MAIN_JS = join(APP_DIR, 'out/main/index.js')
const FIXTURE_LIBRARY = join(APP_DIR, '.cache/fixtures/library')
const FIXTURE_RAW = join(APP_DIR, '.cache/fixtures/media/raw/fuji-xt20.RAF')
/** Failure screenshots + kept profiles: `CK_E2E_ARTIFACTS` or `.cache/e2e/<run>`. */
export const ARTIFACTS = resolve(process.env.CK_E2E_ARTIFACTS ?? join(APP_DIR, '.cache/e2e', new Date().toISOString().replaceAll(':', '-')))

/** Burst frames: same camera, one second apart (≤ `stacks.burstGapSec`), nearly identical pixels (dHash close). */
const BURST = ['2025:06:01 12:00:01', '2025:06:01 12:00:02', '2025:06:01 12:00:03', '2025:06:01 12:00:04']

export function requireBuildAndFixtures(): void {
  const missing = [
    [MAIN_JS, 'pnpm build'],
    [FIXTURE_LIBRARY, 'pnpm fixtures'],
    [FIXTURE_RAW, 'pnpm fixtures (media)']
  ].filter(([p]) => !existsSync(p))
  if (missing.length) throw new Error(`e2e prerequisites missing:\n${missing.map(([p, fix]) => `  ${relative(APP_DIR, p)} → run \`${fix}\``).join('\n')}`)
}

/**
 * Copy of the fixture library plus a `stacks/` folder: a RAW+JPEG pair (same stem) and a 4-frame burst.
 * Timestamps are preserved so the copy is byte- and mtime-identical to the fixtures.
 */
export async function makeLibrary(dir: string): Promise<string> {
  const lib = join(dir, 'library')
  cpSync(FIXTURE_LIBRARY, lib, { recursive: true, preserveTimestamps: true })
  const stacks = join(lib, 'stacks')
  mkdirSync(stacks)
  cpSync(FIXTURE_RAW, join(stacks, 'DSCF0001.RAF'), { preserveTimestamps: true })
  writeFileSync(
    join(stacks, 'DSCF0001.JPG'),
    await sharp({ create: { width: 600, height: 400, channels: 3, background: { r: 200, g: 120, b: 60 } } })
      .jpeg()
      .withExif({ IFD0: { Make: 'FUJIFILM', Model: 'X-T20' }, IFD2: { DateTimeOriginal: '2017:03:08 15:25:01' } })
      .toBuffer()
  )
  const base = await sharp({
    create: { width: 640, height: 480, channels: 3, background: { r: 30, g: 80, b: 150 } }
  })
    .composite([{ input: Buffer.from('<svg width="640" height="480"><circle cx="320" cy="240" r="150" fill="#e8c040"/></svg>') }])
    .png()
    .toBuffer()
  for (const [i, taken] of BURST.entries()) {
    // A 1-px shift per frame: different bytes, same perceptual hash neighbourhood.
    const frame = sharp(base).extract({ left: i, top: 0, width: 636, height: 480 })
    writeFileSync(
      join(stacks, `burst-${i + 1}.jpg`),
      await frame
        .jpeg({ quality: 85 })
        .withExif({ IFD0: { Make: 'Fujifilm', Model: 'X-T5' }, IFD2: { DateTimeOriginal: taken } })
        .toBuffer()
    )
  }
  return lib
}

export interface FileFingerprint {
  sha256: string
  size: number
  /** Exact (ns) — any touch of an original counts as a modification. */
  mtimeNs: bigint
}

/** Every file under `dir` (hidden ones included) → content hash, size, mtime. */
export function manifest(dir: string): Map<string, FileFingerprint> {
  const out = new Map<string, FileFingerprint>()
  const walk = (abs: string): void => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const p = join(abs, ent.name)
      if (ent.isDirectory()) walk(p)
      else if (ent.isFile()) {
        const st = statSync(p, { bigint: true })
        out.set(relative(dir, p).replaceAll('\\', '/'), {
          sha256: createHash('sha256').update(readFileSync(p)).digest('hex'),
          size: Number(st.size),
          mtimeNs: st.mtimeNs
        })
      }
    }
  }
  walk(dir)
  return out
}

export interface ManifestDiff {
  changed: string[]
  removed: string[]
  added: string[]
}

export function diffManifest(before: Map<string, FileFingerprint>, after: Map<string, FileFingerprint>): ManifestDiff {
  const diff: ManifestDiff = { changed: [], removed: [], added: [] }
  for (const [rel, fp] of before) {
    const now = after.get(rel)
    if (!now) diff.removed.push(rel)
    else if (now.sha256 !== fp.sha256 || now.size !== fp.size || now.mtimeNs !== fp.mtimeNs) diff.changed.push(rel)
  }
  for (const rel of after.keys()) if (!before.has(rel)) diff.added.push(rel)
  return diff
}

/**
 * A sidecar is legitimate when it is `<name>.xmp` or `<stem>.xmp` for a photo that already existed in the same
 * folder (core/xmp/sidecar.ts naming).
 */
export function isSidecarOf(rel: string, originals: Iterable<string>): boolean {
  if (!rel.toLowerCase().endsWith('.xmp')) return false
  const target = rel.slice(0, -4).toLowerCase()
  for (const o of originals) {
    const lower = o.toLowerCase()
    if (lower === target || lower.replace(/\.[^./]+$/, '') === target) return true
  }
  return false
}

type RendererGlobal = { ck: CkApi }

export interface CkApp {
  app: ElectronApplication
  win: Page
  profile: string
  /** Renderer errors (console.error / uncaught) seen so far. */
  errors: string[]
  rpc<M extends Method>(method: M, params: ParamsIn<M>): Promise<ResultOf<M>>
  native<K extends NativeOp>(op: K, args: NativeOps[K]['args']): Promise<NativeOps[K]['result']>
  /** Runs an app command (palette / menu command id) through the renderer's command event. */
  command(name: string): Promise<void>
  close(): Promise<void>
}

/**
 * Launches the built app on an isolated profile; the folder dialog is stubbed to return `library`.
 * `verbose` (or `CK_E2E_VERBOSE=1`) forwards the app's stderr (main + utility process logs).
 */
export async function launch(opts: { library: string; profile?: string; verbose?: boolean }): Promise<CkApp> {
  const profile = opts.profile ?? mkdtempSync(join(tmpdir(), 'ck-e2e-profile-'))
  const env: Record<string, string> = {}
  // Never the dev server: the suite drives the built renderer.
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  // Launch the app directory (package.json `main` → out/main/index.js), not the script: Electron then reports the app's
  // own name and version (app.getVersion()) instead of its own, as in a packaged build.
  const app = await electron.launch({ args: [APP_DIR], cwd: APP_DIR, env: { ...env, CK_USER_DATA_DIR: profile, CK_LOG_LEVEL: 'info' }, timeout: 60_000 })
  const errors: string[] = []
  if (opts.verbose || process.env.CK_E2E_VERBOSE) app.process().stderr?.on('data', (d: Buffer) => process.stderr.write(d))
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, opts.library)
  const win = await app.firstWindow()
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await win.waitForLoadState('domcontentloaded')
  return {
    app,
    win,
    profile,
    errors,
    // Callbacks run in the renderer (serialised; no closures). The Node-side tsconfig has no DOM lib, so the
    // preload's `window.ck` is typed through RendererGlobal.
    rpc: async <M extends Method>(method: M, params: ParamsIn<M>) =>
      (await win.evaluate(([m, p]) => (globalThis as unknown as RendererGlobal).ck.rpc(m, p), [method, params] as const)) as ResultOf<M>, // contract result type of `method`
    native: (op, args) => win.evaluate(([o, a]) => (globalThis as unknown as RendererGlobal).ck.native(o, a), [op, args] as const),
    // Same path as a menu command: main → 'ck:command' → preload onCommand → App command().
    command: (name) =>
      app.evaluate(({ BrowserWindow }, cmd) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ck:command', cmd)
      }, name),
    close: () => app.close()
  }
}

/** Jobs list empty on two consecutive polls (tasks hand over to each other). */
export async function waitIdle(ck: CkApp, timeout: number): Promise<void> {
  const end = Date.now() + timeout
  let quiet = 0
  while (quiet < 2) {
    if (Date.now() > end) throw new Error(`jobs still running after ${timeout} ms: ${JSON.stringify(await ck.rpc('jobs.list', {}))}`)
    quiet = (await ck.rpc('jobs.list', {})).length ? 0 : quiet + 1
    await ck.win.waitForTimeout(1000)
  }
}

/** Escape out of overlays, then All Photos in the grid. */
export async function showAll(ck: CkApp): Promise<void> {
  await ck.win.keyboard.press('Escape')
  await ck.win.locator('#ck-sidebar [data-label="All Photos"]').first().click()
  await ck.win.locator('#ck-grid').waitFor({ timeout: 15_000 })
}

/** Saves a screenshot of the current window under ARTIFACTS (failure evidence; never asserted on). */
export async function screenshot(ck: CkApp | null, name: string): Promise<string | null> {
  if (!ck || ck.win.isClosed()) return null
  mkdirSync(ARTIFACTS, { recursive: true })
  const path = join(ARTIFACTS, `${name.replaceAll(/[^\w-]+/g, '-').slice(0, 80)}.png`)
  await ck.win.screenshot({ path, timeout: 10_000 }).catch(() => undefined) // a hung renderer must not mask the original failure
  return path
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

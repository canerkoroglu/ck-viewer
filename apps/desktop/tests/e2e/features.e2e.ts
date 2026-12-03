/**
 * End-to-end checks of the 0.3 features on their own app instance: Photo › Rotate (menu command, undo, originals
 * untouched), the Hidden photos lock (Touch ID stubbed in main, real lock screen and relock on leaving Hidden),
 * Import from Card or Folder (a temp "card" with DCIM copied into dated folders and catalogued), the best shot of a
 * burst, the Finder Quick Action and Catalogs info. Nothing is written outside the temp profile/library.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { TileDTO } from '@shared/types'
import { ARTIFACTS, launch, makeLibrary, manifest, removeDir, requireBuildAndFixtures, screenshot, showAll, waitIdle, type CkApp } from './harness'

const UI = { timeout: 15_000 }
let ck: CkApp | null = null
let work = ''
let library = ''
let failed = false
let byName = new Map<string, TileDTO>()

function app(): CkApp {
  if (!ck) throw new Error('app is not running')
  return ck
}

/** The next native folder dialog answers `dir` (main process). */
const nextDialog = (dir: string) =>
  app().app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, dir)

async function tiles(): Promise<Map<string, TileDTO>> {
  const q = await app().rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' } } })
  const all = await app().rpc('query.window', { queryId: q.queryId, start: 0, count: q.total })
  await app().rpc('query.close', { queryId: q.queryId })
  return new Map(all.map((t) => [t.name, t]))
}

beforeAll(async () => {
  requireBuildAndFixtures()
  work = realpathSync(mkdtempSync(join(tmpdir(), 'ck-e2e-features-')))
  library = await makeLibrary(work)
  ck = await launch({ library, profile: join(work, 'profile') })
})

beforeEach(({ onTestFailed }) => {
  onTestFailed(() => {
    failed = true
  })
})

afterAll(async () => {
  if (failed) await screenshot(ck, 'features-failure')
  await ck?.close()
  if (!failed) removeDir(work)
  else console.log(`features e2e artifacts: ${ARTIFACTS}, work dir kept: ${work}`)
})

describe('0.3 features', () => {
  it('setup: the library is catalogued', async () => {
    const { rpc, native, win } = app()
    const token = await native('dialog.addFolder', {})
    if (!token) throw new Error('folder dialog stub returned nothing')
    await rpc('library.addRoot', { pathToken: token.token })
    await rpc('settings.set', { key: 'app.firstRunDone', value: true })
    await win.reload()
    await expect.poll(async () => (await rpc('core.status', {})).photoCount, { timeout: 90_000, interval: 1000 }).toBe(manifest(library).size)
    await waitIdle(app(), 120_000)
    byName = await tiles()
  }, 240_000)

  it('rotates the focused photo from the menu, undoes, and never touches the original', async () => {
    const { rpc, win, command } = app()
    const before = manifest(library)
    await showAll(app())
    const first = win.locator('#ck-grid [data-photo-id]').first()
    // Tiles settle once thumbnails and the layout have loaded.
    await first.waitFor(UI)
    await win.waitForTimeout(1500)
    await first.click({ force: true })
    const id = Number(await first.getAttribute('data-photo-id'))
    const d0 = await rpc('photo.detail', { id })
    expect(d0.rotation).toBe(0)
    await command('rotate-right')
    await expect.poll(async () => (await rpc('photo.detail', { id })).rotation, { timeout: 10_000 }).toBe(90)
    const d1 = await rpc('photo.detail', { id })
    expect([d1.w, d1.h]).toEqual([d0.h, d0.w])
    expect(d1.tv).toBeGreaterThan(d0.tv)
    expect(d1.nativeViewable).toBe(false)
    // The rotated pixels render (thumbnail and preview) without errors.
    await expect.poll(async () => (await rpc('photo.detail', { id })).tv, { timeout: 30_000 }).toBeGreaterThan(d1.tv - 1)
    await win.keyboard.press('Enter')
    await win.locator('img[src^="ck://preview/"]').first().waitFor(UI)
    await expect.poll(async () => (await rpc('photo.detail', { id })).tv, { timeout: 30_000 }).toBeGreaterThan(d0.tv)
    await win.waitForTimeout(2000)
    const shown = await win.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelectorAll(
              s: string
            ): ArrayLike<{ naturalWidth: number; naturalHeight: number; src: string; getBoundingClientRect(): { width: number; height: number } }>
          }
        }
      ).document
      return Array.from(doc.querySelectorAll('img[src^="ck://preview/"], img[src^="ck://full/"], img[src^="ck://original/"]')).map((i) => ({
        src: i.src,
        nw: i.naturalWidth,
        nh: i.naturalHeight,
        w: Math.round(i.getBoundingClientRect().width),
        h: Math.round(i.getBoundingClientRect().height)
      }))
    })
    // The viewer shows the turned pixels: the landscape original comes back as a portrait preview, shown portrait.
    const pv = shown.find((x) => x.src.startsWith('ck://preview/'))
    expect(pv && pv.nw < pv.nh && pv.w < pv.h).toBe(true)
    await screenshot(app(), 'rotate-viewer')
    await win.keyboard.press('r')
    await expect.poll(async () => (await rpc('photo.detail', { id })).rotation, { timeout: 10_000 }).toBe(180)
    await win.keyboard.press('Escape')
    await command('undo')
    await command('undo')
    await expect.poll(async () => (await rpc('photo.detail', { id })).rotation, { timeout: 10_000 }).toBe(0)
    // Originals are byte-identical (a sidecar may have been written next to them).
    const after = manifest(library)
    for (const [rel, fp] of before) expect(after.get(rel)).toEqual(fp)
  })

  it('locks Hidden behind Touch ID (stubbed), shows the lock screen and locks again on leaving', async () => {
    const { rpc, native, win, app: electronApp } = app()
    const hiddenId = [...byName.values()].find((t) => t.mt !== 'video')!.id
    await rpc('photo.setHidden', { sel: { include: [hiddenId] }, hidden: true })
    // The renderer can't switch the lock through settings.
    await expect(rpc('settings.set', { key: 'privacy.lockHidden', value: true })).rejects.toThrow()
    await electronApp.evaluate(({ systemPreferences }) => {
      const g = globalThis as unknown as { ckTouchIdPrompts: number }
      g.ckTouchIdPrompts = 0
      systemPreferences.canPromptTouchID = () => true
      systemPreferences.promptTouchID = async () => {
        g.ckTouchIdPrompts++
      }
    })
    expect(await native('privacy.setHiddenLock', { on: true })).toEqual({ enabled: true, open: false })
    const q = await rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' }, includeHidden: true } })
    expect(await rpc('query.window', { queryId: q.queryId, start: 0, count: q.total }).then((r) => r.some((t) => t.id === hiddenId))).toBe(false)
    await rpc('query.close', { queryId: q.queryId })

    await win.keyboard.press('Escape')
    await win.locator('#ck-sidebar [data-label="Hidden"]').first().click()
    await win.getByText('Hidden photos are locked').waitFor(UI)
    await screenshot(app(), 'hidden-locked')
    await win.getByRole('button', { name: 'Unlock with Touch ID' }).click()
    await win.locator(`#ck-grid [data-photo-id="${hiddenId}"]`).waitFor(UI)
    const prompts = await electronApp.evaluate(() => (globalThis as unknown as { ckTouchIdPrompts: number }).ckTouchIdPrompts)
    expect(prompts).toBe(2)
    await showAll(app())
    await expect.poll(async () => (await rpc('privacy.hiddenLock', {})).open, { timeout: 10_000 }).toBe(false)
    expect(await native('privacy.setHiddenLock', { on: false })).toEqual({ enabled: false, open: true })
    await rpc('photo.setHidden', { sel: { include: [hiddenId] }, hidden: false })
  })

  it('imports from a card into dated folders, catalogues them, and skips them the second time', async () => {
    const { rpc, native, command, win } = app()
    const card = join(work, 'CARD')
    const dcim = join(card, 'DCIM', '100FUJI')
    mkdirSync(dcim, { recursive: true })
    for (const n of ['burst-1.jpg', 'burst-2.jpg', 'DSCF0001.RAF']) copyFileSync(join(library, 'stacks', n), join(dcim, n.replace('burst', 'IMG')))
    const dest = join(library, 'Imported')
    mkdirSync(dest)
    const photosBefore = (await rpc('core.status', {})).photoCount

    await nextDialog(card)
    const src = await native('dialog.openFile', { directory: true })
    const s = await rpc('ingest.open', { sourceToken: src!.token })
    await nextDialog(dest)
    const dst = await native('dialog.openFile', { directory: true })
    await rpc('ingest.setDest', { sessionId: s.sessionId, token: dst!.token })
    const options = { folders: '{date:YYYY}/{date:YYYY-MM-DD}', rename: null, skipDuplicates: false, eject: false }
    const p = await rpc('ingest.preview', { sessionId: s.sessionId, options })
    expect(p).toMatchObject({ files: 3, toCopy: 3, raw: 1, templateError: null })
    const r = await rpc('ingest.run', { sessionId: s.sessionId, options })
    expect(r).toMatchObject({ copied: 3, failed: 0 })
    expect(readdirSync(dest).length).toBeGreaterThan(0)
    await expect.poll(async () => (await rpc('core.status', {})).photoCount, { timeout: 60_000, interval: 1000 }).toBe(photosBefore + 3)
    const again = await rpc('ingest.preview', { sessionId: s.sessionId, options: { ...options, skipDuplicates: true } })
    expect(again.toCopy).toBe(0)
    await rpc('ingest.close', { sessionId: s.sessionId })

    // The sheet itself opens from the menu command and lists the folder chooser.
    await command('import-card')
    await win.getByText('Choose Folder…').first().waitFor(UI)
    await screenshot(app(), 'import-sheet')
    await win.keyboard.press('Escape')
  })

  it('suggests a best shot in the burst', async () => {
    const { rpc } = app()
    await waitIdle(app(), 120_000)
    // Collapsed queries show one tile per stack (the cover, which follows the best shot): any burst frame will do.
    const burst = [...(await tiles()).values()].find((t) => t.name.startsWith('burst-'))!
    await expect.poll(async () => (await rpc('stacks.forPhoto', { photoId: burst.id }))?.bestId ?? null, { timeout: 60_000, interval: 1000 }).not.toBeNull()
    const preview = await rpc('stacks.bestPreview', {})
    expect(preview).toBeTruthy()
  })

  it('offers the Finder Quick Action and reports the open catalog', async () => {
    const { native } = app()
    expect(await native('finder.quickAction', {})).toMatchObject({ available: true })
    const info = await native('catalog.info', {})
    expect(info).toBeTruthy()
  })

  it('lets the window be dragged from the empty middle of the toolbar, not from its controls', async () => {
    const { win } = app()
    await showAll(app())
    // Effective -webkit-app-region at a point: the nearest ancestor that sets one (none = not a drag area).
    const regions = await win.evaluate(() => {
      type El = { parentElement: El | null; tagName: string; getBoundingClientRect(): { left: number; right: number; top: number; height: number } }
      const g = globalThis as unknown as {
        document: { querySelector(s: string): El | null; elementFromPoint(x: number, y: number): El | null }
        getComputedStyle(e: El): { getPropertyValue(p: string): string }
      }
      const header = g.document.querySelector('header')!
      const r = header.getBoundingClientRect()
      const at = (x: number) => {
        for (let e = g.document.elementFromPoint(x, r.top + r.height / 2); e; e = e.parentElement) {
          const v = g.getComputedStyle(e).getPropertyValue('-webkit-app-region').trim()
          if (v === 'drag' || v === 'no-drag') return { v, tag: e.tagName }
        }
        return { v: 'none', tag: '' }
      }
      const search = g.document.querySelector('header input')!.getBoundingClientRect()
      return { middle: [0.35, 0.42, 0.5].map((f) => at(r.left + (search.left - r.left) * f + 120)), search: at(search.left + 20), button: at(r.right - 20) }
    })
    for (const m of regions.middle) expect(m.v).toBe('drag')
    expect(regions.search.v).toBe('no-drag')
    expect(regions.button.v).toBe('no-drag')
  })

  it('showed no renderer errors', () => {
    expect(app().errors.filter((e) => !/ResizeObserver/.test(e))).toEqual([])
  })
})

/**
 * End-to-end walk through the built app: first run → library → thumbnails → rating keys → filter → viewer →
 * Quick Look → Go to → map → people → duplicates → stacks → culling, then proves the originals were never modified.
 * Each step asserts on DOM / RPC state and only relies on the library having been added; screenshots of failing
 * steps land in ARTIFACTS. Run with `pnpm test:e2e` after `pnpm build` (and `pnpm fixtures`).
 */
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Locator } from 'playwright'
import type { RuleNode } from '@shared/query'
import {
  ARTIFACTS,
  diffManifest,
  isSidecarOf,
  launch,
  makeLibrary,
  manifest,
  removeDir,
  requireBuildAndFixtures,
  screenshot,
  type CkApp,
  type FileFingerprint
} from './harness'

const UI = { timeout: 15_000 }
const POLL = { timeout: 30_000, interval: 500 }

let ck: CkApp | null = null
let work = ''
let library = ''
let originals = new Map<string, FileFingerprint>()
let failed = false
/** Photo rated in the keyboard step; its sidecar must appear (sidecar policy) and nothing else may change. */
let ratedName: string | null = null

function app(): CkApp {
  if (!ck) throw new Error('app is not running')
  return ck
}
const tiles = () => app().win.locator('#ck-grid [data-photo-id]')
const tileId = async (tile: Locator) => Number(await tile.getAttribute('data-photo-id'))
const filesUnder = (folder: string) => [...originals.keys()].filter((rel) => rel.startsWith(`${folder}/`)).length

async function countWhere(rules: RuleNode): Promise<number> {
  const q = await app().rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' }, rules } })
  await app().rpc('query.close', { queryId: q.queryId })
  return q.total
}

/** Jobs list empty on two consecutive polls (tasks hand over to each other). */
async function waitIdle(timeout: number): Promise<void> {
  const end = Date.now() + timeout
  let quiet = 0
  while (quiet < 2) {
    if (Date.now() > end) throw new Error(`jobs still running after ${timeout} ms: ${JSON.stringify(await app().rpc('jobs.list', {}))}`)
    quiet = (await app().rpc('jobs.list', {})).length ? 0 : quiet + 1
    await app().win.waitForTimeout(1000)
  }
}

async function showAll(): Promise<void> {
  const { win } = app()
  await win.keyboard.press('Escape')
  await win.locator('#ck-sidebar [data-label="All Photos"]').first().click()
  await win.locator('#ck-grid').waitFor(UI)
}

/** Go to bar: type a folder name, pick that destination, land in that folder. */
async function gotoFolder(name: string): Promise<void> {
  const { win, command } = app()
  await command('go-to')
  const bar = win.locator('[role=dialog][aria-label="Go to"]')
  await bar.waitFor(UI)
  await bar.locator('input[role=combobox]').fill(name)
  await bar.locator('#ck-goto-list [role=option]', { hasText: name }).first().click(UI)
  await bar.waitFor({ state: 'hidden', ...UI })
  await expect.poll(() => win.locator('nav[aria-label="Folder path"] [aria-current=location]').first().textContent(), POLL).toContain(name)
}

beforeAll(async () => {
  requireBuildAndFixtures()
  work = realpathSync(mkdtempSync(join(tmpdir(), 'ck-e2e-')))
  library = await makeLibrary(work)
  originals = manifest(library)
  ck = await launch({ library, profile: join(work, 'profile') })
  // Isolation: no network (map tiles, model downloads), no Keychain prompt, no tour overlay stealing keys.
  for (const [key, value] of [
    ['privacy.offline', true],
    ['faces.highAccuracy', false],
    ['faces.encryptVectors', false],
    ['map.terrain', false],
    ['map.buildings3d', false],
    ['app.tourDone', true]
  ] as const)
    await ck.rpc('settings.set', { key, value })
}, 180_000)

beforeEach(({ task, onTestFailed }) => {
  onTestFailed(async () => {
    failed = true
    const shot = await screenshot(ck, task.name)
    console.log(`[e2e] "${task.name}" failed; screenshot ${shot ?? 'n/a'}; renderer errors: ${JSON.stringify(ck?.errors.slice(-10) ?? [])}`)
  })
})

afterAll(async () => {
  await ck?.close().catch(() => undefined) // already closed by the originals step
  if (failed) console.log(`[e2e] kept library + profile for inspection: ${work} (artifacts: ${ARTIFACTS})`)
  else if (work) removeDir(work)
})

describe('CK Viewer end to end', () => {
  it('first run: the welcome sheet adds the library through the folder dialog and saves the edit policy', async () => {
    const { win, rpc } = app()
    const sheet = win.locator('[data-first-run]')
    await sheet.waitFor({ timeout: 30_000 })
    await sheet.getByRole('button', { name: 'Continue' }).click()
    await sheet.getByRole('button', { name: 'Choose a folder…' }).click()
    await sheet.getByText(`✓ ${library}`).waitFor(UI)
    await sheet.getByRole('button', { name: 'Continue' }).click()
    await sheet.getByRole('button', { name: /Catalog \+ XMP sidecars/ }).click()
    await sheet.getByRole('button', { name: 'Continue' }).click()
    await sheet.getByRole('button', { name: 'Start' }).click()
    await sheet.waitFor({ state: 'hidden', ...UI })

    expect((await rpc('library.listRoots', {})).map((r) => r.path)).toEqual([library])
    const settings = await rpc('settings.getAll', {})
    expect(settings['app.firstRunDone']).toBe(true)
    expect(settings['metadata.writePolicy']).toBe('sidecar')
  })

  it('catalogues every file and shows loaded thumbnails in the grid', async () => {
    const { win, rpc } = app()
    await expect.poll(async () => (await rpc('core.status', {})).photoCount, { timeout: 90_000, interval: 1000 }).toBe(originals.size)
    await win.locator('#ck-grid').waitFor(UI)
    const loaded = () =>
      win
        .locator('#ck-grid img[src^="ck://thumb/"]')
        .evaluateAll((imgs: { complete: boolean; naturalWidth: number }[]) => imgs.filter((i) => i.complete && i.naturalWidth > 0).length)
    await expect.poll(loaded, { timeout: 90_000, interval: 1000 }).toBeGreaterThanOrEqual(8)
    expect(await tiles().count()).toBeGreaterThanOrEqual(8)
    // Later steps assume metadata (dates, EXIF) and thumbnails are done, so the grid order is stable.
    await waitIdle(180_000)
  }, 300_000)

  it('rating and label keys change the selected photo in the catalog and on the tile', async () => {
    const { win, rpc } = app()
    await showAll()
    // Read the id first: tiles re-render while background work lands, the id is what the keys act on.
    const id = await tileId(tiles().first())
    await win.locator(`#ck-grid [data-photo-id="${id}"]`).click()
    await win.keyboard.press('4')
    await win.keyboard.press('6')
    await expect.poll(async () => (await rpc('photo.detail', { id })).rating, POLL).toBe(4)
    expect((await rpc('photo.detail', { id })).label).toBe('red')
    await expect.poll(() => win.locator(`#ck-grid [data-photo-id="${id}"]`).getAttribute('aria-label'), POLL).toContain('4 stars')
    ratedName = (await rpc('photo.detail', { id })).file?.name ?? null
    expect(ratedName).not.toBeNull()
  })

  it('a rating filter in the search box narrows the grid to the matching photos', async () => {
    const { win } = app()
    await showAll()
    const expected = await countWhere({ field: 'rating', cmp: '>=', value: 4 })
    expect(expected).toBeGreaterThan(0)
    expect(expected).toBeLessThan(originals.size)
    const search = win.locator('#ck-search')
    await search.fill('rating:>=4')
    await search.press('Enter')
    await expect.poll(() => tiles().count(), POLL).toBe(expected)
    for (const label of await tiles().evaluateAll((els: { getAttribute(n: string): string | null }[]) => els.map((e) => e.getAttribute('aria-label'))))
      expect(label).toMatch(/[45] stars/)
    await search.fill('')
    await search.press('Enter')
    await expect.poll(() => tiles().count(), POLL).toBeGreaterThan(expected)
  })

  it('Enter opens the viewer on the focused photo and Escape closes it', async () => {
    const { win } = app()
    await showAll()
    await tiles().nth(1).click()
    await win.keyboard.press('Enter')
    const viewer = win.locator('[role=dialog][aria-label="Viewer"]')
    await viewer.waitFor(UI)
    expect(await viewer.isVisible()).toBe(true)
    await win.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden', ...UI })
    expect(await win.locator('#ck-grid').isVisible()).toBe(true)
  })

  it('Space toggles Quick Look over the grid', async () => {
    const { win } = app()
    await showAll()
    await tiles().nth(2).click()
    await win.keyboard.press(' ')
    const look = win.locator('[role=dialog][aria-label="Quick Look"]')
    await look.waitFor(UI)
    expect(await look.textContent()).toMatch(/\d+\s*\/\s*\d+/)
    await win.keyboard.press(' ')
    await look.waitFor({ state: 'hidden', ...UI })
  })

  it('the Go to bar jumps to a folder by name', async () => {
    await gotoFolder('trip-japan')
    await expect.poll(() => tiles().count(), POLL).toBe(filesUnder('trip-japan'))
  })

  it('the map view renders a WebGL canvas (offline: cached world map)', async () => {
    const { win, command } = app()
    await showAll()
    await command('view-map')
    const canvas = win.locator('.maplibregl-canvas').first()
    await canvas.waitFor({ timeout: 30_000 })
    await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0, POLL).toBeGreaterThan(100)
  })

  it('enabling face recognition finds faces and shows unknown-person clusters', async () => {
    const { win, rpc } = app()
    await rpc('settings.set', { key: 'faces.enabled', value: true })
    await expect.poll(async () => (await rpc('people.summary', {})).faces, { timeout: 240_000, interval: 2000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await rpc('people.clusters', { minSize: 3 })).length, { timeout: 120_000, interval: 2000 }).toBeGreaterThan(0)
    await win.keyboard.press('Escape')
    await win.locator('#ck-sidebar [data-label="People"]').first().click()
    await win.locator('h1', { hasText: 'People' }).first().waitFor(UI)
    await expect.poll(() => win.locator('button[aria-label^="Unknown person,"]').count(), POLL).toBeGreaterThan(0)
  }, 400_000)

  it('the duplicates scan groups the exact copy with its original', async () => {
    const { win, rpc, command } = app()
    const groupWithCopy = async () => {
      await rpc('dupes.scan', {})
      const { groups } = await rpc('dupes.groups', { offset: 0, limit: 200 })
      return groups.find((g) => g.members.some((m) => m.name === 'copy-of-first.jpg'))?.members.length ?? 0
    }
    await expect.poll(groupWithCopy, { timeout: 120_000, interval: 3000 }).toBeGreaterThanOrEqual(2)
    await command('find-duplicates')
    await win.locator('h1', { hasText: 'Duplicates' }).first().waitFor(UI)
    await expect.poll(() => win.locator('[aria-label="Select group"]').count(), POLL).toBeGreaterThan(0)
  }, 180_000)

  it('stacks: the RAW+JPEG pair and the burst collapse to one tile each', async () => {
    const { win, rpc } = app()
    // Other fixtures may stack too (e.g. same-camera copies), so only require at least one of each kind here.
    const found = async () => {
      const { byKind } = await rpc('stacks.rescan', {})
      return byKind.raw_jpeg >= 1 && byKind.burst >= 1
    }
    await expect.poll(found, { timeout: 120_000, interval: 3000 }).toBe(true)
    await gotoFolder('stacks')
    await win.locator('#ck-grid button[aria-label^="RAW + JPEG stack of 2"]').waitFor(UI)
    await win.locator('#ck-grid button[aria-label^="Burst stack of 4"]').waitFor(UI)
    await expect.poll(() => tiles().count(), POLL).toBe(2)
  }, 180_000)

  it('culling keys pick and reject photos of a folder', async () => {
    const { win, command } = app()
    const picks = await countWhere({ field: 'flag', cmp: '=', value: 'pick' })
    const rejects = await countWhere({ field: 'flag', cmp: '=', value: 'reject' })
    await gotoFolder('trip-italy')
    await command('cull')
    await win.getByText(`of ${filesUnder('trip-italy')} reviewed`).waitFor(UI)
    const advance = win.locator('[role=switch][aria-label="Auto-advance"]')
    if ((await advance.getAttribute('aria-checked')) !== 'true') await advance.click()
    await win.keyboard.press('p')
    await win.getByText('1 picks').waitFor(UI)
    await win.keyboard.press('x')
    await win.getByText('1 rejects').waitFor(UI)
    expect(await win.getByText(`2 of ${filesUnder('trip-italy')} reviewed`).count()).toBe(1)
    await expect.poll(() => countWhere({ field: 'flag', cmp: '=', value: 'pick' }), POLL).toBe(picks + 1)
    await expect.poll(() => countWhere({ field: 'flag', cmp: '=', value: 'reject' }), POLL).toBe(rejects + 1)
    await win.keyboard.press('Escape')
  })

  it('originals are never modified: only .xmp sidecars next to photos were added', async () => {
    const { rpc } = app()
    await waitIdle(180_000)
    // Sidecars are allowed only because the first-run step chose the sidecar policy.
    expect((await rpc('settings.getAll', {}))['metadata.writePolicy']).toBe('sidecar')
    await app().close()
    ck = null
    const diff = diffManifest(originals, manifest(library))
    expect(diff.changed).toEqual([])
    expect(diff.removed).toEqual([])
    expect(diff.added.filter((rel) => !isSidecarOf(rel, originals.keys()))).toEqual([])
    // The rated photo's sidecar proves XMP writing actually ran, so the check above is not vacuous.
    expect(ratedName).not.toBeNull()
    const rated = [...originals.keys()].filter((rel) => rel === ratedName || rel.endsWith(`/${ratedName}`))
    expect(diff.added.some((rel) => isSidecarOf(rel, rated))).toBe(true)
  }, 240_000)
})

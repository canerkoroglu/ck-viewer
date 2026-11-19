/**
 * Focused end-to-end flows on their own app instance (library added over RPC, no first-run walk): the map's live area
 * filter versus opening/selecting photos outside it, stale online place search responses, dropping photos onto a
 * person (face pick mode) and grid marquee selection across a layout switch. User actions go through the real UI
 * (mouse, keyboard, DOM drop events, menu commands); RPC only seeds state (locations, a person) and reads results.
 * The NetGateway session is intercepted in main, so nothing reaches the network even with offline mode off.
 */
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { TileDTO } from '@shared/types'
import { PHOTO_DRAG_TYPE } from '../../src/renderer/src/lib/photoDrag'
import { ARTIFACTS, launch, makeLibrary, manifest, removeDir, requireBuildAndFixtures, screenshot, showAll, waitIdle, type CkApp } from './harness'

const UI = { timeout: 15_000 }
const POLL = { timeout: 30_000, interval: 250 }
/** Far from every location in the fixtures, so the drawn area holds exactly the photos placed here. */
const REYKJAVIK = { lat: 64.15, lon: -21.94 }
const SYDNEY = { lat: -33.87, lon: 151.21 }

let ck: CkApp | null = null
let work = ''
let library = ''
let failed = false
/** Every catalogued tile by file name (fixture names are unique). */
let byName = new Map<string, TileDTO>()

function app(): CkApp {
  if (!ck) throw new Error('app is not running')
  return ck
}
const idOf = (name: string): number => {
  const tile = byName.get(name)
  if (!tile) throw new Error(`no photo named ${name}`)
  return tile.id
}

/** Main-side state of the stubbed geocoder (see beforeAll). */
interface GeocoderStub {
  delays: Record<string, number>
  answered: string[]
}
type MainGlobal = { ckGeocoder: GeocoderStub }
/** The renderer globals these callbacks use (the Node-side tsconfig has no DOM lib; callbacks run in the renderer). */
type Dom = {
  requestAnimationFrame(cb: () => void): number
  localStorage: { getItem(key: string): string | null }
  document: { elementFromPoint(x: number, y: number): { closest(selector: string): unknown } | null }
  DataTransfer: new () => { setData(format: string, data: string): void }
}

/** The " · N selected" part of the status bar (0 when nothing is selected). */
async function selectedCount(): Promise<number> {
  const text = (await app().win.locator('footer').first().textContent()) ?? ''
  return Number(/(\d+) selected/.exec(text)?.[1] ?? 0)
}
const selectedIds = () =>
  app()
    .win.locator('#ck-grid [data-photo-id][aria-selected=true]')
    .evaluateAll((els: { getAttribute(n: string): string | null }[]) => els.map((e) => Number(e.getAttribute('data-photo-id'))).sort((a, b) => a - b))
/** Two animation frames in the renderer: state updates from messages handled so far have rendered. */
const nextFrames = () =>
  app().win.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const dom = globalThis as unknown as Dom
    dom.requestAnimationFrame(() => dom.requestAnimationFrame(() => resolve()))
    return promise
  })

beforeAll(async () => {
  requireBuildAndFixtures()
  work = realpathSync(mkdtempSync(join(tmpdir(), 'ck-e2e-flows-')))
  library = await makeLibrary(work)
  ck = await launch({ library, profile: join(work, 'profile') })
  // Every gateway request (map tiles, models, place search) is answered here: geocoder queries get one result named
  // "<query> Result" after an optional per-query delay, everything else a 503.
  await ck.app.evaluate(({ session }) => {
    const state: GeocoderStub = { delays: {}, answered: [] }
    ;(globalThis as unknown as MainGlobal).ckGeocoder = state
    session.fromPartition('ck-gateway', { cache: false }).protocol.handle('https', async (req) => {
      const url = new URL(req.url)
      if (url.hostname !== 'photon.komoot.io') return new Response('blocked by the e2e suite', { status: 503 })
      const q = url.searchParams.get('q') ?? ''
      const delay = Promise.withResolvers<void>()
      setTimeout(delay.resolve, state.delays[q] ?? 0)
      await delay.promise
      state.answered.push(q)
      const feature = { geometry: { coordinates: [10, 20] }, properties: { osm_type: 'N', osm_id: state.answered.length, name: `${q} Result` } }
      return Response.json({ features: [feature] })
    })
  })
  for (const [key, value] of [
    ['privacy.offline', true],
    ['faces.highAccuracy', false],
    ['faces.encryptVectors', false],
    ['map.terrain', false],
    ['map.buildings3d', false],
    ['metadata.writePolicy', 'catalog'],
    ['app.tourDone', true],
    ['app.firstRunDone', true]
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
  await ck?.close().catch(() => undefined)
  if (failed) console.log(`[e2e] kept library + profile for inspection: ${work} (artifacts: ${ARTIFACTS})`)
  else if (work) removeDir(work)
})

describe('CK Viewer flows', () => {
  it('setup: the library is catalogued and faces are indexed', async () => {
    const { rpc, native, win } = app()
    const token = await native('dialog.addFolder', {})
    if (!token) throw new Error('folder dialog stub returned nothing')
    await rpc('library.addRoot', { pathToken: token.token })
    await win.reload() // drops the first-run sheet shown before app.firstRunDone was set
    await expect.poll(async () => (await rpc('core.status', {})).photoCount, { timeout: 90_000, interval: 1000 }).toBe(manifest(library).size)
    await waitIdle(app(), 120_000)
    await rpc('settings.set', { key: 'faces.enabled', value: true })
    await expect.poll(async () => (await rpc('people.summary', {})).faces, { timeout: 120_000, interval: 1000 }).toBeGreaterThan(0)
    await waitIdle(app(), 120_000)
    const q = await rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' } } })
    byName = new Map((await rpc('query.window', { queryId: q.queryId, start: 0, count: q.total })).map((t) => [t.name, t]))
    await rpc('query.close', { queryId: q.queryId })
  }, 300_000)

  it('map with a drawn live area: strip and marker photos outside the area select / open (the area is dropped)', async () => {
    const { win, rpc, command } = app()
    // Locations: the trip-japan photos move to Reykjavik, one portrait sits alone in Sydney (fixtures keep theirs).
    const prefix = 'trip-japan/'
    const group = [...manifest(library).keys()]
      .filter((rel) => rel.startsWith(prefix) && byName.has(rel.slice(prefix.length)))
      .map((rel) => idOf(rel.slice(prefix.length)))
    expect(group.length).toBeGreaterThan(1)
    const sydney = idOf('S73-33208.jpg')
    await rpc('geo.setLocation', { selection: { include: group }, ...REYKJAVIK })
    await rpc('geo.setLocation', { selection: { include: [sydney] }, ...SYDNEY })

    await showAll(app())
    await command('view-map')
    await win.locator('.maplibregl-canvas').first().waitFor({ timeout: 30_000 })
    const tabs = win.getByRole('tablist').filter({ hasText: 'No location' })
    // The toolbar button, not Shift+M: focus is still on the sidebar tree, whose type-ahead takes letters.
    if (!(await tabs.isVisible())) await win.getByRole('button', { name: 'Photos in this area (Shift+M)' }).click()
    await tabs.waitFor(UI)
    const live = win.getByRole('switch', { name: 'Filter grid by area' })
    if ((await live.getAttribute('aria-checked')) !== 'true') await live.click()

    const groupMarker = win.locator(group.map((id) => `button[data-photo="${id}"]`).join(', '), { hasText: new RegExp(`^${group.length}$`) })
    const sydneyMarker = win.locator(`button[data-photo="${sydney}"]`)
    const areaChip = win.getByText('Area selected', { exact: true })
    const footer = win.locator('footer').first()
    /** Offline place search (GeoNames) flies the map there: markers then sit mid-view, not on the globe's rim. */
    const flyTo = async (place: RegExp) => {
      const input = win.locator('input[aria-label="Find a place on the map"]')
      // Cleared first: the same text again would not reopen the closed result list.
      await input.fill('')
      await input.fill(place.source.slice(1))
      await win.getByRole('button', { name: place }).first().click(UI)
    }
    /**
     * Screen box of `marker` once the camera rests: unchanged across 500 ms (maplibre rounds marker positions to whole
     * pixels, so the slow tail of a fly looks "stable" frame to frame while the camera still moves).
     */
    const restingBox = async (marker: typeof groupMarker) => {
      await marker.waitFor(UI)
      let last = ''
      for (const end = Date.now() + UI.timeout; Date.now() < end;) {
        const b = (await marker.boundingBox())!
        if (JSON.stringify(b) === last) return b
        last = JSON.stringify(b)
        await win.waitForTimeout(500)
      }
      throw new Error('the map never came to rest')
    }
    /** Shift-drag a box around the Reykjavik cluster: the live area narrows the grid query to those photos. */
    const drawArea = async () => {
      await flyTo(/^Reykjav/)
      const b = await restingBox(groupMarker)
      const map = (await win.locator('.maplibregl-canvas').first().boundingBox())!
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      await win.keyboard.down('Shift')
      await win.mouse.move(cx - 30, Math.max(map.y + 4, cy - 30))
      await win.mouse.down()
      await win.mouse.move(cx + 30, cy + 30, { steps: 6 })
      await win.mouse.up()
      await win.keyboard.up('Shift')
      await areaChip.waitFor(UI)
      await expect.poll(() => footer.textContent(), POLL).toContain(`${group.length} items`)
    }
    const notInView = win.getByText('This photo is not in the current view')
    const viewer = win.locator('[role=dialog][aria-label="Viewer"]')

    // Selecting a no-location photo in the strip: it is outside the area, so the area goes and the photo is selected.
    await drawArea()
    await win.getByRole('tab', { name: /^No location/ }).click()
    const strip = win.locator('div[draggable=true][title]')
    await expect.poll(() => strip.count(), POLL).toBeGreaterThan(1)
    const first = strip.first()
    await first.click()
    await areaChip.waitFor({ state: 'hidden', ...UI })
    await expect.poll(() => first.getAttribute('class'), POLL).toContain('ring-2')
    await expect.poll(selectedCount, POLL).toBe(1)
    expect(await notInView.count()).toBe(0)

    // Double-clicking another one opens it in the viewer (its two clicks race the same area drop).
    await drawArea()
    const second = strip.nth(1)
    const secondName = (await second.getAttribute('title'))!.split(' · ')[0]
    await second.dblclick()
    await viewer.waitFor(UI)
    await viewer.getByText(secondName, { exact: true }).first().waitFor(UI)
    await areaChip.waitFor({ state: 'hidden', ...UI })
    expect(await notInView.count()).toBe(0)
    await win.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden', ...UI })

    // A single-photo marker outside the area opens in the viewer too.
    await drawArea()
    await flyTo(/^Sydney/)
    await restingBox(sydneyMarker)
    await sydneyMarker.click(UI)
    await viewer.waitFor(UI)
    await viewer.getByText('S73-33208.jpg', { exact: true }).first().waitFor(UI)
    await areaChip.waitFor({ state: 'hidden', ...UI })
    await win.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden', ...UI })
  }, 120_000)

  it('online place search: a slower earlier response never replaces the latest text; Enter on new text searches it', async () => {
    const { app: electronApp, win, rpc } = app()
    const setDelay = (q: string, ms: number) =>
      electronApp.evaluate((_e, [query, delay]) => void ((globalThis as unknown as MainGlobal).ckGeocoder.delays[query] = delay), [q, ms] as const)
    const answered = (q: string) => electronApp.evaluate((_e, query) => (globalThis as unknown as MainGlobal).ckGeocoder.answered.includes(query), q)
    /** Resolves once core has delivered its (possibly ignored) response for `q` to the renderer and React has rendered. */
    const settled = async (q: string) => {
      await expect.poll(() => answered(q), POLL).toBe(true)
      // Same RPC port, served from core's cache after the original request: its reply arrives after the original's.
      await rpc('geo.searchOnline', { text: q, limit: 8 })
      await nextFrames()
    }
    await rpc('settings.set', { key: 'geo.onlineSearch', value: true })
    await rpc('settings.set', { key: 'geo.onlineProvider', value: 'photon' })
    await rpc('settings.set', { key: 'privacy.offline', value: false })
    try {
      await win.keyboard.press('Escape')
      if (!(await win.locator('.maplibregl-canvas').first().isVisible())) await app().command('view-map')
      const input = win.locator('input[aria-label="Find a place on the map"]')
      await input.waitFor({ timeout: 30_000 })
      await input.fill('Fastville')
      await input.press('Enter')
      await win.getByText('Fastville Result').waitFor(UI)

      // Slow request, then the user searches other text that answers first (core cache): only that one shows.
      await setDelay('Slowtown', 2500)
      await input.fill('Slowtown')
      await input.press('Enter')
      await win.getByText('Searching Photon…').waitFor(UI)
      await input.fill('Fastville')
      await input.press('Enter')
      await win.getByText('Fastville Result').waitFor(UI)
      await settled('Slowtown')
      expect(await win.getByText('Slowtown Result').count()).toBe(0)
      expect(await win.getByText('Fastville Result').isVisible()).toBe(true)

      // New text typed while a request is out: the old response is dropped, Enter then searches the new text.
      await setDelay('Slowcity', 2000)
      await input.fill('Slowcity')
      await input.press('Enter')
      await win.getByText('Searching Photon…').waitFor(UI)
      await input.fill('Newtown')
      const row = win.getByRole('button', { name: 'Search online for “Newtown” (Photon)' })
      await row.waitFor(UI)
      await settled('Slowcity')
      expect(await win.getByText('Slowcity Result').count()).toBe(0)
      expect(await row.isVisible()).toBe(true)
      await input.press('Enter')
      await win.getByText('Newtown Result').waitFor(UI)
      expect(await win.getByText('Slowcity Result').count()).toBe(0)
      await input.fill('')
    } finally {
      await rpc('settings.set', { key: 'privacy.offline', value: true })
      await rpc('settings.set', { key: 'geo.onlineSearch', value: false })
    }
  }, 60_000)

  it('photos dropped onto a person: pick mode shows only the current photo’s faces and assigns one of them', async () => {
    const { win, rpc } = app()
    const facesOf = (id: number) => rpc('people.photoFaces', { photoId: id })
    // Two group portraits with several unassigned faces each: both need their face picked.
    const groups: { name: string; id: number }[] = []
    for (const [name, tile] of byName) {
      if (groups.length === 2) break
      if ((await facesOf(tile.id)).filter((f) => f.personId === null).length >= 2) groups.push({ name, id: tile.id })
    }
    expect(groups).toHaveLength(2)
    const boxesPref = await win.evaluate(() => (globalThis as unknown as Dom).localStorage.getItem('ck.faceBoxes'))
    const person = await rpc('people.create', { name: 'Pick Person' })

    await showAll(app())
    const item = win.locator('#ck-sidebar [data-label="Pick Person"]')
    await item.waitFor(UI)
    // The drop a grid drag ends with: a PHOTO_DRAG_TYPE payload on the sidebar person.
    const dataTransfer = await win.evaluateHandle(
      ([type, ids]) => {
        const dt = new (globalThis as unknown as Dom).DataTransfer()
        dt.setData(type, JSON.stringify(ids))
        return dt
      },
      [PHOTO_DRAG_TYPE, groups.map((g) => g.id)] as const
    )
    await item.dispatchEvent('dragover', { dataTransfer })
    await item.dispatchEvent('drop', { dataTransfer })

    const viewer = win.locator('[role=dialog][aria-label="Viewer"]')
    await viewer.waitFor(UI)
    await viewer.getByText('Click Pick Person’s face').waitFor(UI)
    const pickButtons = viewer.getByRole('button', { name: 'Assign this face to Pick Person' })
    const shown = async () => {
      for (const g of groups) if (await viewer.getByText(g.name, { exact: true }).count()) return g
      return null
    }
    /** Clickable boxes as "left,top" percentages, sorted (the overlay positions boxes by the face's normalized box). */
    const pickBoxes = () =>
      pickButtons.evaluateAll((els: { style: { left: string; top: string } }[]) =>
        els.map((e) => `${parseFloat(e.style.left).toFixed(2)},${parseFloat(e.style.top).toFixed(2)}`).sort()
      )
    const faceBoxes = async (id: number) =>
      (await facesOf(id))
        .filter((f) => f.personId !== person.id)
        .map((f) => `${(f.x * 100).toFixed(2)},${(f.y * 100).toFixed(2)}`)
        .sort()

    await expect.poll(shown, POLL).not.toBeNull()
    const firstShown = (await shown())!
    await expect.poll(pickBoxes, POLL).toEqual(await faceBoxes(firstShown.id))

    // Next photo: only its faces are offered (never the previous photo's boxes while its faces load).
    await win.keyboard.press('ArrowRight')
    const next = groups.find((g) => g !== firstShown)!
    await expect.poll(async () => (await shown())?.id, POLL).toBe(next.id)
    const expected = await faceBoxes(next.id)
    await expect.poll(pickBoxes, POLL).toEqual(expected)

    const target = pickButtons.first()
    const [left, top] = (await target.evaluate((e: { style: { left: string; top: string } }) => [parseFloat(e.style.left), parseFloat(e.style.top)])) as [
      number,
      number
    ]
    await target.click()
    await expect.poll(async () => (await facesOf(next.id)).filter((f) => f.personId === person.id).length, POLL).toBe(1)
    const assigned = (await facesOf(next.id)).find((f) => f.personId === person.id)!
    expect(Math.abs(assigned.x * 100 - left)).toBeLessThan(0.01)
    expect(Math.abs(assigned.y * 100 - top)).toBeLessThan(0.01)
    expect((await facesOf(firstShown.id)).some((f) => f.personId === person.id)).toBe(false)
    // The assigned face is no longer offered.
    await expect.poll(async () => (await pickBoxes()).length, POLL).toBe(expected.length - 1)

    // Escape ends pick mode (the viewer stays), then closes the viewer; the stored ⇧F preference never changed.
    await win.keyboard.press('Escape')
    await expect.poll(() => pickButtons.count(), POLL).toBe(0)
    expect(await viewer.isVisible()).toBe(true)
    if (boxesPref !== '1') expect(await viewer.getByRole('button', { name: 'Add face' }).count()).toBe(0)
    await win.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden', ...UI })
    expect(await win.evaluate(() => (globalThis as unknown as Dom).localStorage.getItem('ck.faceBoxes'))).toBe(boxesPref)
  }, 60_000)

  it('marquee: dragging over tiles selects them, Shift extends; a layout switch mid-drag leaves the selection alone', async () => {
    const { win, command, errors } = app()
    await showAll(app())
    const grid = win.locator('#ck-grid')
    const tiles = grid.locator('[data-photo-id]')
    await expect.poll(() => tiles.count(), POLL).toBeGreaterThan(8)
    await grid.click({ position: { x: 4, y: 4 } }) // empty space: clears the selection
    await expect.poll(selectedCount, POLL).toBe(0)
    const errorsBefore = errors.length
    const g = (await grid.boundingBox())!
    // From the top: earlier steps may leave the grid scrolled, and a band near the edge would auto-scroll it.
    await grid.evaluate((el: { scrollTop: number }) => void (el.scrollTop = 0))
    await expect.poll(async () => (await tiles.first().boundingBox())!.y - g.y, POLL).toBeLessThan(20)
    const first = (await tiles.first().boundingBox())!
    /** Ids of tiles intersecting the screen rectangle (what a band over that rectangle must select). */
    const under = async (x0: number, y0: number, x1: number, y1: number) =>
      (
        await tiles.evaluateAll(
          (els: { getAttribute(n: string): string | null; getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } }[]) =>
            els.map((e) => ({ id: Number(e.getAttribute('data-photo-id')), r: e.getBoundingClientRect() }))
        )
      )
        .filter(({ r }) => r.left < Math.max(x0, x1) && r.right > Math.min(x0, x1) && r.top < Math.max(y0, y1) && r.bottom > Math.min(y0, y1))
        .map(({ id }) => id)
        .sort((a, b) => a - b)
    /** A band from the grid's left padding (empty space) at `y0` to (`x1`, `y1`). */
    const sweep = async (y0: number, x1: number, y1: number, shift = false) => {
      const x0 = g.x + 3
      const onEmpty = await win.evaluate(([x, y]) => !(globalThis as unknown as Dom).document.elementFromPoint(x, y)?.closest('[data-photo-id]'), [
        x0,
        y0
      ] as const)
      expect(onEmpty).toBe(true)
      if (shift) await win.keyboard.down('Shift')
      await win.mouse.move(x0, y0)
      await win.mouse.down()
      await win.mouse.move(x1, y1, { steps: 8 })
      await win.mouse.up()
      if (shift) await win.keyboard.up('Shift')
      return under(x0, y0, x1, y1)
    }

    const band1 = await sweep(first.y + 4, first.x + first.width * 1.5, first.y + first.height * 1.5)
    expect(band1.length).toBeGreaterThanOrEqual(2)
    await expect.poll(selectedIds, POLL).toEqual(band1)
    // Shift adds a second band further down.
    const lowY = first.y + first.height * 2.5
    const band2 = await sweep(lowY, first.x + first.width * 0.5, lowY + first.height * 0.3, true)
    expect(band2.length).toBeGreaterThan(0)
    const union = [...new Set([...band1, ...band2])].sort((a, b) => a - b)
    await expect.poll(selectedIds, POLL).toEqual(union)
    expect(union.length).toBeGreaterThan(band1.length)

    // Mid-drag the layout switches to the list (View › List, ⌘2): the sweep ends there without touching the selection.
    await win.mouse.move(g.x + 3, first.y + 4)
    await win.mouse.down()
    await win.mouse.move(first.x + first.width * 0.5, first.y + first.height * 0.5, { steps: 6 })
    await expect.poll(selectedIds, POLL).toEqual(await under(g.x + 3, first.y + 4, first.x + first.width * 0.5, first.y + first.height * 0.5))
    const during = await selectedIds()
    await command('view-list')
    // The list reuses the #ck-grid id; its label tells the views apart.
    await win.locator('#ck-grid[aria-label="Photos list"]').waitFor(UI)
    await win.mouse.move(g.x + g.width * 0.6, g.y + g.height * 0.6, { steps: 8 })
    await win.mouse.up()
    await nextFrames()
    expect(await selectedCount()).toBe(during.length)
    await command('view-grid')
    await tiles.first().waitFor(UI)
    await expect.poll(selectedIds, POLL).toEqual(during)
    expect(errors.slice(errorsBefore)).toEqual([])
  }, 60_000)
})

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { IngestOptionsSchema } from '@shared/contract/ingest'
import { core } from '../src/core/ctx'
import { closeCore } from './close-core'
import { openCatalog, openThumbs } from '../src/core/db'
import { planIngest, type SourceFile } from '../src/core/ingest/plan'
import { listSource, openSession, preview, run, setBackup, setDest } from '../src/core/ingest'
import { setting } from '../src/core/settings'
import { guardSettingWrite } from '../src/core/privacy'

/** Import from a card/folder: planning (dated folders, names, RAW+JPEG pairs, duplicates) and copying on a temp card. */

const D = (iso: string) => Date.parse(`${iso}Z`)
const file = (rel: string, taken: string | null, size = 100): SourceFile => ({
  path: `/card/${rel}`,
  rel,
  name: rel.split('/').pop()!,
  size,
  mtimeMs: D('2025-01-01T00:00:00'),
  mt: rel.toLowerCase().endsWith('.cr3') ? 'raw' : 'image',
  taken: taken ? D(taken) : null,
  make: 'Canon',
  model: 'EOS R6'
})
const noLibrary = { inLibrary: () => false, destNames: () => new Map<string, number>() }
const opts = (o: Partial<{ folders: string; rename: string | null; skipDuplicates: boolean }> = {}) => ({
  folders: '{date:YYYY}/{date:YYYY-MM-DD}',
  rename: null,
  skipDuplicates: true,
  ...o
})

describe('import planning', () => {
  it('files photos into dated folders in capture order and keeps names', () => {
    const plan = planIngest(
      [file('DCIM/100CANON/IMG_0002.JPG', '2025-05-03T10:00:00'), file('DCIM/100CANON/IMG_0001.JPG', '2025-05-02T09:00:00')],
      opts(),
      noLibrary
    )
    expect(plan.map((p) => `${p.folder}/${p.name}`)).toEqual(['2025/2025-05-02/IMG_0001.JPG', '2025/2025-05-03/IMG_0002.JPG'])
  })

  it('numbers shots so a RAW and its JPEG keep one number', () => {
    const plan = planIngest(
      [file('DCIM/IMG_0001.CR3', '2025-05-02T09:00:00'), file('DCIM/IMG_0001.JPG', '2025-05-02T09:00:00'), file('DCIM/IMG_0002.JPG', '2025-05-02T09:00:05')],
      opts({ folders: '', rename: '{date:YYYYMMDD}-{seq:3}' }),
      noLibrary
    )
    expect(plan.map((p) => p.name).sort()).toEqual(['20250502-001.CR3', '20250502-001.JPG', '20250502-002.JPG'])
    expect(plan.every((p) => p.folder === '')).toBe(true)
  })

  it('leaves out what the library or the destination already has, and never reuses a taken name', () => {
    const files = [file('DCIM/A.JPG', '2025-05-02T09:00:00', 10), file('DCIM/B.JPG', '2025-05-02T09:00:01', 20), file('DCIM/C.JPG', '2025-05-02T09:00:02', 30)]
    const dest = new Map([
      ['b.jpg', 20],
      ['c.jpg', 999]
    ])
    const plan = planIngest(files, opts({ folders: '' }), { inLibrary: (n) => n === 'A.JPG', destNames: () => dest })
    expect(plan.map((p) => [p.file.name, p.status, p.name])).toEqual([
      ['A.JPG', 'inLibrary', 'A.JPG'],
      ['B.JPG', 'atDest', 'B.JPG'],
      ['C.JPG', 'copy', 'C-2.JPG']
    ])
    expect(
      planIngest(files, opts({ folders: '', skipDuplicates: false }), { inLibrary: () => true, destNames: () => new Map() }).every((p) => p.status === 'copy')
    ).toBe(true)
  })

  it('rejects a bad template', () => {
    expect(() => planIngest([file('DCIM/A.JPG', null)], opts({ folders: '{nope}' }), noLibrary)).toThrow()
  })
})

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

let tmp = ''
let card = ''
const peers: RpcPeer[] = []

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-ingest-'))
  card = join(tmp, 'CARD')
  core.env = { userData: tmp, resources: tmp, catalogDir: join(tmp, 'catalog'), cacheDir: join(tmp, 'cache'), modelsDir: tmp, logsDir: tmp, dev: false }
  core.sql = openCatalog(core.env.catalogDir, join(tmp, 'backups'), core.env.cacheDir)
  core.thumbs = openThumbs(core.env.cacheDir)
  // Media reads capture dates; main resolves dialog tokens to paths.
  const [c1, m1] = pair()
  peers.push(
    new RpcPeer(m1, {
      metadata: (p: { items: { path: string }[] }) =>
        p.items.map((i) => (i.path.includes('IMG_0003') ? { error: 'unreadable' } : { takenLocal: D('2025-05-02T09:00:00'), make: 'Canon', model: 'EOS R6' })),
      orientJpegs: (p: { items: { jpeg: Uint8Array }[] }) => p.items.map((i) => i.jpeg),
      liveIds: (p: { paths: string[] }) => p.paths.map(() => null)
    })
  )
  core.media.set(new RpcPeer(c1, {}))
  const [c2, m2] = pair()
  peers.push(new RpcPeer(m2, { 'main.resolvePathToken': ({ token }: { token: string }) => (token.startsWith('path:') ? token.slice(5) : null) }))
  core.main.set(new RpcPeer(c2, {}))
  mkdirSync(join(card, 'DCIM', '100CANON'), { recursive: true })
  mkdirSync(join(card, 'MISC'), { recursive: true })
  for (const n of ['IMG_0001.JPG', 'IMG_0001.CR3', 'IMG_0003.MOV']) writeFileSync(join(card, 'DCIM', '100CANON', n), `data-${n}`)
  writeFileSync(join(card, 'DCIM', '100CANON', '._IMG_0001.JPG'), 'apple double')
  writeFileSync(join(card, 'MISC', 'notes.txt'), 'not media')
})

afterAll(() => closeCore(tmp))

const tok = (p: string) => `path:${p}`.padEnd(12, '/')

describe('importing from a card', () => {
  it('lists the media under DCIM, skipping AppleDouble and non-media files', () => {
    expect(
      listSource(card)
        .map((f) => f.rel)
        .sort()
    ).toEqual(['DCIM/100CANON/IMG_0001.CR3', 'DCIM/100CANON/IMG_0001.JPG', 'DCIM/100CANON/IMG_0003.MOV'])
  })

  it('copies into dated folders with a backup, then skips everything on a second run', async () => {
    const dest = join(tmp, 'Photos')
    const backup = join(tmp, 'Backup')
    mkdirSync(dest)
    mkdirSync(backup)
    const s = await openSession(tok(card))
    expect(s.dest).toBeNull()
    await expect(setDest(s.sessionId, tok(join(card, 'DCIM')))).rejects.toMatchObject({ code: 'VALIDATION' })
    await setDest(s.sessionId, tok(dest))
    await setBackup(s.sessionId, tok(backup))
    const o = IngestOptionsSchema.parse({})
    const p = await preview(s.sessionId, o)
    expect(p).toMatchObject({ files: 3, toCopy: 3, inLibrary: 0, atDest: 0, raw: 1, templateError: null })
    const r = await run(s.sessionId, o)
    expect(r).toMatchObject({ copied: 3, failed: 0, backedUp: 3 })
    expect(readdirSync(join(dest, '2025', '2025-05-02')).sort()).toEqual(['IMG_0001.CR3', 'IMG_0001.JPG'])
    // The unreadable video falls back to its modification time.
    const movDir = readdirSync(join(dest))
      .flatMap((y) => readdirSync(join(dest, y)).map((d) => join(dest, y, d)))
      .find((d) => existsSync(join(d, 'IMG_0003.MOV')))
    expect(movDir).toBeDefined()
    expect(readFileSync(join(backup, '2025', '2025-05-02', 'IMG_0001.JPG'), 'utf8')).toBe('data-IMG_0001.JPG')
    expect(readdirSync(join(dest, '2025', '2025-05-02')).some((n) => n.endsWith('.ck-part'))).toBe(false)
    expect(statSync(join(card, 'DCIM', '100CANON', 'IMG_0001.JPG')).size).toBe('data-IMG_0001.JPG'.length)
    expect(setting('ingest.lastDest')).toBe(dest)

    const again = await openSession(tok(card))
    expect(again.dest).toBe(dest)
    const p2 = await preview(again.sessionId, o)
    expect(p2.toCopy).toBe(0)
    expect(p2.atDest + p2.inLibrary).toBe(3)
  })

  it('does not let the renderer pick the next destination through settings', () => {
    expect(() => guardSettingWrite('ingest.lastDest')).toThrow(expect.objectContaining({ code: 'PERMISSION' }))
  })
})

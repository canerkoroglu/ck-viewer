import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { diffManifest, isSidecarOf, manifest } from './e2e/harness'

/** The e2e "originals are never modified" guard must itself catch content, mtime, removal and stray files. */

const dir = mkdtempSync(join(tmpdir(), 'ck-guard-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('originals guard (e2e harness)', () => {
  it('detects changed bytes, touched mtimes, removed and added files', () => {
    mkdirSync(join(dir, 'a'))
    for (const n of ['a/one.jpg', 'a/two.jpg', 'a/three.jpg', '.hidden.jpg']) writeFileSync(join(dir, n), n)
    const before = manifest(dir)
    expect([...before.keys()].sort()).toEqual(['.hidden.jpg', 'a/one.jpg', 'a/three.jpg', 'a/two.jpg'])
    expect(diffManifest(before, manifest(dir))).toEqual({ changed: [], removed: [], added: [] })

    writeFileSync(join(dir, 'a/one.jpg'), 'rewritten')
    utimesSync(join(dir, 'a/two.jpg'), new Date(2001, 1, 1), new Date(2001, 1, 1))
    rmSync(join(dir, 'a/three.jpg'))
    writeFileSync(join(dir, 'a/one.xmp'), '<x/>')
    expect(diffManifest(before, manifest(dir))).toEqual({ changed: ['a/one.jpg', 'a/two.jpg'], removed: ['a/three.jpg'], added: ['a/one.xmp'] })
  })

  it('accepts only .xmp sidecars named after a photo in the same folder', () => {
    const photos = ['trip/IMG_1.JPG', 'trip/IMG_1.RAF', 'home/pic.png']
    expect(isSidecarOf('trip/IMG_1.xmp', photos)).toBe(true)
    expect(isSidecarOf('trip/IMG_1.JPG.xmp', photos)).toBe(true)
    expect(isSidecarOf('home/pic.xmp', photos)).toBe(true)
    expect(isSidecarOf('home/IMG_1.xmp', photos)).toBe(false)
    expect(isSidecarOf('trip/other.xmp', photos)).toBe(false)
    expect(isSidecarOf('trip/IMG_1.JPG.bak', photos)).toBe(false)
    expect(isSidecarOf('trip/.ck-cache.db', photos)).toBe(false)
  })
})

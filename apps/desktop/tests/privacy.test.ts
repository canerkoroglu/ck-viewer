import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { closeCore } from './close-core'
import { openCatalog, openThumbs } from '../src/core/db'
import { closeQuery, idsOf, openQuery } from '../src/core/query'
import { guardSettingWrite, lockState, privacyMainHandlers, relock } from '../src/core/privacy'

/** Hidden photos lock: Core keeps hidden photos out of every query until main reports an authentication. */

let tmp = ''
const signal = new AbortController().signal
const ids: number[] = []

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-privacy-'))
  core.env = { userData: tmp, resources: tmp, catalogDir: join(tmp, 'catalog'), cacheDir: join(tmp, 'cache'), modelsDir: tmp, logsDir: tmp, dev: false }
  core.sql = openCatalog(core.env.catalogDir, join(tmp, 'backups'), core.env.cacheDir)
  core.thumbs = openThumbs(core.env.cacheDir)
  for (const [i, hidden] of [0, 1, 1].entries()) {
    ids.push(
      Number(
        core.sql
          .q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, hidden, taken_local) VALUES (?, 'image', 'jpg', 0, 0, ?, ?)`)
          .run(`p${i}`, hidden, i).lastInsertRowid
      )
    )
  }
})

afterAll(() => closeCore(tmp))

async function matching(spec: Parameters<typeof openQuery>[0]): Promise<number[]> {
  const r = await openQuery(spec, signal)
  try {
    return idsOf(r.queryId)
  } finally {
    closeQuery(r.queryId)
  }
}
const HIDDEN = { source: { kind: 'builtin' as const, key: 'hidden' as const } }
const ALL_WITH_HIDDEN = { source: { kind: 'builtin' as const, key: 'all' as const }, includeHidden: true }
const HIDDEN_RULE = { source: { kind: 'builtin' as const, key: 'all' as const }, rules: { field: 'hidden' as const, cmp: '=' as const, value: true } }

describe('hidden photos lock', () => {
  it('is open by default', async () => {
    expect(lockState()).toEqual({ enabled: false, open: true })
    expect((await matching(HIDDEN)).sort()).toEqual([ids[1], ids[2]])
  })

  it('refuses the renderer switching the lock through settings', () => {
    expect(() => guardSettingWrite('privacy.lockHidden')).toThrow(expect.objectContaining({ code: 'PERMISSION' }))
    expect(() => guardSettingWrite('privacy.offline')).not.toThrow()
  })

  it('keeps hidden photos out of every query while locked, and shows them after an unlock until relocked', async () => {
    expect(await privacyMainHandlers['privacy.setLock']({ on: true })).toEqual({ enabled: true, open: false })
    await expect(matching(HIDDEN)).rejects.toMatchObject({ code: 'PERMISSION' })
    expect(await matching(ALL_WITH_HIDDEN)).toEqual([ids[0]])
    expect(await matching(HIDDEN_RULE)).toEqual([])

    expect(privacyMainHandlers['privacy.unlock']()).toEqual({ enabled: true, open: true })
    expect((await matching(HIDDEN)).sort()).toEqual([ids[1], ids[2]])
    expect((await matching(ALL_WITH_HIDDEN)).length).toBe(3)

    expect(relock()).toEqual({ enabled: true, open: false })
    await expect(matching(HIDDEN)).rejects.toMatchObject({ code: 'PERMISSION' })

    expect(await privacyMainHandlers['privacy.setLock']({ on: false })).toEqual({ enabled: false, open: true })
    expect((await matching(HIDDEN)).length).toBe(2)
  })
})

import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { neededModels } from '../src/core/features/ai'
import { sourceUrls } from '../src/core/model-source'
import { MODELS, checkFolder, installFromPath, installModel, isInstalled, modelPath, modelStatus, removeModel } from '../src/core/models'
import { setSetting } from '../src/core/settings'
import { DEFAULT_ALLOWED_HOSTS, checkGatewayUrl } from '../src/main/gateway'
import { checkMessage, missingModels, sheetState } from '../src/renderer/src/features/models/missing'

/** Model catalog: pinned sources, bundled models a build came without, and what the app offers to download. */

const YUNET = 'yunet-2026may'
const yunet = MODELS.find((m) => m.id === YUNET)!.files[0]
let tmp: string

/** A file with the size of a model file (`isInstalled` checks the size; the hash is checked while installing). */
function fake(path: string, bytes: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  truncateSync(path, bytes)
}

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-model-catalog-'))
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db, loadMigrations())
  core.sql = new Sql(db)
  core.env = {
    userData: tmp,
    resources: join(tmp, 'resources'),
    catalogDir: tmp,
    cacheDir: tmp,
    modelsDir: join(tmp, 'models'),
    logsDir: tmp,
    dev: false
  }
  vi.spyOn(core.main, 'on').mockReturnValue(() => undefined)
  for (const key of ['faces.enabled', 'semantic.enabled', 'ai.localCaptions', 'ai.ocr'] as const) await setSetting(key, false)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(tmp, { recursive: true, force: true })
})

describe('model sources', () => {
  it('pin a fixed revision on a host the gateway allows', () => {
    const hosts = new Set(DEFAULT_ALLOWED_HOSTS)
    for (const f of MODELS.flatMap((m) => m.files)) {
      expect(f.url).toMatch(/\/(resolve|raw)\/[0-9a-f]{40}\//)
      expect(checkGatewayUrl(f.url, false, hosts).pathname.endsWith(f.name)).toBe(true)
    }
  })

  it('match the script that fetches the bundled models for a build', () => {
    const script = readFileSync(join(__dirname, '../scripts/fetch-models.mjs'), 'utf8')
    for (const f of MODELS.filter((m) => m.distribution === 'bundled').flatMap((m) => m.files)) {
      expect(script).toContain(f.sha256)
      expect(script).toContain(f.name)
      expect(script).toContain(f.url.split('/raw/')[1].slice(0, 40))
    }
  })
})

describe('a bundled model the build came without', () => {
  it('is downloaded into the user data folder and used from there', async () => {
    // The "installed" answer is kept for a few seconds; start after any earlier one.
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] })
    expect(isInstalled(YUNET)).toBe(false)
    expect(modelPath(YUNET)).toBeNull()
    const call = vi.spyOn(core.main, 'call').mockImplementation(async (_name: string, args: unknown) => {
      fake((args as { dest: string }).dest, yunet.bytes)
    })
    await installModel(YUNET)
    const dest = join(tmp, 'models', YUNET, yunet.name)
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0][1]).toMatchObject({ url: yunet.url, dest, sha256: yunet.sha256 })
    expect(isInstalled(YUNET)).toBe(true)
    expect(modelPath(YUNET)).toBe(dest)
    // Installed: nothing more to download, and it cannot be removed like a catalog model.
    await installModel(YUNET)
    expect(call).toHaveBeenCalledOnce()
    expect(() => removeModel(YUNET)).toThrow(/cannot be removed/)
    // The registry survives a file deleted by hand while the "installed" answer is still kept.
    rmSync(dest)
    expect(isInstalled(YUNET)).toBe(true)
    vi.setSystemTime(Date.now() + 6000)
    expect(isInstalled(YUNET)).toBe(false)
  })

  it('is taken from the app when it is there, and a file of the wrong size counts as missing', async () => {
    vi.useFakeTimers({ now: Date.now() + 120_000, toFake: ['Date'] })
    const shipped = join(tmp, 'resources', 'models', yunet.name)
    fake(shipped, yunet.bytes - 1)
    expect(isInstalled(YUNET)).toBe(false)
    fake(shipped, yunet.bytes)
    expect(modelPath(YUNET)).toBe(shipped)
    expect(isInstalled(YUNET)).toBe(true)
    await expect(installFromPath(YUNET, shipped)).rejects.toThrow(/bundled/)
  })

  it('can be installed from a file, which must be the right one', async () => {
    vi.useFakeTimers({ now: Date.now() + 180_000, toFake: ['Date'] })
    const wrong = join(tmp, yunet.name)
    fake(wrong, yunet.bytes)
    await expect(installFromPath(YUNET, wrong)).rejects.toThrow(/SHA-256 does not match/)
    expect(isInstalled(YUNET)).toBe(false)
  })

  it('stays missing when the download fails, and can be tried again', async () => {
    vi.useFakeTimers({ now: Date.now() + 240_000, toFake: ['Date'] })
    const call = vi.spyOn(core.main, 'call').mockRejectedValueOnce(new Error('HTTP 503'))
    await expect(installModel(YUNET)).rejects.toThrow('HTTP 503')
    expect(modelStatus().find((m) => m.id === YUNET)).toMatchObject({ installed: false, installing: false, progress: null })
    call.mockImplementation(async (_name: string, args: unknown) => fake((args as { dest: string }).dest, yunet.bytes))
    await installModel(YUNET)
    expect(isInstalled(YUNET)).toBe(true)
  })
})

describe('another address for the files', () => {
  const siglip = MODELS.find((m) => m.id === 'siglip2-base-224')!.files
  const urls = (address: string) => sourceUrls([yunet], address).get(yunet.name)

  it('is a file, or a folder laid out like the repository or flat', () => {
    expect(urls(` https://mirror.example/m/${yunet.name}?download=true `)).toEqual([`https://mirror.example/m/${yunet.name}?download=true`])
    expect(urls('https://mirror.example/renamed.onnx')).toEqual(['https://mirror.example/renamed.onnx'])
    expect(sourceUrls(siglip, 'https://mirror.example/siglip/').get('vision_model_quantized.onnx')).toEqual([
      'https://mirror.example/siglip/onnx/vision_model_quantized.onnx',
      'https://mirror.example/siglip/vision_model_quantized.onnx'
    ])
    expect(sourceUrls(siglip, 'https://mirror.example/siglip').get('tokenizer.json')).toEqual(['https://mirror.example/siglip/tokenizer.json'])
  })

  it('turns page links into download links', () => {
    expect(urls('https://github.com/a/b/blob/main/x.onnx')).toEqual(['https://github.com/a/b/raw/main/x.onnx'])
    expect(sourceUrls(siglip, 'https://hf.example/a/b/tree/main').get('tokenizer.json')).toEqual(['https://hf.example/a/b/resolve/main/tokenizer.json'])
  })

  it('must be https, without a password, and a folder for a model with several files', () => {
    for (const a of [
      '',
      'mirror.example/x.onnx',
      'http://mirror.example/x.onnx',
      'file:///x.onnx',
      'https://u:p@mirror.example/x.onnx',
      'https://m.example/%E0%A4%A'
    ])
      expect(() => urls(a), a).toThrow(/https:/)
    expect(() => sourceUrls(siglip, 'https://mirror.example/onnx/vision_model_quantized.onnx')).toThrow(/several files/)
  })

  it('is used instead of the usual source, falls back to the flat layout, and its failure is kept to show', async () => {
    vi.useFakeTimers({ now: Date.now() + 300_000, toFake: ['Date'] })
    const call = vi.spyOn(core.main, 'call').mockRejectedValue(new Error('HTTP 404'))
    await expect(installModel(YUNET, 'https://mirror.example/m')).rejects.toThrow('HTTP 404')
    expect(call.mock.calls.map((c) => (c[1] as { url: string }).url)).toEqual(sourceUrls([yunet], 'https://mirror.example/m').get(yunet.name))
    expect(call.mock.calls[0][1]).toMatchObject({ userUrl: true, sha256: yunet.sha256, bytes: yunet.bytes })
    const status = () => modelStatus().find((m) => m.id === YUNET)!
    expect(status()).toMatchObject({ error: 'HTTP 404', folder: join(tmp, 'models', YUNET), sources: [{ name: yunet.name, present: false }] })
    // The usual source keeps to the gateway's host list.
    call.mockReset().mockImplementation(async (_name: string, args: unknown) => fake((args as { dest: string }).dest, yunet.bytes))
    await installModel(YUNET)
    expect(call.mock.calls[0][1]).toMatchObject({ url: yunet.url, userUrl: false })
    expect(status()).toMatchObject({ error: null, installed: true, sources: [{ present: true }] })
  })
})

describe('files put into the model folder by hand', () => {
  const spec = MODELS.find((m) => m.id === YUNET)!
  const original = { ...yunet }
  const content = Buffer.from('the right model')
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.now() + 360_000 + Math.floor(performance.now() * 100), toFake: ['Date'] })
    Object.assign(spec.files[0], { bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') })
  })
  afterEach(() => {
    Object.assign(spec.files[0], original)
  })
  const put = (name: string, data: string | Buffer) => {
    const p = join(tmp, 'models', YUNET, name)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, data)
    return p
  }

  it('are used once they match, also from a subfolder', async () => {
    expect(await checkFolder(YUNET)).toEqual({ installed: false, wrong: [], missing: [yunet.name] })
    put(`onnx/${yunet.name}`, content)
    expect(await checkFolder(YUNET)).toEqual({ installed: true, wrong: [], missing: [] })
    expect(modelPath(YUNET)).toBe(join(tmp, 'models', YUNET, yunet.name))
  })

  it('are reported when wrong, and one of the right size is set aside so it is never used', async () => {
    const p = put(yunet.name, 'half')
    expect(await checkFolder(YUNET)).toEqual({ installed: false, wrong: [yunet.name], missing: [] })
    expect(existsSync(p)).toBe(true)
    writeFileSync(p, 'THE RIGHT MODEL')
    const r = await checkFolder(YUNET)
    expect(r).toEqual({ installed: false, wrong: [yunet.name], missing: [] })
    expect([existsSync(p), existsSync(`${p}.invalid`)]).toEqual([false, true])
    expect(isInstalled(YUNET)).toBe(false)
    expect(checkMessage('YuNet', r)).toContain(yunet.name)
  })
})

describe('models to offer', () => {
  it('are the bundled ones and those of the features that are switched on', async () => {
    const bundled = MODELS.filter((m) => m.distribution === 'bundled').map((m) => m.id)
    expect(neededModels()).toEqual(bundled)
    await setSetting('faces.enabled', true)
    expect(neededModels()).toContain('auraface-v1')
    await setSetting('faces.highAccuracy', false)
    expect(neededModels()).toEqual(bundled)
    await setSetting('semantic.enabled', true)
    await setSetting('ai.ocr', true)
    expect(neededModels()).toEqual(MODELS.map((m) => m.id).filter((id) => id !== 'auraface-v1'))
    await setSetting('faces.highAccuracy', true)
  })

  const model = (id: string, o: Partial<ModelStatusDTO> = {}) =>
    ({ id, needed: true, installed: false, installing: false, bytes: 100, progress: null, ...o }) as ModelStatusDTO

  it('leave out models that are installed, not needed or already downloading', () => {
    const all = [model('a'), model('b', { installed: true }), model('c', { needed: false }), model('d', { installing: true })]
    expect(missingModels(all).map((m) => m.id)).toEqual(['a'])
  })

  it('follow the download from the question to the end', () => {
    expect(sheetState([], false)).toMatchObject({ done: false, busy: false, failed: false })
    expect(sheetState([model('a'), model('b')], false)).toMatchObject({ busy: false, done: false, failed: false, bytes: 200 })
    expect(sheetState([model('a', { installing: true }), model('b', { installing: true })], true)).toMatchObject({ busy: true, failed: false, bytes: 0 })
    // One failed while the other goes on: only the failed one is offered again.
    const half = sheetState([model('a'), model('b', { installing: true })], true)
    expect(half).toMatchObject({ busy: true, failed: true, bytes: 100 })
    expect(half.open.map((m) => m.id)).toEqual(['a'])
    expect(sheetState([model('a', { installed: true }), model('b', { installed: true })], true)).toMatchObject({ done: true, open: [] })
  })
})

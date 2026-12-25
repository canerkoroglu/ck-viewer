import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const gatewayFetch = vi.hoisted(() =>
  vi.fn<(url: string, init: { headers: Record<string, string>; signal: AbortSignal; userUrl?: boolean }) => Promise<Response>>()
)
vi.mock('../src/main/net', () => ({ gatewayFetch }))
const { download } = await import('../src/main/download')

/** Model downloads: verified, resumable, bounded, and not stuck on a silent server. */

const data = Buffer.from('model weights')
const sha256 = createHash('sha256').update(data).digest('hex')
let dir: string
let dest: string
const req = () => ({ url: 'https://mirror.example/x.onnx', dest, purpose: 'model:x', sha256, bytes: data.length, userUrl: true })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-download-'))
  dest = join(dir, 'x.onnx')
  gatewayFetch.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('stores a verified file and says that the user entered the address', async () => {
  gatewayFetch.mockResolvedValue(new Response(data))
  await download(req(), () => undefined)
  expect(readFileSync(dest)).toEqual(data)
  expect(gatewayFetch.mock.calls[0][1].userUrl).toBe(true)
})

it('refuses a wrong file and one that is longer than expected, and keeps nothing of them', async () => {
  for (const body of ['<html>not it', 'x'.repeat(5000)]) {
    gatewayFetch.mockResolvedValue(new Response(body))
    await expect(download(req(), () => undefined)).rejects.toThrow(/not the expected one/)
    expect([existsSync(dest), existsSync(`${dest}.partial`)]).toEqual([false, false])
  }
})

it('resumes a partial file, and starts over when the server cannot continue it', async () => {
  writeFileSync(`${dest}.partial`, data.subarray(0, 5))
  gatewayFetch.mockResolvedValueOnce(new Response(data.subarray(5), { status: 206 }))
  await download(req(), () => undefined)
  expect(gatewayFetch.mock.calls[0][1].headers.Range).toBe('bytes=5-')
  expect(readFileSync(dest)).toEqual(data)
  rmSync(dest)
  writeFileSync(`${dest}.partial`, data)
  gatewayFetch.mockResolvedValueOnce(new Response(null, { status: 416 })).mockResolvedValueOnce(new Response(data))
  await download(req(), () => undefined)
  expect(readFileSync(dest)).toEqual(data)
})

it('says which server cannot be reached', async () => {
  gatewayFetch.mockRejectedValue(new Error('net::ERR_NAME_NOT_RESOLVED'))
  await expect(download(req(), () => undefined)).rejects.toThrow('mirror.example cannot be reached (ERR_NAME_NOT_RESOLVED)')
})

it('gives up on a server that does not answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  gatewayFetch.mockImplementation((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))
  const result = download(req(), () => undefined).catch((e: unknown) => String(e))
  await vi.waitFor(() => expect(gatewayFetch).toHaveBeenCalled())
  await vi.advanceTimersByTimeAsync(31_000)
  expect(await result).toContain('mirror.example did not answer')
})

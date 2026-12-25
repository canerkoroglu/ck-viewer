import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { gatewayFetch } from './net'
import { t } from '@shared/i18n'

export interface DownloadRequest {
  url: string
  dest: string
  purpose: string
  sha256?: string
  /** Expected size: a longer answer is cut off instead of filling the disk. */
  bytes?: number
  /** The user entered this address (see gatewayFetch). */
  userUrl?: boolean
}

/** A server that sends nothing for this long counts as unreachable. */
const STALL_MS = 30_000

/**
 * Resumable, verified download through the NetGateway (AI_ARCHITECTURE §7.2):
 * `<dest>.partial` + HTTP Range resume, SHA-256 verification, atomic rename.
 */
export async function download(req: DownloadRequest, progress: (done: number, total: number) => void): Promise<{ bytes: number; sha256: string }> {
  const { url, dest, purpose, sha256, bytes, userUrl } = req
  await mkdir(dirname(dest), { recursive: true })
  const partial = `${dest}.partial`
  const have = (await stat(partial).catch(() => null))?.size ?? 0 // no partial file: start from scratch
  const stall = new AbortController()
  const timer = setTimeout(() => stall.abort(), STALL_MS)
  const answered = <T>(p: Promise<T>): Promise<T> =>
    p.catch((err: unknown) => {
      const host = new URL(url).hostname
      if (stall.signal.aborted) throw new Error(t('dialogs.download.noAnswer', { host }))
      const code = /net::(ERR_\w+)/.exec(String(err))?.[1]
      throw code ? new Error(t('dialogs.download.unreachable', { host, code })) : err
    })
  try {
    const res = await answered(gatewayFetch(url, { purpose, userUrl, signal: stall.signal, headers: have ? { Range: `bytes=${have}-` } : {} }))
    // The partial file is complete already, or longer than the file: start over.
    if (res.status === 416 && have) {
      await rm(partial, { force: true })
      return await download(req, progress)
    }
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
    const resumed = res.status === 206 && have > 0
    const total = Number(res.headers.get('content-length') ?? 0) + (resumed ? have : 0)
    const out = createWriteStream(partial, { flags: resumed ? 'a' : 'w' })
    let done = resumed ? have : 0
    let last = 0
    const reader = res.body!.getReader()
    let tooLong = false
    try {
      while (!tooLong) {
        const { value, done: end } = await answered(reader.read())
        if (end) break
        timer.refresh()
        if (!out.write(value)) await once(out, 'drain')
        done += value.byteLength
        tooLong = bytes !== undefined && done > bytes
        if (Date.now() - last > 250) {
          last = Date.now()
          progress(done, total)
        }
      }
    } finally {
      // What has arrived stays for the next attempt.
      out.end()
      await finished(out)
    }
    if (tooLong) {
      stall.abort()
      await rm(partial, { force: true })
      throw new Error(t('dialogs.download.wrongFile', { url }))
    }
    clearTimeout(timer)
    progress(done, total)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(partial)) hash.update(chunk as Buffer)
    const digest = hash.digest('hex')
    if (sha256 && digest !== sha256.toLowerCase()) {
      await rm(partial, { force: true })
      throw new Error(t('dialogs.download.wrongFile', { url }))
    }
    await rename(partial, dest)
    return { bytes: done, sha256: digest }
  } finally {
    clearTimeout(timer)
  }
}

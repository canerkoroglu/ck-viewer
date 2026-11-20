import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { gatewayFetch } from './net'
import { t } from '@shared/i18n'

/**
 * Resumable, verified download through the NetGateway (AI_ARCHITECTURE §7.2):
 * `<dest>.partial` + HTTP Range resume, SHA-256 verification, atomic rename.
 */
export async function download(
  url: string,
  dest: string,
  purpose: string,
  sha256: string | undefined,
  progress: (done: number, total: number) => void
): Promise<{ bytes: number; sha256: string }> {
  await mkdir(dirname(dest), { recursive: true })
  const partial = `${dest}.partial`
  const have = (await stat(partial).catch(() => null))?.size ?? 0 // no partial file: start from scratch
  const res = await gatewayFetch(url, { purpose, headers: have ? { Range: `bytes=${have}-` } : {} })
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
  const resumed = res.status === 206 && have > 0
  const total = Number(res.headers.get('content-length') ?? 0) + (resumed ? have : 0)
  const out = createWriteStream(partial, { flags: resumed ? 'a' : 'w' })
  let done = resumed ? have : 0
  let last = 0
  const reader = res.body!.getReader()
  for (;;) {
    const { value, done: end } = await reader.read()
    if (end) break
    if (!out.write(value)) await once(out, 'drain')
    done += value.byteLength
    if (Date.now() - last > 250) {
      last = Date.now()
      progress(done, total)
    }
  }
  out.end()
  await finished(out)
  progress(done, total)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(partial)) hash.update(chunk as Buffer)
  const digest = hash.digest('hex')
  if (sha256 && digest !== sha256.toLowerCase()) {
    await rm(partial, { force: true })
    throw new Error(t('dialogs.download.checksumMismatch', { url }))
  }
  await rename(partial, dest)
  return { bytes: done, sha256: digest }
}

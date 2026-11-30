import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * True when ck-imageio can decode `rawPath` from sensor data (CIRAWFilter) on this machine.
 * GitHub's virtualized macOS runners have no real GPU, so the RAW engine fails there and the helper falls back to the
 * embedded preview; tests that assert a sensor decode skip instead of failing. Real Macs run them.
 */
export function sensorRawDecodeWorks(bin: string, rawPath: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'ck-raw-probe-'))
  try {
    const req = { id: 1, op: 'render', args: { path: rawPath, out: join(dir, 'p.jpg'), maxPixel: 64, format: 'jpeg' } }
    const r = spawnSync(bin, { input: `${JSON.stringify(req)}\n`, encoding: 'utf8', timeout: 30_000 })
    const line = r.stdout?.split('\n').find((l) => l.includes('"id":1'))
    const res = line ? (JSON.parse(line) as { ok?: boolean; result?: { engine?: string } }) : null
    const ok = res?.ok === true && res.result?.engine === 'raw'
    if (!ok) console.warn(`[raw-probe] sensor RAW decode unavailable here; skipping sensor-decode tests (${line ?? r.stderr ?? r.error})`)
    return ok
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

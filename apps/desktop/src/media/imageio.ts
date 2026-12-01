import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'

/**
 * Client for the `ck-imageio` Swift helper (native/imageio): ImageIO / CoreImage (CIRAWFilter) / AVFoundation
 * decoding on macOS. One long-running child speaking NDJSON; the helper runs requests concurrently on bounded queues.
 * Supervision: crash ⇒ pending requests fail with `HelperCrash` and the next call respawns (backoff after repeated
 * crashes); a request that exceeds its timeout fails, and when every image slot is stuck the child is killed.
 */

export interface HelperInfo {
  uti: string
  width: number
  height: number
  pixelWidth: number
  pixelHeight: number
  orientation: number
  hasAlpha: boolean
  depth: number
  frameCount: number
  animated: boolean
  gainMap: boolean
  hdr: boolean
  raw: boolean
  rawSupported?: boolean
  rawWidth?: number
  rawHeight?: number
}

export interface HelperRender extends HelperInfo {
  path: string
  bytes: number
  outWidth: number
  outHeight: number
  /** 'raw' = sensor decode (CIRAWFilter), 'imageio' = ImageIO pixels, 'embedded' = camera preview. */
  engine: 'raw' | 'imageio' | 'embedded'
  capped: boolean
}

export interface HelperVideo {
  durationMs: number
  width: number
  height: number
  fps: number
  codec: string
  audioCodec: string | null
  hasAudio: boolean
  hdr: boolean
  bitDepth: number
  playable: 'native' | 'proxy'
  playableInChromium: boolean
  path?: string
  bytes?: number
  outWidth?: number
  outHeight?: number
}

/** One face found by Vision (`faces` op): box normalised with a top-left origin, eye-contour height/width ratios. */
export interface HelperFace {
  x: number
  y: number
  w: number
  h: number
  /** VNDetectFaceCaptureQualityRequest faceCaptureQuality, 0–1. */
  quality: number | null
  leftEye: number | null
  rightEye: number | null
}

export interface HelperTranscode {
  path: string
  bytes: number
  durationMs: number
  codec: string
}

export type HelperFormat = 'jpeg' | 'rgb' | 'tiff16' | 'png'

export interface RawOptions {
  exposure?: number
  boost?: number
  lensCorrection?: boolean
  draft?: boolean
}

export class HelperError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message)
    this.name = 'HelperError'
  }
}

/** One stdout line of the helper protocol (results are per-op shapes produced by our own binary). */
const HelperLine = z.object({
  id: z.number(),
  ok: z.boolean().optional(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  event: z.string().optional(),
  progress: z.number().optional()
})

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer?: ReturnType<typeof setTimeout>
  onProgress?: (p: number) => void
}

const TIMEOUTS: Record<string, number> = {
  ping: 10_000,
  types: 30_000,
  info: 30_000,
  thumb: 60_000,
  render: 180_000,
  liveId: 30_000,
  faces: 60_000,
  video: 90_000,
  transcode: 0,
  cancel: 10_000
}

export class ImageIOHelper {
  private child: ChildProcessWithoutNullStreams | null = null
  private seq = 1
  private pending = new Map<number, Pending>()
  private crashes: number[] = []
  /** Timed-out slot requests still running in the helper (a late answer frees the slot again). */
  private late = new Set<number>()
  private stuck = 0
  private closed = false
  private stderrTail = ''

  constructor(
    readonly bin: string,
    /** Must match the helper's image queue width (max(2, cores / 2)). */
    private readonly slots = Math.max(2, Math.floor(availableParallelism() / 2))
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child
    const now = Date.now()
    this.crashes = this.crashes.filter((t) => now - t < 60_000)
    if (this.crashes.length >= 5) throw new HelperError('unavailable', 'ck-imageio keeps crashing; using fallbacks for a minute')
    const child = spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.late.clear()
    this.stuck = 0
    createInterface({ input: child.stdout }).on('line', (line) => this.onLine(line))
    child.stderr.on('data', (d: Buffer) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-2000)
    })
    child.on('error', (err) => this.onExit(child, `spawn failed: ${err.message}`))
    child.on('exit', (code, sig) => this.onExit(child, `exited (${sig ?? code})`))
    child.stdin.on('error', () => undefined) // EPIPE after the helper died: 'exit' fails the pending requests
    return child
  }

  private onExit(child: ChildProcessWithoutNullStreams, why: string): void {
    if (this.child !== child) return
    this.child = null
    if (!this.closed) this.crashes.push(Date.now())
    const tail = this.stderrTail.trim().split('\n').slice(-3).join(' | ')
    this.stderrTail = ''
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new HelperError('crash', `ck-imageio ${why}${tail ? `: ${tail}` : ''}`))
      this.pending.delete(id)
    }
  }

  private onLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return // not a protocol line (stray framework output on stdout)
    }
    const r = HelperLine.safeParse(parsed)
    if (!r.success) return
    const msg = r.data
    const p = this.pending.get(msg.id)
    if (!p) {
      if (this.late.delete(msg.id)) this.stuck = Math.max(0, this.stuck - 1)
      return
    }
    if (msg.event === 'progress') {
      p.onProgress?.(Number(msg.progress) || 0)
      return
    }
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new HelperError(msg.code ?? 'failed', msg.error ?? 'ck-imageio error'))
  }

  /** Sends one request. `signal` cancels transcodes in the helper and rejects the call. */
  call<T>(op: string, args: Record<string, unknown> = {}, opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<T> {
    if (this.closed) return Promise.reject(new HelperError('unavailable', 'ck-imageio closed'))
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.start()
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)))
    }
    const id = this.seq++
    const { promise, resolve, reject } = Promise.withResolvers<T>()
    const ms = TIMEOUTS[op] ?? 60_000
    const slot = op === 'render' || op === 'thumb' || op === 'info' || op === 'liveId' || op === 'faces'
    const p: Pending = { resolve: resolve as (v: unknown) => void, reject, onProgress: opts.onProgress }
    if (ms) {
      p.timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(new HelperError('timeout', `ck-imageio ${op} timed out after ${ms} ms`))
        // A stuck decoder occupies a helper slot forever; once all are stuck, restart the helper.
        if (slot) {
          this.late.add(id)
          if (++this.stuck >= this.slots) this.child?.kill('SIGKILL')
        }
      }, ms)
    }
    opts.signal?.addEventListener(
      'abort',
      () => {
        if (!this.pending.has(id)) return
        if (op === 'transcode') this.child?.stdin.write(`${JSON.stringify({ id: this.seq++, op: 'cancel', args: { target: id } })}\n`)
        this.pending.delete(id)
        clearTimeout(p.timer)
        reject(new HelperError('cancelled', 'cancelled'))
      },
      { once: true }
    )
    this.pending.set(id, p)
    child.stdin.write(`${JSON.stringify({ id, op, args })}\n`)
    return promise
  }

  info(path: string): Promise<HelperInfo> {
    return this.call('info', { path })
  }
  render(a: {
    path: string
    out: string
    maxPixel: number | null
    format: HelperFormat
    quality?: number
    raw?: RawOptions
    embedded?: boolean
  }): Promise<HelperRender> {
    return this.call('render', a)
  }
  thumb(a: {
    path: string
    out: string
    maxPixel: number
    format?: HelperFormat
    quality?: number
  }): Promise<HelperInfo & { path: string; outWidth: number; outHeight: number }> {
    return this.call('thumb', a)
  }
  video(a: { path: string; out?: string; maxPixel?: number; atSeconds?: number; format?: HelperFormat }): Promise<HelperVideo> {
    return this.call('video', a)
  }
  transcode(
    a: { path: string; out: string; preset?: '720p' | '1080p' | '4k' },
    onProgress?: (p: number) => void,
    signal?: AbortSignal
  ): Promise<HelperTranscode> {
    return this.call('transcode', a, { onProgress, signal })
  }
  liveIds(paths: string[]): Promise<{ ids: (string | null)[] }> {
    return this.call('liveId', { paths })
  }
  /** Vision face capture quality + eye landmarks of an (already oriented) image file. */
  faces(a: { path: string }): Promise<{ faces: HelperFace[] }> {
    return this.call('faces', a)
  }

  /** Child pid (diagnostics / supervision tests). */
  get pid(): number | undefined {
    return this.child?.pid
  }

  close(): void {
    this.closed = true
    this.child?.stdin.end()
    const c = this.child
    if (c) setTimeout(() => c.kill('SIGKILL'), 2000).unref()
  }
}

/** Helper binary: `CK_IMAGEIO` override (tests), else `<resources>/bin/ck-imageio`. */
export function helperBinary(): string | null {
  if (process.platform !== 'darwin') return null
  const explicit = process.env.CK_IMAGEIO
  if (explicit) return existsSync(explicit) ? explicit : null
  const res = process.env.CK_RESOURCES
  if (!res) return null
  const p = join(res, 'bin', 'ck-imageio')
  return existsSync(p) ? p : null
}

let shared: ImageIOHelper | null | undefined
/** Process-wide helper, or null when the binary is missing (non-macOS / not built): callers use fallbacks. */
export function imageio(): ImageIOHelper | null {
  if (shared !== undefined) return shared
  const bin = helperBinary()
  shared = bin ? new ImageIOHelper(bin) : null
  return shared
}

export function closeImageio(): void {
  shared?.close()
  shared = undefined
}

import type { Handler } from '@shared/rpc'
import { log } from '../../node/log'
import { ort, releaseSession, session } from '../ort'
import type { Rgb } from '../clip/preprocess'
import { encodeImage, generate, type FlorenceRunners } from '../florence/generate'
import { FLORENCE_SIZE, florencePixels } from '../florence/preprocess'
import { FlorenceTokenizer, type FlorenceTask } from '../florence/tokenizer'
import { cleanCaption, cleanOcr } from '../florence/postprocess'

/**
 * On-device captions and text recognition with Florence-2 (AI-05, AI-06). One image at a time: runs are serialised,
 * so at most one image's tensors and KV cache are alive. The vision encoder (the heavy, fixed-shape part) uses the
 * accelerated EP when `perf.gpu` allows (CoreML / DirectML) and drops to the CPU for good if a run fails there; the
 * token-by-token parts run on the CPU EP (dynamic shapes). The image features of the last few photos are kept so a
 * caption and an OCR pass over the same photo encode it once. Sessions, tokenizer and features are released after
 * IDLE_MS without runs.
 */

export interface FlorenceFiles {
  vision: string
  embed: string
  encoder: string
  decoder: string
  tokenizer: string
}

export interface FlorenceRunIn {
  files: FlorenceFiles
  photoId: number
  img: Rgb
  task: FlorenceTask
  maxTokens: number
}

export interface FlorenceRunOut {
  text: string
  /** Generated tokens (incl. ones dropped by post-processing). */
  tokens: number
  /** False when the answer was cut at maxTokens. */
  complete: boolean
  ms: number
}

const IDLE_MS = 2 * 60_000
const FEATURE_CACHE = 8

let loaded: { files: FlorenceFiles; tok: FlorenceTokenizer } | null = null
let visionCpu = false
const features = new Map<string, ort.Tensor>()
let queue: Promise<unknown> = Promise.resolve()
let idleTimer: NodeJS.Timeout | undefined

async function release(): Promise<void> {
  const l = loaded
  loaded = null
  features.clear()
  if (!l) return
  await Promise.all([l.files.vision, l.files.embed, l.files.encoder, l.files.decoder].map((p) => releaseSession(p)))
  log.info('florence released')
}

function touch(): void {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => void (queue = queue.then(release, release)), IDLE_MS)
  idleTimer.unref()
}

async function load(files: FlorenceFiles): Promise<{ r: FlorenceRunners; tok: FlorenceTokenizer }> {
  if (loaded && JSON.stringify(loaded.files) !== JSON.stringify(files)) await release()
  loaded ??= { files, tok: FlorenceTokenizer.fromFile(files.tokenizer) }
  const { tok } = loaded
  const [vision, embed, encoder, decoder] = await Promise.all([
    session(files.vision, { cpuOnly: visionCpu }),
    session(files.embed, { cpuOnly: true }),
    session(files.encoder, { cpuOnly: true }),
    session(files.decoder, { cpuOnly: true })
  ])
  return { r: { vision, embed, encoder, decoder }, tok }
}

/** Cheap content key of an analysis image (a re-rendered photo must not reuse stale features). */
function imageKey(photoId: number, img: Rgb): string {
  let h = 2166136261
  for (let i = 0; i < img.data.length; i += 4093) h = Math.imul(h ^ img.data[i], 16777619)
  return `${photoId}:${img.w}x${img.h}:${h >>> 0}`
}

async function imageFeatures(r: FlorenceRunners, files: FlorenceFiles, p: FlorenceRunIn): Promise<ort.Tensor> {
  const key = imageKey(p.photoId, p.img)
  const hit = features.get(key)
  if (hit) {
    features.delete(key)
    features.set(key, hit)
    return hit
  }
  const pixels = new ort.Tensor('float32', florencePixels(p.img), [1, 3, FLORENCE_SIZE, FLORENCE_SIZE])
  let f: ort.Tensor
  try {
    f = await encodeImage(r, pixels)
  } catch (err) {
    if (visionCpu) throw err
    // Accelerated EPs can accept the graph and still fail at run time: stay on the CPU from now on.
    log.warn('florence vision encoder failed on the accelerated EP; using the CPU', String(err))
    visionCpu = true
    await releaseSession(files.vision)
    f = await encodeImage({ vision: await session(files.vision, { cpuOnly: true }) }, pixels)
  }
  features.set(key, f)
  while (features.size > FEATURE_CACHE) features.delete(features.keys().next().value!)
  return f
}

async function runOne(p: FlorenceRunIn): Promise<FlorenceRunOut> {
  const t0 = Date.now()
  const { r, tok } = await load(p.files)
  const f = await imageFeatures(r, p.files, p)
  const g = await generate(r, f, tok.prompt(p.task), { maxTokens: p.maxTokens })
  const raw = tok.decode(g.ids)
  const text = p.task === '<OCR>' ? cleanOcr(raw) : cleanCaption(raw, g.complete)
  return { text, tokens: g.ids.length, complete: g.complete, ms: Date.now() - t0 }
}

export const handlers: Record<string, Handler> = {
  /** Caption or OCR of one analysis image. Calls queue up; one runs at a time. */
  'florence.run'(p: FlorenceRunIn): Promise<FlorenceRunOut> {
    const job = queue.then(() => runOne(p))
    queue = job.catch(() => undefined)
    return job.finally(touch)
  },
  /** Frees the model now (before its files are removed). */
  'florence.release'(): Promise<void> {
    clearTimeout(idleTimer)
    const job = queue.then(release)
    queue = job.catch(() => undefined)
    return job
  }
}

export function init(): void {}

import * as ort from 'onnxruntime-node'
import { availableParallelism } from 'node:os'
import { log } from '../node/log'

/**
 * ONNX Runtime session factory (ADR-006). EP order per platform with automatic CPU fallback;
 * each (model, EP) pair that fails to load falls back once and the choice is cached.
 */

export type Session = ort.InferenceSession
export { ort }

const sessions = new Map<string, Promise<Session>>()

/** `perf.gpu` (pushed by Core on connect and on change); `CK_AI_CPU` forces CPU for debugging. */
let gpu = !process.env.CK_AI_CPU

/** Applies to sessions created afterwards; already-loaded models keep their EP until the AI process restarts. */
export function configureOrt(o: { gpu: boolean }): void {
  if (o.gpu === gpu) return
  gpu = o.gpu && !process.env.CK_AI_CPU
  log.info('onnx execution providers', { gpu })
}

function preferredEps(): string[] {
  if (!gpu) return ['cpu']
  if (process.platform === 'darwin' && process.arch === 'arm64') return ['coreml', 'cpu']
  if (process.platform === 'win32') return ['dml', 'cpu']
  return ['cpu']
}

export interface SessionOpts {
  /** Disable accelerated EPs (e.g. models with ops CoreML handles poorly). */
  cpuOnly?: boolean
  threads?: number
}

async function create(path: string, opts: SessionOpts): Promise<Session> {
  const eps = opts.cpuOnly ? ['cpu'] : preferredEps()
  const base: ort.InferenceSession.SessionOptions = {
    graphOptimizationLevel: 'all',
    intraOpNumThreads: opts.threads ?? Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2))),
    executionMode: 'sequential'
  }
  for (let i = 0; i < eps.length; i++) {
    const ep = eps[i]
    try {
      const s = await ort.InferenceSession.create(path, {
        ...base,
        executionProviders: ep === 'coreml' ? [{ name: 'coreml', coreMlFlags: 0 } satisfies ort.InferenceSession.CoreMLExecutionProviderOption, 'cpu'] : [ep]
      })
      log.info('onnx session', { path: path.split('/').pop(), ep })
      return s
    } catch (err) {
      log.warn('onnx EP failed, falling back', { ep, err: String(err) })
      if (i === eps.length - 1) throw err
    }
  }
  throw new Error('no execution provider')
}

export function session(path: string, opts: SessionOpts = {}): Promise<Session> {
  const key = `${path}|${opts.cpuOnly ? 'cpu' : 'auto'}`
  let s = sessions.get(key)
  if (!s) {
    s = create(path, opts)
    s.catch(() => sessions.delete(key)) // evict the failed load so the next call retries; callers still get the rejection
    sessions.set(key, s)
  }
  return s
}

/** Float32 payload of an output tensor (all bundled/downloaded models emit float32; anything else is a model bug). */
export function floatData(t: ort.Tensor): Float32Array {
  if (t.data instanceof Float32Array) return t.data
  throw new Error(`expected a float32 tensor, got ${t.type}`)
}

export async function releaseSession(path: string): Promise<void> {
  for (const [k, s] of sessions) {
    if (!k.startsWith(path + '|')) continue
    sessions.delete(k)
    try {
      await (await s).release()
    } catch {
      /* already released */
    }
  }
}

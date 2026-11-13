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

function preferredEps(): string[] {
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
  const eps = opts.cpuOnly || process.env.CK_AI_CPU ? ['cpu'] : preferredEps()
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
        executionProviders: ep === 'coreml' ? [{ name: 'coreml', coreMlFlags: 0 } as ort.InferenceSession.ExecutionProviderConfig, 'cpu'] : [ep]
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
    s.catch(() => sessions.delete(key))
    sessions.set(key, s)
  }
  return s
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

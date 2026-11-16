import { FACE_THRESHOLD_PRESETS, type FaceThresholds } from '@shared/contract/people'
import { core } from '../ctx'
import { setting } from '../settings'
import { isInstalled, modelPath } from '../models'

/**
 * Face pipeline configuration and persistent state: models, per-preset or custom thresholds (AI_ARCHITECTURE §3.6),
 * the active embedder for recognition/clustering, and small key/value state in `face_state`.
 */

export const DETECTOR = 'yunet-2023mar'
export const FAST = 'sface-2021dec'
export const HQ = 'auraface-v1'
export type EmbedderId = typeof FAST | typeof HQ

/** Faces at or above this quality seed prototypes and clusters (mirrors ai/faces/embed QUALITY_GATE). */
export const QUALITY_GATE = 0.3
export const MIN_FACES = 3
export const MARGIN = 0.08
export const MIN_CONFIRMED_FOR_AUTO = 3

/** Thresholds of the selected preset, or the user's numbers (`faces.thresholds`) with the 'custom' preset. */
export function thresholds(model: EmbedderId = activeModel()): FaceThresholds {
  const preset = setting('faces.preset')
  return preset === 'custom' ? setting('faces.thresholds')[model] : FACE_THRESHOLD_PRESETS[model][preset]
}

/**
 * Score → calibrated-looking confidence (logistic around the balanced decision band of the model).
 * Shown to users instead of raw cosine values.
 */
export function confidence(score: number | null, model: EmbedderId = activeModel()): number | null {
  if (score === null) return null
  const b = FACE_THRESHOLD_PRESETS[model].balanced
  const mid = (b.auto + b.suggest) / 2
  return 1 / (1 + Math.exp(-(score - mid) / 0.035))
}

export function getState(key: string): string | null {
  return core.sql.val<string>('SELECT value FROM face_state WHERE key = ?', key) ?? null
}

export function setState(key: string, value: string | null): void {
  if (value === null) core.sql.q('DELETE FROM face_state WHERE key = ?').run(key)
  else core.sql.q('INSERT INTO face_state(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

/** High-accuracy embedder wanted and available on disk. */
export const hqAvailable = (): boolean => setting('faces.highAccuracy') && isInstalled(HQ)

/** Embedder used for recognition and clustering: AuraFace once it covers every face, otherwise SFace. */
export function activeModel(): EmbedderId {
  return getState('activeModel') === HQ && hqAvailable() ? HQ : FAST
}

export function requirePath(id: string): string {
  const p = modelPath(id)
  if (!p) throw new Error(`model ${id} is not installed`)
  return p
}

/** Landmarks (10 normalised floats) ↔ BLOB. */
export function kpsToBlob(k: number[]): Buffer {
  return Buffer.from(new Float32Array(k).buffer)
}
export function kpsFromBlob(b: Buffer | null): number[] | null {
  if (!b || b.byteLength !== 40) return null
  return [...new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + 40))]
}

/** Focus measure (Laplacian variance) → 0–1 score for the focus check. */
export function focusScore(v: number | null, eyes: boolean): number | null {
  if (v === null) return null
  return 1 - Math.exp(-v / (eyes ? 160 : 120))
}

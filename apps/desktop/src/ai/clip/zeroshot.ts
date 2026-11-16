import { l2normalize } from './preprocess'

/**
 * Zero-shot labelling (AI-04) on stored SigLIP 2 image embeddings against the curated vocabulary
 * (shared/ai-vocab.ts). Each label vector is the L2-normalised mean of its prompt-template embeddings.
 *
 * Calibration: raw image–text cosines of this model are small and shift per image (flat or synthetic images score
 * ~0.1 against almost every label), so the score is measured against the image's mean cosine over the whole
 * vocabulary. On the fixture library, labels that describe the photo sit ≥ 0.06 above that baseline and
 * unrelated top labels ≤ 0.05; the logistic below maps a margin of ZS_MARGIN to 0.5 and ±2·ZS_WIDTH to ≈ 0.12/0.88.
 */

export const ZS_MARGIN = 0.058
export const ZS_WIDTH = 0.008
/** Labels kept per photo (score ≥ ZS_MIN, best first). */
export const ZS_MIN = 0.5
export const ZS_MAX_LABELS = 6
// Changing any constant here re-labels the library: bump VOCAB_VERSION (shared/ai-vocab.ts).

/** Label vectors from text embeddings laid out label-major: `perLabel` consecutive template embeddings per label. */
export function labelVectors(texts: Float32Array[], perLabel: number): Float32Array[] {
  const out: Float32Array[] = []
  for (let i = 0; i < texts.length; i += perLabel) {
    const v = new Float32Array(texts[i].length)
    for (let k = 0; k < perLabel; k++) {
      const t = texts[i + k]
      for (let j = 0; j < v.length; j++) v[j] += t[j]
    }
    out.push(l2normalize(v))
  }
  return out
}

export interface LabelScore {
  label: string
  score: number
}

/** Calibrated 0–1 scores of the labels that clear ZS_MIN for one image embedding (best first, at most ZS_MAX_LABELS). */
export function scoreLabels(img: Float32Array, labels: Float32Array[], names: string[]): LabelScore[] {
  const cos = labels.map((l) => {
    let s = 0
    for (let j = 0; j < l.length; j++) s += l[j] * img[j]
    return s
  })
  const mean = cos.reduce((a, b) => a + b, 0) / Math.max(1, cos.length)
  const out: LabelScore[] = []
  cos.forEach((c, i) => {
    const score = 1 / (1 + Math.exp(-(c - mean - ZS_MARGIN) / ZS_WIDTH))
    if (score >= ZS_MIN) out.push({ label: names[i], score: Math.round(score * 1000) / 1000 })
  })
  return out.sort((a, b) => b.score - a.score).slice(0, ZS_MAX_LABELS)
}

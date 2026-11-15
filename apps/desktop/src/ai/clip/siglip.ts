import { session, releaseSession, floatData, ort } from '../ort'
import { SIGLIP_SIZE, l2normalize, writePixelValues, type Rgb } from './preprocess'
import { SiglipTokenizer, SIGLIP_MAX_LEN } from './tokenizer'

/**
 * SigLIP 2 (base, patch16, 224) image/text encoders from onnx-community int8 exports.
 * Inputs: vision `pixel_values` [n,3,224,224] float32; text `input_ids` [n,64] int64. Output used: `pooler_output`
 * [n,768] (attention-pooled image head / last-token text head), L2-normalised. The int8 models run on the CPU EP
 * (~45 ms/image on Apple Silicon): CoreML splits the vision graph into 82 partitions and fails at run time.
 * Images are encoded one per run: the dynamically quantised graph derives activation scales from the whole input
 * tensor, so batching makes an embedding depend on its batch neighbours (an exact copy scored 0.98 instead of 1.0)
 * and is not faster on the CPU EP.
 */

export interface SiglipPaths {
  vision: string
  text: string
  tokenizer: string
}

const PLANE = 3 * SIGLIP_SIZE * SIGLIP_SIZE

function rows(t: ort.Tensor, n: number): Float32Array[] {
  const data = floatData(t)
  const dim = data.length / n
  const out: Float32Array[] = []
  for (let i = 0; i < n; i++) out.push(l2normalize(data.slice(i * dim, (i + 1) * dim)))
  return out
}

export async function embedImages(visionPath: string, imgs: Rgb[]): Promise<Float32Array[]> {
  if (!imgs.length) return []
  const s = await session(visionPath, { cpuOnly: true })
  const px = new Float32Array(PLANE)
  const out: Float32Array[] = []
  for (const img of imgs) {
    writePixelValues(img, px)
    const res = await s.run({ pixel_values: new ort.Tensor('float32', px, [1, 3, SIGLIP_SIZE, SIGLIP_SIZE]) })
    out.push(rows(res.pooler_output, 1)[0])
  }
  return out
}

let tokenizer: { path: string; tok: SiglipTokenizer } | null = null
function tokenizerFor(path: string): SiglipTokenizer {
  if (tokenizer?.path !== path) tokenizer = { path, tok: SiglipTokenizer.fromFile(path) }
  return tokenizer.tok
}

export async function embedTexts(p: Pick<SiglipPaths, 'text' | 'tokenizer'>, texts: string[]): Promise<Float32Array[]> {
  if (!texts.length) return []
  const tok = tokenizerFor(p.tokenizer)
  const s = await session(p.text, { cpuOnly: true })
  const out: Float32Array[] = []
  for (const t of texts) {
    const res = await s.run({ input_ids: new ort.Tensor('int64', tok.encode(t), [1, SIGLIP_MAX_LEN]) })
    out.push(rows(res.pooler_output, 1)[0])
  }
  return out
}

/** Frees the text encoder (≈ 280 MB on disk, more in RAM) and tokenizer after idle. */
export async function releaseText(textPath: string): Promise<void> {
  tokenizer = null
  await releaseSession(textPath)
}

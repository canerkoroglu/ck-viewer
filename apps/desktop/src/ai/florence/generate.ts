import { ort } from '../ort'

/**
 * Florence-2 encoder–decoder generation over the onnx-community export: `vision_encoder` (pixel_values →
 * image_features), `embed_tokens` (input_ids → inputs_embeds), `encoder_model` (image features ⧺ prompt embeddings →
 * last_hidden_state) and `decoder_model_merged` (one step per token; `use_cache_branch` selects the KV-cache branch).
 * Greedy decoding as the reference `generate()` minus beam search: decoder start `</s>`, forced `<s>` as the first
 * token, `no_repeat_ngram_size` = 3 (generation_config.json), stop at `</s>` or after `maxTokens`. The cross-attention
 * (encoder) keys/values come from the first step and are reused; the self-attention cache grows by one per step.
 */

/** A loaded ONNX session (ort.InferenceSession satisfies this; tests use fakes). */
export interface Runner {
  run(feeds: Record<string, ort.Tensor>): Promise<Record<string, ort.Tensor>>
}

export interface FlorenceRunners {
  vision: Runner
  embed: Runner
  encoder: Runner
  decoder: Runner
}

export interface DecoderShape {
  layers: number
  heads: number
  headDim: number
}

/** Florence-2 base: 6 decoder layers, 12 heads × 64. */
export const FLORENCE_BASE: DecoderShape = { layers: 6, heads: 12, headDim: 64 }

export const BOS = 0
export const EOS = 2
const DECODER_START = EOS
const NO_REPEAT_NGRAM = 3

export interface GenerateOpts {
  maxTokens: number
  shape?: DecoderShape
  signal?: AbortSignal
}

export interface Generated {
  /** Generated ids without the decoder start, the forced `<s>` and the final `</s>`. */
  ids: number[]
  /** True when decoding stopped at `</s>` (false: cut at maxTokens). */
  complete: boolean
}

const i64 = (ids: number[]) => new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length])

function floats(t: ort.Tensor | undefined, name: string): Float32Array {
  if (!t) throw new Error(`model output ${name} missing`)
  if (t.data instanceof Float32Array) return t.data
  throw new Error(`expected float32 ${name}, got ${t.type}`)
}

/** Tokens that would repeat an n-gram already in `seq` (the reference NoRepeatNGramLogitsProcessor). */
export function bannedTokens(seq: number[], n = NO_REPEAT_NGRAM): Set<number> {
  const out = new Set<number>()
  if (seq.length < n) return out
  const prefixStart = seq.length - (n - 1)
  for (let i = 0; i + n <= seq.length; i++) {
    let same = true
    for (let k = 0; k < n - 1 && same; k++) same = seq[i + k] === seq[prefixStart + k]
    if (same) out.add(seq[i + n - 1])
  }
  return out
}

/** Index of the largest logit of the last position, skipping banned tokens. */
function argmax(logits: Float32Array, vocab: number, banned: Set<number>): number {
  const off = logits.length - vocab
  let best = -1
  let bestV = Number.NEGATIVE_INFINITY
  for (let i = 0; i < vocab; i++) {
    const v = logits[off + i]
    if (v > bestV && !banned.has(i)) {
      bestV = v
      best = i
    }
  }
  return best < 0 ? EOS : best
}

/** Vision encoder pass: `image_features` [1, 577, 768] for one image (independent of the task prompt). */
export async function encodeImage(r: Pick<FlorenceRunners, 'vision'>, pixels: ort.Tensor): Promise<ort.Tensor> {
  const img = (await r.vision.run({ pixel_values: pixels })).image_features
  if (!img) throw new Error('model output image_features missing')
  return img
}

/** Encoder pass: image features followed by the prompt's token embeddings. */
async function encode(r: FlorenceRunners, img: ort.Tensor, prompt: number[]): Promise<{ hidden: ort.Tensor; mask: ort.Tensor }> {
  const txt = (await r.embed.run({ input_ids: i64(prompt) })).inputs_embeds
  const a = floats(img, 'image_features')
  const b = floats(txt, 'inputs_embeds')
  const dim = img.dims[2]
  if (txt.dims[2] !== dim) throw new Error('image/text embedding widths differ')
  const seq = img.dims[1] + txt.dims[1]
  const embeds = new Float32Array(seq * dim)
  embeds.set(a)
  embeds.set(b, a.length)
  const mask = new ort.Tensor('int64', new BigInt64Array(seq).fill(1n), [1, seq])
  const enc = await r.encoder.run({ inputs_embeds: new ort.Tensor('float32', embeds, [1, seq, dim]), attention_mask: mask })
  if (!enc.last_hidden_state) throw new Error('model output last_hidden_state missing')
  return { hidden: enc.last_hidden_state, mask }
}

/** Greedy decoding of one task prompt against encoded image features (see encodeImage). */
export async function generate(r: FlorenceRunners, imageFeatures: ort.Tensor, prompt: number[], opts: GenerateOpts): Promise<Generated> {
  const shape = opts.shape ?? FLORENCE_BASE
  const { hidden, mask } = await encode(r, imageFeatures, prompt)
  const empty = new ort.Tensor('float32', new Float32Array(0), [1, shape.heads, 0, shape.headDim])
  const past: Record<string, ort.Tensor> = {}
  for (let l = 0; l < shape.layers; l++)
    for (const part of ['decoder', 'encoder']) for (const kv of ['key', 'value']) past[`past_key_values.${l}.${part}.${kv}`] = empty
  const seq = [DECODER_START]
  let complete = false
  for (let step = 0; step < opts.maxTokens + 1; step++) {
    if (opts.signal?.aborted) throw new Error('cancelled')
    const emb = (await r.embed.run({ input_ids: i64([seq[seq.length - 1]]) })).inputs_embeds
    if (!emb) throw new Error('model output inputs_embeds missing')
    const out = await r.decoder.run({
      inputs_embeds: emb,
      encoder_hidden_states: hidden,
      encoder_attention_mask: mask,
      use_cache_branch: new ort.Tensor('bool', [step > 0], [1]),
      ...past
    })
    const logits = out.logits
    if (!logits) throw new Error('model output logits missing')
    const vocab = logits.dims[logits.dims.length - 1]
    const next = step === 0 ? BOS : argmax(floats(logits, 'logits'), vocab, bannedTokens(seq))
    for (let l = 0; l < shape.layers; l++)
      for (const kv of ['key', 'value']) {
        const dec = out[`present.${l}.decoder.${kv}`]
        if (!dec) throw new Error(`model output present.${l}.decoder.${kv} missing`)
        past[`past_key_values.${l}.decoder.${kv}`] = dec
        // Cross-attention keys/values depend on the encoder output only: computed once, on the first step.
        if (step === 0) {
          const enc = out[`present.${l}.encoder.${kv}`]
          if (!enc) throw new Error(`model output present.${l}.encoder.${kv} missing`)
          past[`past_key_values.${l}.encoder.${kv}`] = enc
        }
      }
    seq.push(next)
    if (next === EOS) {
      complete = true
      break
    }
  }
  // seq = [</s>, <s>, …tokens, </s>?]
  const ids = seq.slice(2)
  if (complete) ids.pop()
  return { ids, complete }
}

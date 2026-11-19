import { existsSync } from 'node:fs'
import sharp from 'sharp'
import { describe, expect, test } from 'vitest'
import { ort } from '../src/ai/ort'
import { resizeRgb } from '../src/ai/clip/preprocess'
import { FLORENCE_MEAN, FLORENCE_PIXELS, FLORENCE_SIZE, FLORENCE_STD, florencePixels } from '../src/ai/florence/preprocess'
import { BOS, EOS, bannedTokens, encodeImage, generate, type DecoderShape, type FlorenceRunners, type Runner } from '../src/ai/florence/generate'
import { cleanCaption, cleanOcr } from '../src/ai/florence/postprocess'
import { FlorenceTokenizer, TASK_PROMPTS } from '../src/ai/florence/tokenizer'

/**
 * Florence-2 (AI-05/06) pieces that run in the AI process: preprocessing, the greedy KV-cache decoding loop against a
 * tiny fake ONNX session set, answer post-processing. The real-model check runs only when the model files are cached
 * in .cache/models/florence2-base-ft (download them with the URLs in src/core/models.ts); tests never download.
 */

const solid = (w: number, h: number, rgb: [number, number, number]) => {
  const data = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) data.set(rgb, i * 3)
  return { w, h, data }
}

describe('preprocessing', () => {
  test('768×768 NCHW tensor normalised with the ImageNet mean/std', () => {
    const px = florencePixels(solid(1280, 853, [255, 128, 0]))
    expect(px.length).toBe(FLORENCE_PIXELS)
    expect(FLORENCE_PIXELS).toBe(3 * 768 * 768)
    const plane = FLORENCE_SIZE * FLORENCE_SIZE
    const want = [255, 128, 0].map((v, c) => (v / 255 - FLORENCE_MEAN[c]) / FLORENCE_STD[c])
    for (let c = 0; c < 3; c++) {
      const vals = [px[c * plane], px[c * plane + plane / 2 + 17], px[(c + 1) * plane - 1]]
      expect(
        vals.every((v) => Math.abs(v - want[c]) < 1e-5),
        `channel ${c}`
      ).toBe(true)
    }
  })

  test('bicubic resize keeps flat areas flat, keeps edges sharp-ish and handles upscaling', () => {
    // Left half black, right half white: a downscale keeps the extremes and puts the transition in the middle.
    const w = 1536
    const src = solid(w, 8, [0, 0, 0])
    for (let y = 0; y < 8; y++) for (let x = w / 2; x < w; x++) src.data.set([255, 255, 255], (y * w + x) * 3)
    const out = resizeRgb(src, 768, 4, 'bicubic')
    const at = (x: number) => out.data[(1 * 768 + x) * 3]
    expect([at(0), at(380), at(388), at(767)]).toEqual([0, 0, 255, 255])
    expect(at(383) > 0 && at(384) < 255 && at(383) < at(384)).toBe(true)
    // Upscaling a small image (no antialias widening) fills the target.
    const up = florencePixels(solid(100, 50, [10, 20, 30]))
    expect(up.length).toBe(FLORENCE_PIXELS)
  })

  test('the same size is passed through', () => {
    const img = solid(FLORENCE_SIZE, FLORENCE_SIZE, [1, 2, 3])
    expect(resizeRgb(img, FLORENCE_SIZE, FLORENCE_SIZE, 'bicubic')).toBe(img)
  })
})

/** Tiny encoder–decoder fake: hidden width 4, vocab 8, 2 decoder layers × 1 head × 2. Logits follow a script per step. */
const SHAPE: DecoderShape = { layers: 2, heads: 1, headDim: 2 }
const D = 4
const VOCAB = 8
const f32 = (dims: number[], fill = 0) => new ort.Tensor('float32', new Float32Array(dims.reduce((a, b) => a * b, 1)).fill(fill), dims)

interface DecoderCall {
  cache: boolean
  pastDecoderLen: number[]
  encoderPast: number[]
  embedsLen: number
  encLen: number
}

function fakes(script: number[][]): { r: FlorenceRunners; calls: DecoderCall[]; encoderSeq: number[]; embedIds: number[][] } {
  const calls: DecoderCall[] = []
  const encoderSeq: number[] = []
  const embedIds: number[][] = []
  const vision: Runner = {
    run: async (f) => {
      expect(f.pixel_values.dims).toEqual([1, 3, 768, 768])
      return { image_features: f32([1, 3, D], 0.5) }
    }
  }
  const embed: Runner = {
    run: async (f) => {
      const ids = Array.from(f.input_ids.data as BigInt64Array, Number)
      embedIds.push(ids)
      return { inputs_embeds: f32([1, ids.length, D], 1) }
    }
  }
  const encoder: Runner = {
    run: async (f) => {
      encoderSeq.push(f.inputs_embeds.dims[1], f.attention_mask.dims[1])
      // Image features first, then the prompt embeddings.
      const e = f.inputs_embeds.data as Float32Array
      expect(e[0] === 0.5 && e[3 * D] === 1).toBe(true)
      return { last_hidden_state: f32([1, f.inputs_embeds.dims[1], D]) }
    }
  }
  const decoder: Runner = {
    run: async (f) => {
      const step = calls.length
      const cache = (f.use_cache_branch.data as unknown as boolean[])[0] === true || (f.use_cache_branch.data as Uint8Array)[0] === 1
      const past = (l: number, part: string) => f[`past_key_values.${l}.${part}.key`].dims[2]
      calls.push({
        cache,
        pastDecoderLen: [0, 1].map((l) => past(l, 'decoder')),
        encoderPast: [0, 1].map((l) => past(l, 'encoder')),
        embedsLen: f.inputs_embeds.dims[1],
        encLen: f.encoder_hidden_states.dims[1]
      })
      const logits = new Float32Array(VOCAB).fill(-10)
      for (const [tok, score] of (script[step] ?? []).entries()) logits[tok] = score
      const out: Record<string, ort.Tensor> = { logits: new ort.Tensor('float32', logits, [1, 1, VOCAB]) }
      const total = calls[step].pastDecoderLen[0] + 1
      for (let l = 0; l < SHAPE.layers; l++)
        for (const kv of ['key', 'value']) {
          out[`present.${l}.decoder.${kv}`] = f32([1, 1, total, 2])
          // The merged decoder's cache branch passes the encoder keys/values through; emit a wrong length to prove they are ignored.
          out[`present.${l}.encoder.${kv}`] = f32([1, 1, cache ? 99 : f.encoder_hidden_states.dims[1], 2])
        }
      return out
    }
  }
  return { r: { vision, embed, encoder, decoder }, calls, encoderSeq, embedIds }
}

/** Logit row preferring `tok` (and `alt` second). */
const prefer = (tok: number, alt?: number) => {
  const row = new Array(VOCAB).fill(0)
  row[tok] = 5
  if (alt !== undefined) row[alt] = 4
  return row
}

describe('greedy decoding with KV cache', () => {
  const pixels = f32([1, 3, 768, 768])

  test('forces <s>, feeds the cache back, reuses the cross-attention cache and stops at </s>', async () => {
    // step 0 forced BOS (script ignored), then 5, 6, 7, EOS.
    const { r, calls, encoderSeq, embedIds } = fakes([prefer(4), prefer(5), prefer(6), prefer(7), prefer(EOS)])
    const feats = await encodeImage(r, pixels)
    const g = await generate(r, feats, [0, 9, 9, 2], { maxTokens: 50, shape: SHAPE })
    expect(g).toEqual({ ids: [5, 6, 7], complete: true })
    // Encoder input = 3 image tokens + 4 prompt tokens.
    expect(encoderSeq).toEqual([7, 7])
    // Prompt, then one embedding per step: decoder start </s>, then each generated token.
    expect(embedIds).toEqual([[0, 9, 9, 2], [EOS], [BOS], [5], [6], [7]])
    expect(calls.map((c) => c.cache)).toEqual([false, true, true, true, true])
    expect(calls.map((c) => c.pastDecoderLen[0])).toEqual([0, 1, 2, 3, 4])
    expect(calls.map((c) => c.encoderPast[1])).toEqual([0, 7, 7, 7, 7])
    expect(calls.every((c) => c.embedsLen === 1 && c.encLen === 7)).toBe(true)
  })

  test('cuts at maxTokens', async () => {
    const { r } = fakes([[], prefer(5), prefer(6), prefer(7), prefer(4), prefer(3)])
    const g = await generate(r, await encodeImage(r, pixels), [0, 2], { maxTokens: 3, shape: SHAPE })
    expect(g).toEqual({ ids: [5, 6, 7], complete: false })
  })

  test('never repeats a trigram (no_repeat_ngram_size = 3)', async () => {
    // Wants 5 6 5 6 5: after "</s> <s> 5 6 5 6" another 5 would repeat the trigram "5 6 5", so the runner-up (3) wins.
    const script = [[], prefer(5), prefer(6), prefer(5), prefer(6), prefer(5, 3), prefer(EOS)]
    const { r } = fakes(script)
    const g = await generate(r, await encodeImage(r, pixels), [0, 2], { maxTokens: 20, shape: SHAPE })
    expect(g.ids).toEqual([5, 6, 5, 6, 3])
    expect([...bannedTokens([2, 0, 5, 6, 5, 6])]).toEqual([5])
    expect([...bannedTokens([2, 0])]).toEqual([])
  })
})

describe('post-processing', () => {
  test('OCR: special tokens become line breaks, lines trimmed and de-duplicated', () => {
    expect(cleanOcr('</s><s>GRAND  CENTRAL<pad>Track 42 · Exit 7</s>')).toBe('GRAND CENTRAL\nTrack 42 · Exit 7')
    expect(cleanOcr('EXIT\nexit\n  EXIT  \nSALIDA')).toBe('EXIT\nSALIDA')
    expect(cleanOcr('Cafe\u0301 <loc_12>  ')).toBe('Café')
  })

  test('OCR: junk answers on photos without text count as no text', () => {
    for (const junk of ['', '-', ' . ', '1 2', 'A', '<pad></s>']) expect(cleanOcr(junk), junk).toBe('')
    expect(cleanOcr('NASA')).toBe('NASA')
  })

  test('captions: whitespace collapsed, capitalised, an unfinished last sentence dropped when cut', () => {
    expect(cleanCaption('  a man   in a blue jacket.</s>')).toBe('A man in a blue jacket.')
    expect(cleanCaption('Two men pose. They wear gold suits. Behind them is a', false)).toBe('Two men pose. They wear gold suits.')
    expect(cleanCaption('A sign that says exit', false)).toBe('A sign that says exit')
    expect(cleanCaption('')).toBe('')
  })
})

const M = '.cache/models/florence2-base-ft/'
const FILES = [
  'vision_encoder_fp16.onnx',
  'embed_tokens_quantized.onnx',
  'encoder_model_quantized.onnx',
  'decoder_model_merged_quantized.onnx',
  'tokenizer.json'
]
const hasModel = FILES.every((f) => existsSync(M + f))

describe.skipIf(!hasModel)('Florence-2 base (real model)', () => {
  test('tokenizer wraps the task prompt in <s> … </s>', () => {
    const tok = FlorenceTokenizer.fromFile(M + 'tokenizer.json')
    const ids = tok.prompt('<OCR>')
    expect(ids[0] === 0 && ids[ids.length - 1] === 2 && ids.length > 4).toBe(true)
    expect(tok.decode(ids)).toBe(TASK_PROMPTS['<OCR>'])
  })

  test('captions and reads a rendered sign', async () => {
    const svg = `<svg width="1200" height="800"><rect width="1200" height="800" fill="#f4f1e8"/><text x="80" y="300" font-size="110" font-family="Helvetica" font-weight="bold" fill="#202020">GRAND CENTRAL</text></svg>`
    const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const img = { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) }
    const [vision, embed, encoder, decoder] = await Promise.all(
      FILES.slice(0, 4).map((f) => ort.InferenceSession.create(M + f, { executionProviders: ['cpu'] }))
    )
    const r = { vision, embed, encoder, decoder }
    const tok = FlorenceTokenizer.fromFile(M + 'tokenizer.json')
    const feats = await encodeImage(r, new ort.Tensor('float32', florencePixels(img), [1, 3, FLORENCE_SIZE, FLORENCE_SIZE]))
    const ocr = cleanOcr(tok.decode((await generate(r, feats, tok.prompt('<OCR>'), { maxTokens: 64 })).ids))
    const cap = cleanCaption(tok.decode((await generate(r, feats, tok.prompt('<CAPTION>'), { maxTokens: 64 })).ids))
    expect(ocr.toUpperCase().includes('GRAND CENTRAL'), ocr).toBe(true)
    expect(/grand central/i.test(cap) || /sign|text|words/i.test(cap), cap).toBe(true)
    await Promise.all([vision, embed, encoder, decoder].map((s) => s.release()))
  }, 120_000)
})

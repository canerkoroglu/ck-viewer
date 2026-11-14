import { readFileSync } from 'node:fs'
import { Tokenizer } from '@huggingface/tokenizers'

/**
 * SigLIP 2 text tokenizer (Gemma SentencePiece BPE from tokenizer.json). Matches the reference processor call
 * `processor(text=…, padding="max_length", max_length=64)`: the post-processor appends `<eos>`
 * (`add_eos_token: true`, no `<bos>`), sequences are right-padded with `<pad>` to 64 and truncated so `<eos>`
 * stays last. SigLIP 2 was trained on lowercased text (`do_lower_case: true` in tokenizer_config.json, which
 * tokenizers.js does not apply), so queries are lowercased and whitespace-collapsed here.
 */

export const SIGLIP_MAX_LEN = 64

/** The tokenizer_config.json keys that affect encoding (the file is not part of the downloaded model set). */
const TOKENIZER_CONFIG = {
  tokenizer_class: 'GemmaTokenizer',
  add_bos_token: false,
  add_eos_token: true,
  clean_up_tokenization_spaces: false,
  bos_token: '<bos>',
  eos_token: '<eos>',
  pad_token: '<pad>',
  unk_token: '<unk>',
  padding_side: 'right'
}

export function normalizeQuery(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
}

export class SiglipTokenizer {
  readonly padId: number
  readonly eosId: number
  private constructor(private readonly tok: Tokenizer) {
    const pad = tok.token_to_id('<pad>')
    const eos = tok.token_to_id('<eos>')
    if (pad === undefined || eos === undefined) throw new Error('tokenizer.json lacks <pad>/<eos>')
    this.padId = pad
    this.eosId = eos
  }

  static fromFile(path: string): SiglipTokenizer {
    const json: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!json || typeof json !== 'object') throw new Error('invalid tokenizer.json')
    return new SiglipTokenizer(new Tokenizer(json, TOKENIZER_CONFIG))
  }

  /** Token ids (with `<eos>`, unpadded) of an already-normalised string. */
  ids(text: string): number[] {
    return this.tok.encode(text).ids
  }

  /** `input_ids` row for the text model: normalised, `<eos>`-terminated, padded/truncated to 64. */
  encode(text: string): BigInt64Array {
    let ids = this.ids(normalizeQuery(text))
    if (ids.length > SIGLIP_MAX_LEN) ids = [...ids.slice(0, SIGLIP_MAX_LEN - 1), this.eosId]
    const out = new BigInt64Array(SIGLIP_MAX_LEN).fill(BigInt(this.padId))
    for (let i = 0; i < ids.length; i++) out[i] = BigInt(ids[i])
    return out
  }
}

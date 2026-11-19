import { readFileSync } from 'node:fs'
import { Tokenizer } from '@huggingface/tokenizers'

/**
 * Florence-2 text tokenizer (BART byte-level BPE from tokenizer.json). The processor replaces a task token by its
 * natural-language prompt (`task_prompts_without_inputs` in preprocessor_config.json); the RobertaProcessing
 * post-processor wraps it in `<s>` … `</s>`. Generated ids are decoded without special tokens (`<s>`, `</s>`,
 * `<pad>`, `<loc_*>` and the other task tokens).
 */

export type FlorenceTask = '<CAPTION>' | '<DETAILED_CAPTION>' | '<MORE_DETAILED_CAPTION>' | '<OCR>'

export const TASK_PROMPTS: Record<FlorenceTask, string> = {
  '<CAPTION>': 'What does the image describe?',
  '<DETAILED_CAPTION>': 'Describe in detail what is shown in the image.',
  '<MORE_DETAILED_CAPTION>': 'Describe with a paragraph what is shown in the image.',
  '<OCR>': 'What is the text in the image?'
}

/** The tokenizer_config.json keys that affect encoding/decoding (the file is not part of the downloaded model set). */
const TOKENIZER_CONFIG = {
  tokenizer_class: 'BartTokenizer',
  add_prefix_space: false,
  clean_up_tokenization_spaces: true,
  bos_token: '<s>',
  eos_token: '</s>',
  pad_token: '<pad>',
  unk_token: '<unk>',
  model_max_length: 1024
}

/** Minimal tokenizer surface used by generation (tests substitute a fake). */
export interface TextCodec {
  /** Prompt ids for a task, including `<s>`/`</s>`. */
  prompt(task: FlorenceTask): number[]
  /** Text of generated ids, special tokens skipped. */
  decode(ids: number[]): string
}

export class FlorenceTokenizer implements TextCodec {
  private readonly cache = new Map<FlorenceTask, number[]>()
  private constructor(private readonly tok: Tokenizer) {}

  static fromFile(path: string): FlorenceTokenizer {
    const json: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!json || typeof json !== 'object') throw new Error('invalid tokenizer.json')
    return new FlorenceTokenizer(new Tokenizer(json, TOKENIZER_CONFIG))
  }

  prompt(task: FlorenceTask): number[] {
    let ids = this.cache.get(task)
    if (!ids) {
      ids = this.tok.encode(TASK_PROMPTS[task]).ids
      this.cache.set(task, ids)
    }
    return ids
  }

  decode(ids: number[]): string {
    return this.tok.decode(ids, { skip_special_tokens: true, clean_up_tokenization_spaces: true })
  }
}

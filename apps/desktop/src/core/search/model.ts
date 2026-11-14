import { isInstalled, modelPath } from '../models'

/** The image–text embedding model used for semantic search, find similar and similar shots. */
export const SIGLIP = 'siglip2-base-224'

export interface SiglipFiles {
  vision: string
  text: string
  tokenizer: string
}

/** Absolute model file paths, or null when the model is not (fully) installed. */
export function siglipFiles(): SiglipFiles | null {
  if (!isInstalled(SIGLIP)) return null
  const vision = modelPath(SIGLIP, 'vision_model_quantized.onnx')
  const text = modelPath(SIGLIP, 'text_model_quantized.onnx')
  const tokenizer = modelPath(SIGLIP, 'tokenizer.json')
  return vision && text && tokenizer ? { vision, text, tokenizer } : null
}

import { z } from 'zod'
import { def } from './def'

export interface ModelStatusDTO {
  id: string
  task: 'face_detect' | 'face_embed' | 'image_text_embed'
  name: string
  license: string
  licenseUrl: string
  description: string
  distribution: 'bundled' | 'catalog'
  bytes: number
  installed: boolean
  installing: boolean
  /** 0–1 while downloading. */
  progress: number | null
}

/** AI model manager (install/remove; activation is implied by the feature settings that use a model). */
export const aiMethods = {
  'ai.models.list': def<ModelStatusDTO[]>()(z.object({}).strict()),
  'ai.models.install': def<void>()(z.object({ id: z.string().max(80) }).strict()),
  'ai.models.remove': def<void>()(z.object({ id: z.string().max(80) }).strict())
}

import { z } from 'zod'
import { def } from './def'

export type ModelTask = 'face_detect' | 'face_embed' | 'image_text_embed'

export interface ModelStatusDTO {
  id: string
  task: ModelTask
  name: string
  /** Release of the pinned weights; recorded with every output of the model (AI-08). */
  version: string
  license: string
  licenseUrl: string
  description: string
  distribution: 'bundled' | 'catalog'
  bytes: number
  /** Catalog file names (an offline install needs all of them; several files → pick their folder). */
  files: string[]
  installed: boolean
  installing: boolean
  /** 0–1 while downloading. */
  progress: number | null
  /** The model currently serving its task. */
  active: boolean
  /** Another installed model can serve the same task (the user can switch). */
  selectable: boolean
}

export interface ModelFileInstallDTO {
  installed: string[]
  /** Catalog files still missing (e.g. one file of a multi-file model was picked). */
  missing: string[]
}

/** AI model manager: install (download or local file), remove, active model per task. */
export const aiMethods = {
  'ai.models.list': def<ModelStatusDTO[]>()(z.object({}).strict()),
  'ai.models.install': def<void>()(z.object({ id: z.string().max(80) }).strict()),
  /** Offline install from a file or folder the user picked (path token); every file is SHA-256 verified. */
  'ai.models.installFromFile': def<ModelFileInstallDTO>()(z.object({ id: z.string().max(80), pathToken: z.string().min(8).max(64) }).strict()),
  'ai.models.setActive': def<void>()(z.object({ id: z.string().max(80) }).strict()),
  'ai.models.remove': def<void>()(z.object({ id: z.string().max(80) }).strict())
}

import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'

/** `caption`: on-device captions and text recognition (one Florence-2 model serves both). */
export type ModelTask = 'face_detect' | 'face_embed' | 'image_text_embed' | 'caption'

/** On-device vision runs (AI-05 captions, AI-06 OCR). */
export const VisionTaskSchema = z.enum(['caption', 'ocr'])
export type VisionTask = z.output<typeof VisionTaskSchema>

/** A caption or recognised text of a photo produced on this computer (ai_descriptions, origin 'local'). */
export interface LocalTextDTO {
  id: number
  kind: 'caption' | 'detailed' | 'ocr_text'
  text: string
  modelId: string
  modelName: string
  modelVersion: string | null
  status: 'suggested' | 'accepted'
  createdAt: number
}

export interface VisionStatusDTO {
  installed: boolean
  modelName: string
  /** Photos with a local caption / with recognised text. */
  captioned: number
  withText: number
  /** Photos still queued per background task. */
  pendingCaptions: number
  pendingOcr: number
}

/** A file of a model and where it normally comes from. */
export interface ModelSourceDTO {
  name: string
  url: string
  bytes: number
  /** Already in place with the right size. */
  present: boolean
}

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
  /** Why the last download failed (this session), until the next attempt. */
  error: string | null
  /** Where the files belong when they are put in place by hand. */
  folder: string
  sources: ModelSourceDTO[]
  /** Belongs to the app itself, or serves a feature that is switched on: when missing, the app offers to download it. */
  needed: boolean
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

/** Result of checking the files the user put into the model's folder. */
export interface ModelFolderCheckDTO {
  installed: boolean
  /** Files that are there but not the right ones (or not copied completely). */
  wrong: string[]
  missing: string[]
}

/** AI model manager: install (download or local file), remove, active model per task. */
export const aiMethods = {
  'ai.models.list': def<ModelStatusDTO[]>()(z.object({}).strict()),
  /** `url`: take the files from this https address (a file, or the folder holding them) instead of the usual source. */
  'ai.models.install': def<void>()(z.object({ id: z.string().max(80), url: z.string().trim().min(1).max(2000).optional() }).strict()),
  /** Verifies files put into the model's folder by hand and starts using them. */
  'ai.models.checkFolder': def<ModelFolderCheckDTO>()(z.object({ id: z.string().max(80) }).strict()),
  /** Offline install from a file or folder the user picked (path token); every file is SHA-256 verified. */
  'ai.models.installFromFile': def<ModelFileInstallDTO>()(z.object({ id: z.string().max(80), pathToken: z.string().min(8).max(64) }).strict()),
  'ai.models.setActive': def<void>()(z.object({ id: z.string().max(80) }).strict()),
  'ai.models.remove': def<void>()(z.object({ id: z.string().max(80) }).strict()),
  /** Caption / recognise text of the selected photos now ("Describe on This Mac", "Recognize Text"); runs as a job. */
  'ai.vision.run': def<{ queued: number }>()(z.object({ sel: SelectionSchema, task: VisionTaskSchema }).strict()),
  /** Local caption and recognised text of a photo, newest first (rejected ones omitted). */
  'ai.vision.texts': def<LocalTextDTO[]>()(z.object({ photoId: Id }).strict()),
  'ai.vision.status': def<VisionStatusDTO>()(z.object({}).strict())
}

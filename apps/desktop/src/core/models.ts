import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RpcError } from '@shared/rpc'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { core } from './ctx'
import { log } from '../node/log'

/**
 * Model manager (AI_ARCHITECTURE §7, PRD AI-01). Only commercially licensed open-source weights are listed;
 * every file is pinned by SHA-256. Bundled models ship in resources/models; catalog models download via the
 * NetGateway (resumable, verified) into userData/models/<id>/.
 */

export interface ModelFile {
  name: string
  url?: string
  sha256: string
  bytes: number
}

export interface ModelSpec {
  id: string
  task: 'face_detect' | 'face_embed' | 'image_text_embed'
  name: string
  family: string
  license: string
  licenseUrl: string
  description: string
  dim?: number
  distribution: 'bundled' | 'catalog'
  files: ModelFile[]
}

const HF_SIGLIP = 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main'

export const MODELS: ModelSpec[] = [
  {
    id: 'yunet-2023mar',
    task: 'face_detect',
    name: 'YuNet face detector',
    family: 'yunet',
    license: 'MIT',
    licenseUrl: 'https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE',
    description: 'Fast face detector with 5 landmarks (OpenCV Zoo). Bundled.',
    distribution: 'bundled',
    files: [{ name: 'face_detection_yunet_2023mar.onnx', sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4', bytes: 232589 }]
  },
  {
    id: 'sface-2021dec',
    task: 'face_embed',
    name: 'SFace (fast)',
    family: 'sface',
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/LICENSE',
    description: '128-d face embeddings (OpenCV Zoo). Bundled; gives clusters within minutes.',
    dim: 128,
    distribution: 'bundled',
    files: [{ name: 'face_recognition_sface_2021dec.onnx', sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79', bytes: 38696353 }]
  },
  {
    id: 'auraface-v1',
    task: 'face_embed',
    name: 'AuraFace v1 (high accuracy)',
    family: 'arcface',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/fal/AuraFace-v1',
    description: '512-d ArcFace-compatible embeddings (fal AuraFace, IResNet100). Re-embeds faces in the background for better recognition.',
    dim: 512,
    distribution: 'catalog',
    files: [
      {
        name: 'glintr100.onnx',
        url: 'https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx',
        sha256: 'a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60',
        bytes: 260694151
      }
    ]
  },
  {
    id: 'siglip2-base-224',
    task: 'image_text_embed',
    name: 'SigLIP 2 base (semantic search)',
    family: 'siglip2',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/google/siglip2-base-patch16-224',
    description: 'Multilingual image–text embeddings for natural-language search, find similar, and near-duplicates (int8).',
    dim: 768,
    distribution: 'catalog',
    files: [
      {
        name: 'vision_model_quantized.onnx',
        url: `${HF_SIGLIP}/onnx/vision_model_quantized.onnx`,
        sha256: '5f2b401c1a4fc095702a5d45348e17ad46c4f87064085365b43c6e8eaa5c0070',
        bytes: 94553333
      },
      {
        name: 'text_model_quantized.onnx',
        url: `${HF_SIGLIP}/onnx/text_model_quantized.onnx`,
        sha256: '3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400',
        bytes: 283438275
      },
      {
        name: 'tokenizer.json',
        url: `${HF_SIGLIP}/tokenizer.json`,
        sha256: 'cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322',
        bytes: 34363039
      }
    ]
  }
]

const byId = new Map(MODELS.map((m) => [m.id, m]))
const installing = new Map<string, Promise<void>>()
const progress = new Map<string, { done: number; total: number }>()

export function modelSpec(id: string): ModelSpec {
  const m = byId.get(id)
  if (!m) throw new RpcError('NOT_FOUND', `Unknown model ${id}`)
  return m
}

function fileDir(m: ModelSpec): string {
  return m.distribution === 'bundled' ? join(core.env.resources, 'models') : join(core.env.modelsDir, m.id)
}

/** Absolute path of an installed model file, or null. */
export function modelPath(id: string, file?: string): string | null {
  const m = modelSpec(id)
  const f = file ?? m.files[0].name
  const p = join(fileDir(m), f)
  return existsSync(p) ? p : null
}

export function isInstalled(id: string): boolean {
  const m = modelSpec(id)
  return m.files.every((f) => {
    const p = join(fileDir(m), f.name)
    return existsSync(p) && statSync(p).size === f.bytes
  })
}

export function modelStatus(): ModelStatusDTO[] {
  return MODELS.map((m) => {
    const p = progress.get(m.id)
    return {
      id: m.id,
      task: m.task,
      name: m.name,
      license: m.license,
      licenseUrl: m.licenseUrl,
      description: m.description,
      distribution: m.distribution,
      bytes: m.files.reduce((s, f) => s + f.bytes, 0),
      installed: isInstalled(m.id),
      installing: installing.has(m.id),
      progress: p && p.total ? p.done / p.total : null
    }
  })
}

/** Download + verify all files of a catalog model. Idempotent; concurrent calls share one download. */
export function installModel(id: string): Promise<void> {
  const m = modelSpec(id)
  if (m.distribution === 'bundled' || isInstalled(id)) return Promise.resolve()
  const running = installing.get(id)
  if (running) return running
  const total = m.files.reduce((s, f) => s + f.bytes, 0)
  const p = (async () => {
    mkdirSync(fileDir(m), { recursive: true })
    let base = 0
    for (const f of m.files) {
      const dest = join(fileDir(m), f.name)
      if (existsSync(dest) && statSync(dest).size === f.bytes) {
        base += f.bytes
        continue
      }
      const off = core.main.on<{ url: string; done: number }>('download.progress', (e) => {
        if (e.url !== f.url) return
        progress.set(id, { done: base + e.done, total })
        core.emit('ai.models.progress', { id, done: base + e.done, total })
      })
      try {
        await core.main.call('main.download', { url: f.url, dest, purpose: `model:${id}`, sha256: f.sha256 }, { timeoutMs: 6 * 3600_000 })
      } finally {
        off()
      }
      base += f.bytes
    }
    log.info('model installed', { id })
  })().finally(() => {
    installing.delete(id)
    progress.delete(id)
    core.emit('ai.models.changed', {})
  })
  installing.set(id, p)
  core.emit('ai.models.changed', {})
  return p
}

export function removeModel(id: string): void {
  const m = modelSpec(id)
  if (m.distribution === 'bundled') throw new RpcError('VALIDATION', 'Bundled models cannot be removed')
  rmSync(fileDir(m), { recursive: true, force: true })
  core.emit('ai.models.changed', {})
}

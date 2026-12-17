import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { copyFile, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { ModelFileInstallDTO, ModelStatusDTO, ModelTask } from '@shared/contract/ai'
import { core } from './ctx'
import { setSetting, setting } from './settings'
import { log } from '../node/log'

/**
 * Model manager (AI_ARCHITECTURE §7, PRD AI-01). Only commercially licensed open-source weights are listed;
 * every file is pinned by SHA-256. Bundled models ship in resources/models; catalog models download via the
 * NetGateway (resumable, verified) into userData/models/<id>/, or are copied from a local file / folder (offline
 * install, verified against the same SHA-256). Installed models are mirrored into the catalog's `ai_models` table so
 * outputs can be stamped with the model version (AI-08).
 */

export interface ModelFile {
  name: string
  url?: string
  sha256: string
  bytes: number
}

export interface ModelSpec {
  id: string
  task: ModelTask
  name: string
  /** Release of the pinned weights (recorded with every output as provenance). */
  version: string
  family: string
  license: string
  licenseUrl: string
  description: string
  dim?: number
  distribution: 'bundled' | 'catalog'
  files: ModelFile[]
}

const HF_SIGLIP = 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main'
const HF_FLORENCE = 'https://huggingface.co/onnx-community/Florence-2-base-ft/resolve/main'

export const MODELS: ModelSpec[] = [
  {
    id: 'yunet-2026may',
    task: 'face_detect',
    get name() {
      return t('core.models.names.yunet')
    },
    version: '2026may',
    family: 'yunet',
    license: 'MIT',
    licenseUrl: 'https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE',
    get description() {
      return t('core.models.descriptions.yunet')
    },
    distribution: 'bundled',
    // 2023mar weights re-exported with dynamic H/W: inputs keep the photo's aspect ratio (ai/faces/yunet.ts).
    files: [{ name: 'face_detection_yunet_2026may.onnx', sha256: 'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0', bytes: 229738 }]
  },
  {
    id: 'sface-2021dec',
    task: 'face_embed',
    get name() {
      return t('core.models.names.sface')
    },
    version: '2021dec',
    family: 'sface',
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/LICENSE',
    get description() {
      return t('core.models.descriptions.sface')
    },
    dim: 128,
    distribution: 'bundled',
    files: [{ name: 'face_recognition_sface_2021dec.onnx', sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79', bytes: 38696353 }]
  },
  {
    id: 'auraface-v1',
    task: 'face_embed',
    get name() {
      return t('core.models.names.auraface')
    },
    version: '1.0',
    family: 'arcface',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/fal/AuraFace-v1',
    get description() {
      return t('core.models.descriptions.auraface')
    },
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
    get name() {
      return t('core.models.names.siglip2')
    },
    version: '2025-02 int8',
    family: 'siglip2',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/google/siglip2-base-patch16-224',
    get description() {
      return t('core.models.descriptions.siglip2')
    },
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
  },
  {
    // Mixed precision, chosen on fixture photos: the fp16 vision encoder reads text clearly better than the int8 one
    // ("JOSH CASSADA" vs "HOSI CUSADA"); the int8 text parts lose nothing visible. The fp16 merged decoder does not
    // load in ONNX Runtime 1.31 (subgraph output returned from the outer scope).
    id: 'florence2-base-ft',
    task: 'caption',
    get name() {
      return t('core.models.names.florence2')
    },
    version: '2024-06 fp16/int8',
    family: 'florence2',
    license: 'MIT',
    licenseUrl: 'https://huggingface.co/microsoft/Florence-2-base-ft',
    get description() {
      return t('core.models.descriptions.florence2')
    },
    distribution: 'catalog',
    files: [
      {
        name: 'vision_encoder_fp16.onnx',
        url: `${HF_FLORENCE}/onnx/vision_encoder_fp16.onnx`,
        sha256: 'a7abcd77199c5d0089cf985ede4dd8089acd84f30fb3fb1462d5930345c688b3',
        bytes: 183930536
      },
      {
        name: 'embed_tokens_quantized.onnx',
        url: `${HF_FLORENCE}/onnx/embed_tokens_quantized.onnx`,
        sha256: '6b2258db1c8ee9b160576ccde3cd3814d83a2edaed0dd1c6ca9ff3c38fa62214',
        bytes: 39390433
      },
      {
        name: 'encoder_model_quantized.onnx',
        url: `${HF_FLORENCE}/onnx/encoder_model_quantized.onnx`,
        sha256: 'f4ad7a68f1fb875d3bcf735ea14a7021b7ba7e83baf7cf10289881b4ed6d9b85',
        bytes: 43651493
      },
      {
        name: 'decoder_model_merged_quantized.onnx',
        url: `${HF_FLORENCE}/onnx/decoder_model_merged_quantized.onnx`,
        sha256: 'f22f52f980c33df0efa15932c2f3db6d9d3595ce6387eca938b8cfe23dc4c641',
        bytes: 98177697
      },
      {
        name: 'tokenizer.json',
        url: `${HF_FLORENCE}/tokenizer.json`,
        sha256: 'd69dcdb2323e124ac4f800cb9863ddccea0d7bb11e16125e8df3bd60f2f8aeac',
        bytes: 2297961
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

const fileOk = (m: ModelSpec, f: ModelFile): boolean => {
  const p = join(fileDir(m), f.name)
  return existsSync(p) && statSync(p).size === f.bytes
}

export function isInstalled(id: string): boolean {
  const m = modelSpec(id)
  return m.files.every((f) => fileOk(m, f))
}

/** High-accuracy face embedder; chosen over SFace with `faces.highAccuracy` (faces/state.ts phases it in). */
const HQ_FACE = 'auraface-v1'

/**
 * Model serving a task (AI-01 "active model per task"), null when none is installed. Face recognition is the only
 * task with alternatives: AuraFace when chosen (`faces.highAccuracy`) and installed, otherwise SFace. Other tasks
 * use their single installed catalog model.
 */
export function activeModelId(task: ModelTask): string | null {
  const installed = MODELS.filter((m) => m.task === task && isInstalled(m.id))
  if (task === 'face_embed' && setting('faces.highAccuracy') && installed.some((m) => m.id === HQ_FACE)) return HQ_FACE
  return (installed.find((m) => m.id !== HQ_FACE) ?? installed[0])?.id ?? null
}

/** Catalog version of a model (stored next to its id on every output). */
export const modelVersion = (id: string): string => modelSpec(id).version

/** Makes an installed model the active one for its task. */
export async function setActiveModel(id: string): Promise<void> {
  const m = modelSpec(id)
  if (!isInstalled(id)) throw new RpcError('VALIDATION', t('core.models.installFirst', { name: m.name }))
  const alternatives = MODELS.filter((o) => o.task === m.task && isInstalled(o.id))
  if (alternatives.length < 2) throw new RpcError('VALIDATION', t('core.models.onlyInstalled', { name: m.name }))
  // Only face recognition has alternatives in the catalog (see activeModelId).
  await setSetting('faces.highAccuracy', id === HQ_FACE)
  syncModelRegistry()
  core.emit('ai.models.changed', {})
}

/**
 * Mirrors installed catalog models into `ai_models` (version, active flag) and stamps faces detected before
 * versions were recorded; triggers stamp new faces from this table (migration 0015).
 */
export function syncModelRegistry(): void {
  const up = core.sql.q(
    `INSERT INTO ai_models(id, task, version, family, embed_dim, license_spdx, sha256, install_path, active, installed_at) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET task = excluded.task, version = excluded.version, family = excluded.family, embed_dim = excluded.embed_dim,
       license_spdx = excluded.license_spdx, sha256 = excluded.sha256, install_path = excluded.install_path, active = excluded.active`
  )
  const del = core.sql.q('DELETE FROM ai_models WHERE id = ?')
  const now = Date.now()
  core.sql.tx(() => {
    for (const m of MODELS) {
      if (!isInstalled(m.id)) {
        del.run(m.id)
        continue
      }
      const sha = m.files.map((f) => f.sha256).join(',')
      up.run(m.id, m.task, m.version, m.family, m.dim ?? null, m.license, sha, fileDir(m), activeModelId(m.task) === m.id ? 1 : 0, now)
    }
    core.sql
      .q(
        `UPDATE faces SET detector_version = (SELECT version FROM ai_models WHERE id = faces.detector_id) WHERE detector_version IS NULL AND detector_id IS NOT NULL`
      )
      .run()
    core.sql
      .q(
        `UPDATE faces SET embedder_version = (SELECT version FROM ai_models WHERE id = faces.embedder_id) WHERE embedder_version IS NULL AND embedder_id IS NOT NULL`
      )
      .run()
  })
}

export function modelStatus(): ModelStatusDTO[] {
  return MODELS.map((m) => {
    const p = progress.get(m.id)
    const installed = isInstalled(m.id)
    return {
      id: m.id,
      task: m.task,
      name: m.name,
      version: m.version,
      license: m.license,
      licenseUrl: m.licenseUrl,
      description: m.description,
      distribution: m.distribution,
      bytes: m.files.reduce((s, f) => s + f.bytes, 0),
      files: m.files.map((f) => f.name),
      installed,
      installing: installing.has(m.id),
      progress: p && p.total ? p.done / p.total : null,
      active: installed && activeModelId(m.task) === m.id,
      selectable: installed && MODELS.filter((o) => o.task === m.task && isInstalled(o.id)).length > 1
    }
  })
}

function changed(): void {
  syncModelRegistry()
  core.emit('ai.models.changed', {})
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
    changed()
  })
  installing.set(id, p)
  core.emit('ai.models.changed', {})
  return p
}

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** `name` inside a picked folder: at its top level or in `onnx/` (the Hugging Face repository layout). */
async function findIn(dir: string, name: string): Promise<string | null> {
  for (const p of [join(dir, name), join(dir, 'onnx', name)]) if ((await stat(p).catch(() => null))?.isFile()) return p
  const sub = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const d of sub) {
    if (!d.isDirectory()) continue
    const p = join(dir, d.name, name)
    if ((await stat(p).catch(() => null))?.isFile()) return p
  }
  return null
}

/**
 * Offline install (AI-01): copies a model file — or every file of the model found in a picked folder — into the
 * models directory. Each copy is hashed and must match the catalog SHA-256 before it is moved into place; a wrong
 * file is rejected and nothing of it is kept.
 */
export async function installFromPath(id: string, path: string): Promise<ModelFileInstallDTO> {
  const m = modelSpec(id)
  if (m.distribution === 'bundled') throw new RpcError('VALIDATION', t('core.models.bundled', { name: m.name }))
  if (installing.has(id)) throw new RpcError('CONFLICT', t('core.models.installing', { name: m.name }))
  const st = await stat(path).catch(() => null)
  if (!st) throw new RpcError('VALIDATION', t('core.models.fileGone'))
  const names = m.files.map((f) => f.name).join(', ')
  const sources: [ModelFile, string][] = []
  if (st.isFile()) {
    const f = m.files.find((x) => x.name === basename(path)) ?? (m.files.length === 1 ? m.files[0] : undefined)
    if (!f) throw new RpcError('VALIDATION', t('core.models.notAFileOf', { file: basename(path), name: m.name, files: names }))
    sources.push([f, path])
  } else {
    for (const f of m.files) {
      if (fileOk(m, f)) continue
      const p = await findIn(path, f.name)
      if (p) sources.push([f, p])
    }
    if (!sources.length && !isInstalled(id)) throw new RpcError('VALIDATION', t('core.models.noneIn', { files: names, folder: basename(path) }))
  }
  const p = (async () => {
    mkdirSync(fileDir(m), { recursive: true })
    const done: string[] = []
    for (const [f, src] of sources) {
      const dest = join(fileDir(m), f.name)
      const tmp = `${dest}.partial`
      await copyFile(src, tmp)
      // The copy is what gets verified (the source could change between hashing and copying).
      const ok = (await stat(tmp)).size === f.bytes && (await sha256File(tmp)) === f.sha256
      if (!ok) {
        await unlink(tmp).catch(() => undefined)
        throw new RpcError('VALIDATION', t('core.models.shaMismatch', { file: basename(src), name: f.name }))
      }
      await rename(tmp, dest)
      done.push(f.name)
    }
    log.info('model installed from file', { id, files: done })
    return done
  })()
  installing.set(
    id,
    p.then(
      () => undefined,
      () => undefined
    )
  )
  core.emit('ai.models.changed', {})
  try {
    const installed = await p
    return { installed, missing: m.files.filter((f) => !fileOk(m, f)).map((f) => f.name) }
  } finally {
    installing.delete(id)
    changed()
  }
}

export function removeModel(id: string): void {
  const m = modelSpec(id)
  if (m.distribution === 'bundled') throw new RpcError('VALIDATION', t('core.models.bundledNotRemovable'))
  rmSync(fileDir(m), { recursive: true, force: true })
  changed()
}

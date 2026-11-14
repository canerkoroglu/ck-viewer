import { createBLAKE3 } from 'hash-wasm'
import { createReadStream } from 'node:fs'
import { RpcPeer } from '@shared/rpc'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { procEnv } from '../node/env'
import {
  analysisImage,
  orientBuffer,
  blurOf,
  cleanupTmp,
  cropRegion,
  dHashOf,
  dominantOf,
  encodeTier,
  regionSharpness,
  thumbHashOf,
  writePreview,
  type DecodeInput,
  type RgbImage,
  type ThumbTier
} from './decode'
import { endExiftool, readMetadata, writeSidecar, type MetadataRecord } from './metadata'
import type { WriteTags } from 'exiftool-vendored'
import { exportFile, jpegForUpload } from './fileops'

/**
 * Media utility process: stateless decoders/encoders. Never writes the catalog; Core persists results.
 * Crash-isolated from main/core (libvips, ExifTool, sips, QuickLook).
 */

const env = procEnv()
initLog(env.logsDir, 'media')

export interface RenderResult {
  tiers: ThumbTier[]
  thumbhash: Uint8Array
  dominant: number
  phash: string
  blur: number
  w: number
  h: number
  analysis?: RgbImage
}

async function blake3File(path: string): Promise<string> {
  const h = await createBLAKE3(256)
  h.init()
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer)
  return h.digest('hex')
}

type Box = { x: number; y: number; w: number; h: number }

const handlers = {
  ping: () => 'pong',

  async render(p: { input: DecodeInput; tiers: number[]; wantAnalysis?: boolean }): Promise<RenderResult> {
    const a = await analysisImage(p.input, 1280)
    const [tiers, thumbhash, dominant, phash, blur] = await Promise.all([
      Promise.all(p.tiers.map((t) => encodeTier(a, t))),
      thumbHashOf(a),
      dominantOf(a),
      dHashOf(a),
      blurOf(a)
    ])
    return { tiers, thumbhash, dominant, phash, blur, w: a.w, h: a.h, analysis: p.wantAnalysis ? a : undefined }
  },

  /** Rotate embedded EXIF thumbnails whose IFD0 orientation ≠ 1 (scanner fast path). */
  async orientJpegs(p: { items: { jpeg: Uint8Array; orientation: number }[] }): Promise<(Uint8Array | null)[]> {
    return Promise.all(
      p.items.map(async (it) => {
        try {
          const buf = await orientBuffer(it.jpeg, it.orientation)
          return new Uint8Array(buf)
        } catch {
          return null
        }
      })
    )
  },

  async tier(p: { input: DecodeInput; tier: number }): Promise<ThumbTier> {
    const a = await analysisImage(p.input, Math.max(1280, p.tier))
    return encodeTier(a, p.tier)
  },

  analysis: (p: { input: DecodeInput; maxEdge?: number }): Promise<RgbImage> => analysisImage(p.input, p.maxEdge ?? 1280),

  async metadata(p: { items: { path: string; sidecar: string | null }[] }): Promise<(MetadataRecord | { error: string })[]> {
    return Promise.all(
      p.items.map((it) =>
        readMetadata(it.path, it.sidecar).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }))
      )
    )
  },

  contentHash: (p: { path: string }) => blake3File(p.path),

  preview: (p: { input: DecodeInput; out: string; maxEdge?: number }) => writePreview(p.input, p.out, p.maxEdge ?? 2560),

  async faceCrops(p: { input: DecodeInput; boxes: Box[]; size?: number }): Promise<Uint8Array[]> {
    const a = await analysisImage(p.input, 1600)
    return Promise.all(p.boxes.map((b) => cropRegion(a, b, p.size ?? 192)))
  },

  /** Face-based focus check: Laplacian variance per box (and optional eye boxes). */
  async sharpness(p: { input: DecodeInput; boxes: Box[] }): Promise<number[]> {
    const a = await analysisImage(p.input, 2048)
    return Promise.all(p.boxes.map((b) => regionSharpness(a, b)))
  },

  /** Crops of arbitrary regions from a higher-resolution decode (focus check zoom). */
  async regionCrops(p: { input: DecodeInput; boxes: Box[]; size: number; maxEdge?: number }): Promise<Uint8Array[]> {
    const a = await analysisImage(p.input, p.maxEdge ?? 3000)
    return Promise.all(p.boxes.map((b) => cropRegion(a, b, p.size, 0.05)))
  },

  writeSidecar: (p: { path: string; tags: WriteTags }) => writeSidecar(p.path, p.tags),

  /** Export one photo (copy original or resized JPEG) with metadata options (LIB-10). */
  exportFile,
  /** LLM upload: ≤1024 px JPEG with all metadata stripped (AI_ARCHITECTURE §6.3). */
  jpegForUpload
}

export type MediaHandlers = typeof handlers

const onErr = (m: string, err: unknown) => log.warn(`media.${m} failed`, err)
new RpcPeer(parentEndpoint(), handlers, { onInternalError: onErr, name: 'media<-main' })
onPortHandoff((h, port) => {
  if (h.name === 'core') new RpcPeer(portEndpoint(port), handlers, { onInternalError: onErr, name: 'media<-core' })
})

process.on('exit', () => cleanupTmp())
process.parentPort.on('message', (e) => {
  if (e.data && typeof e.data === 'object' && 'ctl' in e.data && e.data.ctl === 'shutdown') {
    void endExiftool().finally(() => {
      cleanupTmp()
      process.exit(0)
    })
  }
})
log.info('media process ready')

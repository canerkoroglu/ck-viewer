import { createBLAKE3 } from 'hash-wasm'
import { createReadStream } from 'node:fs'
import { RpcPeer, type HandlerCtx } from '@shared/rpc'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { installCrashHandlers } from '../node/crash'
import { procEnv } from '../node/env'
import { setLocale, t } from '@shared/i18n'
import {
  analysisImage,
  analysisWithInfo,
  orientBuffer,
  blurOf,
  decodeRgb,
  cropRegion,
  dHashOf,
  dominantOf,
  encodeTier,
  regionSharpness,
  thumbHashOf,
  writeFull,
  writePreview,
  type DecodeInput,
  type MediaInfo,
  type RgbImage,
  type ThumbTier,
  type ViewerJpeg
} from './decode'
import { closeImageio, HelperError, imageio, type HelperTranscode, type HelperVideo } from './imageio'
import { closeWic } from './wic'
import { endExiftool, readMetadata, readMetadataGroups, writeSidecar, type MetadataRecord } from './metadata'
import type { WriteTags } from 'exiftool-vendored'
import { exportFile, jpegForUpload } from './fileops'
import { cleanupTmp } from './sources'
import { exposureOf, type Exposure } from '@shared/exposure'
import { shotMeasure, type ShotMeasure } from './shot'

/**
 * Media utility process: stateless decoders/encoders. Never writes the catalog; Core persists results.
 * Crash-isolated from main/core (libvips, ExifTool, the ck-imageio helper; sips/QuickLook only as fallbacks).
 */

const env = procEnv()
setLocale(process.env.CK_LOCALE)
initLog(env.logsDir, 'media')
// Stateless: exit(1) on anything unhandled and let the supervisor restart us (the exit hook below removes temp files).
installCrashHandlers()

export interface RenderResult {
  tiers: ThumbTier[]
  thumbhash: Uint8Array
  dominant: number
  phash: string
  blur: number
  /** Under/over-exposure severities from the luminance histogram (AI-03). */
  exposure: Exposure
  w: number
  h: number
  /** Decoder provenance + full-resolution size + video facts (stored on the photo by Core). */
  info: MediaInfo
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
    const { a, info } = await analysisWithInfo(p.input, 1280)
    const [tiers, thumbhash, dominant, phash, blur] = await Promise.all([
      Promise.all(p.tiers.map((tier) => encodeTier(a, tier))),
      thumbHashOf(a),
      dominantOf(a),
      dHashOf(a),
      blurOf(a)
    ])
    return {
      tiers,
      thumbhash,
      dominant,
      phash,
      blur,
      exposure: exposureOf(a.data, a.w, a.h, 3),
      w: a.w,
      h: a.h,
      info,
      analysis: p.wantAnalysis ? a : undefined
    }
  },

  /** Exposure of an already rendered thumbnail (backfill for photos rendered before exposure was measured). */
  async exposureOfThumb(p: { data: Uint8Array }): Promise<Exposure> {
    const px = await decodeRgb(p.data)
    return exposureOf(px.data, px.w, px.h, 3)
  },

  /** Full-resolution viewer JPEG (ck://full): RAW via the sensor decode, capped at 16384 px. */
  full: (p: { input: DecodeInput; out: string }): Promise<ViewerJpeg> => writeFull(p.input, p.out),

  /** Video facts without a poster (Live Photo motion parts): codec, duration, Chromium playability. */
  async probeVideo(p: { path: string }): Promise<HelperVideo | null> {
    const h = imageio()
    if (!h) return null
    try {
      return await h.video({ path: p.path })
    } catch (err) {
      if (err instanceof HelperError && err.code === 'unsupported') return null
      throw err
    }
  },

  /**
   * H.264/AAC MP4 proxy for videos Chromium can't play. Progress goes to Core as `media.transcode.progress`
   * events ({key, progress 0–1}); cancelling the RPC cancels the export.
   */
  async transcode(p: { path: string; out: string; key: string }, ctx: HandlerCtx): Promise<HelperTranscode> {
    const h = imageio()
    if (!h) throw new Error(t('media.errors.videoNeedsHelper'))
    return h.transcode({ path: p.path, out: p.out }, (progress) => corePeer?.emit('media.transcode.progress', { key: p.key, progress }), ctx.signal)
  },

  /** Apple ContentIdentifier of Live Photo stills / motion files (null when absent or no helper). */
  async liveIds(p: { paths: string[] }): Promise<(string | null)[]> {
    const h = imageio()
    if (!h) return p.paths.map(() => null)
    return (await h.liveIds(p.paths)).ids
  },

  /** Rotate embedded EXIF thumbnails whose IFD0 orientation ≠ 1 (scanner fast path). */
  async orientJpegs(p: { items: { jpeg: Uint8Array; orientation: number }[] }): Promise<(Uint8Array | null)[]> {
    return Promise.all(
      p.items.map(async (it) => {
        try {
          const buf = await orientBuffer(it.jpeg, it.orientation)
          return new Uint8Array(buf)
        } catch {
          return null // undecodable embedded thumbnail: no instant tile; the thumb task renders from the original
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
      p.items.map((it) => readMetadata(it.path, it.sidecar).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) })))
    )
  },

  /** "All Metadata" dump grouped by ExifTool group (META-03), read on demand. */
  metadataGroups: (p: { path: string; sidecar: string | null }) => readMetadataGroups(p.path, p.sidecar),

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

  /** Burst best-shot measures of an analysis image: region sharpness, motion anisotropy, Vision faces (shot_signals). */
  shotSignals: (p: { img: RgbImage }): Promise<ShotMeasure> => shotMeasure(p.img),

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
/** Core's peer: receives `media.transcode.progress` events. */
let corePeer: RpcPeer | null = null
// oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
new RpcPeer(parentEndpoint(), handlers, { onInternalError: onErr, name: 'media<-main' })
onPortHandoff((h, port) => {
  if (h.name === 'core') corePeer = new RpcPeer(portEndpoint(port), handlers, { onInternalError: onErr, name: 'media<-core' })
})

process.on('exit', () => {
  closeImageio()
  closeWic()
  cleanupTmp()
})

process.parentPort.on('message', (e) => {
  if (e.data && typeof e.data === 'object' && 'ctl' in e.data && e.data.ctl === 'shutdown') {
    void endExiftool().finally(() => {
      closeImageio()
      closeWic()
      cleanupTmp()
      process.exit(0)
    })
  }
})
log.info('media process ready')

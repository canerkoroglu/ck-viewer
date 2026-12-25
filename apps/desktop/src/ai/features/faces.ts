import { setImmediate as yieldNow } from 'node:timers/promises'
import { RpcError, type Handler } from '@shared/rpc'
import { ai } from '../ctx'
import { floatData, ort, session, type Session } from '../ort'
import { log } from '../../node/log'
import { detectFaces, iou, type Detection, type RgbImage, type YunetOutputs } from '../faces/yunet'
import { alignFace, flipRgb } from '../faces/align'
import { EMBEDDERS, faceQuality, heuristicLandmarks, l2normalize, toTensor, type FaceQuality } from '../faces/embed'
import { FaceStore } from '../faces/store'
import { clusterFaces, computePrototypes, incrementalCluster, matchFaces, personPairs, type Candidate, type ClusterInput } from '../faces/cluster'

/**
 * AI handlers for faces (called by Core over MessagePort): detection, alignment + embedding, prototypes, matching,
 * clustering, and the encrypted vector store. Boxes and landmarks cross the boundary normalised to the oriented
 * analysis image (0–1, top-left origin).
 */

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface DetectedFace extends Box {
  score: number
  /** 10 normalised numbers (5 landmarks). */
  kps: number[]
}

export interface EmbedFaceIn {
  id: number
  box: Box
  kps: number[] | null
  score: number | null
}

export interface EmbedFaceOut {
  id: number
  kps: number[]
  landmarks: 'detector' | 'refined' | 'heuristic'
  quality: number
  sharpness: number
  eyesSharpness: number | null
  eyes: Box[]
  iod: number
  yaw: number
}

let store: FaceStore
let keyPromise: Promise<Uint8Array | null> | null = null

function vectorKey(): Promise<Uint8Array | null> {
  keyPromise ??= ai.main
    .call<Uint8Array | null>('main.vectorKey')
    .then((k) => (k && k.byteLength === 32 ? new Uint8Array(k) : null))
    .catch((err: unknown) => {
      log.warn('vector key unavailable', String(err))
      keyPromise = null
      return null
    })
  return keyPromise
}

// Small LRU of analysis images by photo so detect → embed sends the pixels once.
const images = new Map<number, RgbImage>()
function rememberImage(photoId: number, img: RgbImage): void {
  images.delete(photoId)
  images.set(photoId, img)
  while (images.size > 4) images.delete(images.keys().next().value!)
}

async function yunetRunner(path: string): Promise<(input: Float32Array, width: number, height: number) => Promise<YunetOutputs>> {
  const s = await session(path, { cpuOnly: true })
  return async (input, width, height) => {
    const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, height, width]) })
    const out: YunetOutputs = {}
    for (const k of s.outputNames) out[k] = floatData(r[k])
    return out
  }
}

function fixedBatch(s: Session): boolean {
  const meta = s.inputMetadata[0]
  return !!meta && 'shape' in meta && meta.isTensor && typeof meta.shape[0] === 'number' && meta.shape[0] === 1
}

async function embedCrops(modelId: string, path: string, crops: Uint8Array[]): Promise<Float32Array[]> {
  const spec = EMBEDDERS[modelId]
  if (!spec) throw new RpcError('VALIDATION', `unknown embedder ${modelId}`)
  const s = await session(path)
  const out: Float32Array[] = []
  const batch = fixedBatch(s) ? 1 : 16
  for (let i = 0; i < crops.length; i += batch) {
    const part = crops.slice(i, i + batch)
    const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', toTensor(spec, part), [part.length, 3, spec.size, spec.size]) })
    const data = floatData(r[s.outputNames[0]])
    const dim = data.length / part.length
    for (let k = 0; k < part.length; k++) out.push(l2normalize(new Float32Array(data.subarray(k * dim, (k + 1) * dim))))
  }
  return out
}

const toPx = (b: Box, img: RgbImage): Box => ({ x: b.x * img.w, y: b.y * img.h, w: b.w * img.w, h: b.h * img.h })
const kpsToPx = (k: number[], img: RgbImage) => k.map((v, i) => (i % 2 === 0 ? v * img.w : v * img.h))
const kpsToNorm = (k: number[], img: RgbImage) => k.map((v, i) => (i % 2 === 0 ? v / img.w : v / img.h))

/** Landmarks for a box that has none: YuNet on the enlarged crop, else the template heuristic. */
async function landmarksFor(
  img: RgbImage,
  box: Box,
  detector: string,
  threshold: number
): Promise<{ kps: number[]; how: 'refined' | 'heuristic'; score: number | null }> {
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const side = Math.max(box.w, box.h) * 1.8
  const x0 = Math.max(0, Math.round(cx - side / 2))
  const y0 = Math.max(0, Math.round(cy - side / 2))
  const x1 = Math.min(img.w, Math.round(cx + side / 2))
  const y1 = Math.min(img.h, Math.round(cy + side / 2))
  if (x1 - x0 >= 16 && y1 - y0 >= 16) {
    const cw = x1 - x0
    const crop = new Uint8Array(cw * (y1 - y0) * 3)
    for (let y = y0; y < y1; y++) crop.set(img.data.subarray((y * img.w + x0) * 3, (y * img.w + x1) * 3), (y - y0) * cw * 3)
    const run = await yunetRunner(detector)
    const dets = await detectFaces({ w: cw, h: y1 - y0, data: crop }, run, { scoreThreshold: Math.min(threshold, 0.5), tiles: false })
    let best: Detection | null = null
    let bestIou = 0.25
    for (const d of dets) {
      const shifted = { x: d.x + x0, y: d.y + y0, w: d.w, h: d.h }
      const o = iou(shifted, box)
      if (o > bestIou) {
        bestIou = o
        best = d
      }
    }
    if (best) return { kps: best.kps.map((v, i) => v + (i % 2 === 0 ? x0 : y0)), how: 'refined', score: best.score }
  }
  return { kps: heuristicLandmarks(box), how: 'heuristic', score: null }
}

export const handlers: Record<string, Handler> = {
  async 'faces.detect'(p: { photoId?: number; img: RgbImage; detector: string; scoreThreshold: number }): Promise<DetectedFace[]> {
    if (p.photoId) rememberImage(p.photoId, p.img)
    const dets = await detectFaces(p.img, await yunetRunner(p.detector), { scoreThreshold: p.scoreThreshold })
    return dets.map((d) => ({
      x: d.x / p.img.w,
      y: d.y / p.img.h,
      w: d.w / p.img.w,
      h: d.h / p.img.h,
      score: d.score,
      kps: kpsToNorm(d.kps, p.img)
    }))
  },

  /**
   * Align, score quality/focus, embed with every listed model, and store vectors under the catalog face ids.
   * `img` may be omitted when the same photo was just sent to faces.detect.
   */
  async 'faces.embed'(p: {
    photoId: number
    img?: RgbImage
    faces: EmbedFaceIn[]
    models: { id: string; path: string }[]
    detector: string
    scoreThreshold: number
    encrypt: boolean
    flip?: boolean
  }): Promise<EmbedFaceOut[]> {
    const img = p.img ?? images.get(p.photoId)
    if (!img) throw new RpcError('UNAVAILABLE', 'NEED_IMAGE')
    if (p.img) rememberImage(p.photoId, p.img)
    const prepared: { f: EmbedFaceIn; kps: number[]; how: EmbedFaceOut['landmarks']; q: FaceQuality }[] = []
    for (const f of p.faces) {
      const box = toPx(f.box, img)
      let kps: number[]
      let how: EmbedFaceOut['landmarks'] = 'detector'
      let score = f.score
      if (f.kps) kps = kpsToPx(f.kps, img)
      else {
        const r = await landmarksFor(img, box, p.detector, p.scoreThreshold)
        kps = r.kps
        how = r.how
        score = r.score ?? 0.5
      }
      const q = faceQuality(img, box, kps, score ?? 0.5)
      // Heuristic landmarks embed less reliably: keep them out of prototypes/seeds via lower quality.
      if (how === 'heuristic') q.quality *= 0.5
      prepared.push({ f, kps, how, q })
    }
    for (const m of p.models) {
      const spec = EMBEDDERS[m.id]
      if (!spec || !prepared.length) continue
      const crops = prepared.map((x) => alignFace(img, x.kps, spec.size))
      let vecs = await embedCrops(m.id, m.path, crops)
      if (p.flip) {
        const flipped = await embedCrops(
          m.id,
          m.path,
          crops.map((c) => flipRgb(c, spec.size))
        )
        vecs = vecs.map((v, i) => l2normalize(v.map((x, k) => x + flipped[i][k])))
      }
      await store.putFaces(
        m.id,
        prepared.map((x, i) => ({ faceId: x.f.id, vec: vecs[i] })),
        p.encrypt
      )
    }
    return prepared.map((x) => ({
      id: x.f.id,
      kps: kpsToNorm(x.kps, img),
      landmarks: x.how,
      quality: x.q.quality,
      sharpness: x.q.sharpness,
      eyesSharpness: x.q.eyesSharpness,
      eyes: x.q.eyes,
      iod: x.q.iod,
      yaw: x.q.yaw
    }))
  },

  'faces.missing': (p: { model: string; faceIds: number[] }): number[] => store.missing(p.model, p.faceIds),

  'faces.delete'(p: { faceIds: number[] }): void {
    store.deleteFaces(p.faceIds)
  },

  /** Recompute prototypes for the listed people (empty faceIds → prototypes removed). */
  async 'faces.prototypes'(p: { model: string; persons: { personId: number; faceIds: number[] }[]; encrypt: boolean }): Promise<number> {
    let n = 0
    for (const person of p.persons) {
      const vecs = [...(await store.getFaces(p.model, person.faceIds)).values()]
      await store.setPrototypes(p.model, person.personId, computePrototypes(vecs), p.encrypt)
      n++
      if (n % 20 === 0) await yieldNow()
    }
    return n
  },

  'faces.deletePrototypes'(p: { personIds: number[] }): void {
    store.deletePrototypes(p.personIds)
  },

  /** Top candidates per face against all person prototypes of the model. */
  async 'faces.match'(p: { model: string; faceIds: number[]; topK?: number }): Promise<{ faceId: number; cands: Candidate[] }[]> {
    const protos = await store.prototypes(p.model)
    const out: { faceId: number; cands: Candidate[] }[] = []
    for (let i = 0; i < p.faceIds.length; i += 2000) {
      const vecs = await store.getFaces(p.model, p.faceIds.slice(i, i + 2000))
      const cands = matchFaces([...vecs.values()], protos, p.topK ?? 5)
      ;[...vecs.keys()].forEach((faceId, k) => out.push({ faceId, cands: cands[k] }))
      await yieldNow()
    }
    return out.sort((a, b) => a.faceId - b.faceId)
  },

  /** People whose prototypes are close (merge suggestions): [a, b, score], a < b, best first. */
  async 'faces.personPairs'(p: { model: string; minScore: number }): Promise<[number, number, number][]> {
    return personPairs(await store.prototypes(p.model), p.minScore, yieldNow)
  },

  async 'faces.cluster'(p: { model: string; faceIds: number[]; photos: number[]; t: number; minFaces: number }): Promise<number[][]> {
    const vecs = await store.getFaces(p.model, p.faceIds)
    const ids: number[] = []
    const photos: number[] = []
    const list: Float32Array[] = []
    p.faceIds.forEach((id, i) => {
      const v = vecs.get(id)
      if (!v) return
      ids.push(id)
      photos.push(p.photos[i])
      list.push(v)
    })
    return clusterFaces({ ids, photos, vecs: list }, p.t, p.minFaces, 30, yieldNow)
  },

  async 'faces.incremental'(p: {
    model: string
    pool: { ids: number[]; photos: number[]; labels: number[] }
    fresh: { ids: number[]; photos: number[] }
    t: number
    minFaces: number
  }): Promise<[number, number][]> {
    const pv = await store.getFaces(p.model, p.pool.ids)
    const fv = await store.getFaces(p.model, p.fresh.ids)
    const pool: ClusterInput & { labels: number[] } = { ids: [], photos: [], labels: [], vecs: [] }
    p.pool.ids.forEach((id, i) => {
      const v = pv.get(id)
      if (!v) return
      pool.ids.push(id)
      pool.photos.push(p.pool.photos[i])
      pool.labels.push(p.pool.labels[i])
      pool.vecs.push(v)
    })
    const fresh: ClusterInput = { ids: [], photos: [], vecs: [] }
    p.fresh.ids.forEach((id, i) => {
      const v = fv.get(id)
      if (!v) return
      fresh.ids.push(id)
      fresh.photos.push(p.fresh.photos[i])
      fresh.vecs.push(v)
    })
    return [...incrementalCluster(pool, fresh, p.t, p.minFaces).assign.entries()]
  },

  'faces.prune'(p: { faceIds: number[]; personIds: number[] }): { faces: number; prototypes: number } {
    return store.prune(new Set(p.faceIds), new Set(p.personIds))
  },

  /** Re-seal or open every stored face vector (encryption toggle). */
  'faces.convert': (p: { encrypt: boolean }): Promise<number> => store.convertAll(p.encrypt, yieldNow),

  /** `probeKey` false: report without touching the Keychain (no macOS prompt unless encryption is actually in use). */
  /** `foreignKey`: encrypted vectors sealed under another Mac's key (only tested with `probeKey`). */
  async 'faces.stats'(p: {
    probeKey?: boolean
  }): Promise<{ keyAvailable: boolean; foreignKey: boolean; models: { model: string; total: number; encrypted: number }[] }> {
    const keyAvailable = p?.probeKey ? !!(await vectorKey()) : false
    // Without a key (Keychain denied) nothing can be opened; that is reported as keyAvailable = false instead.
    const foreignKey = keyAvailable ? (await store.foreignKey()) === true : false
    return { keyAvailable, foreignKey, models: store.counts() }
  },

  /** Drop vectors this Mac's key can't open (portable catalog from another Mac); returns their face ids. */
  'faces.dropUnreadable': (): Promise<number[]> => store.dropUnreadable(yieldNow),

  /** Delete all face vectors and compact vectors.sqlite (secure delete, VACUUM, WAL truncate). */
  'faces.clear'(): void {
    const db = ai.vectors
    db.pragma('secure_delete = ON')
    store.clearAll()
    images.clear()
    db.exec('VACUUM')
    db.pragma('wal_checkpoint(TRUNCATE)')
  }
}

export function init(): void {
  // Some bundled models carry initializers as graph inputs; ORT warns per tensor at session creation.
  ort.env.logLevel = 'error'
  store = new FaceStore(ai.vectors, vectorKey)
}

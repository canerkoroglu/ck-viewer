/**
 * YuNet face detector, 2026may export (OpenCV Zoo, MIT): the 2023mar weights with dynamic H/W, so the input keeps the
 * image's aspect ratio (long edge 640, each side rounded up to a multiple of 32) instead of a padded 640×640 square:
 * same detections, about a third less work on a 3:2 photo. BGR float input (0–255, no mean/scale), 12 outputs
 * cls/obj/bbox/kps for strides 8/16/32. Decoding follows OpenCV FaceDetectorYN (face_detect.cpp).
 * Pure functions here; the ONNX session is supplied by the caller.
 */

export interface RgbImage {
  w: number
  h: number
  data: Uint8Array
}

/** Detection in source-image pixels: box + 5 landmarks (right eye, left eye, nose, right mouth, left mouth as seen in the image: image-left first). */
export interface Detection {
  x: number
  y: number
  w: number
  h: number
  score: number
  /** 10 numbers: x0,y0,…,x4,y4 */
  kps: number[]
}

/** Long edge of the model input. */
export const YUNET_SIZE = 640
const STRIDES = [8, 16, 32] as const
/** Input sides must be multiples of the largest stride. */
const ALIGN = 32

export interface Letterbox {
  tensor: Float32Array
  /** Input width and height (multiples of 32, ≤ YUNET_SIZE). */
  width: number
  height: number
  /** source px = model px / scale + offset */
  scale: number
  offX: number
  offY: number
}

/**
 * Crop (sx, sy, sw, sh) of the RGB image → BGR CHW float tensor with its long edge at 640, each side padded
 * bottom/right with 0 up to a multiple of 32 (the model was trained on padded inputs; OpenCV pads the same way).
 */
export function letterbox(img: RgbImage, sx = 0, sy = 0, sw = img.w, sh = img.h): Letterbox {
  const S = YUNET_SIZE
  const scale = Math.min(S / sw, S / sh)
  const tw = Math.max(1, Math.min(S, Math.round(sw * scale)))
  const th = Math.max(1, Math.min(S, Math.round(sh * scale)))
  const W = Math.min(S, Math.ceil(tw / ALIGN) * ALIGN)
  const H = Math.min(S, Math.ceil(th / ALIGN) * ALIGN)
  const t = new Float32Array(3 * W * H)
  const plane = W * H
  const src = img.data
  const inv = 1 / scale
  // Area-averaging when shrinking by ≥ 2× (keeps small faces crisp), bilinear otherwise.
  const box = inv >= 2 ? Math.floor(inv) : 1
  const stride = img.w * 3
  // Per output column: byte offsets of the first and second source column, and the weight of the second.
  const c0 = new Int32Array(tw)
  const c1 = new Int32Array(tw)
  const wx = new Float64Array(tw)
  for (let x = 0; x < tw; x++) {
    const fx = sx + (x + 0.5) * inv - 0.5
    const x0 = box > 1 ? Math.max(0, Math.min(img.w - box, Math.round(fx - box / 2 + 0.5))) : Math.max(0, Math.min(img.w - 1, Math.floor(fx)))
    c0[x] = x0 * 3
    c1[x] = Math.min(img.w - 1, x0 + 1) * 3
    wx[x] = Math.max(0, Math.min(1, fx - x0))
  }
  const n = box * box
  for (let y = 0; y < th; y++) {
    const fy = sy + (y + 0.5) * inv - 0.5
    let i = y * W
    if (box > 1) {
      const top = Math.max(0, Math.min(img.h - box, Math.round(fy - box / 2 + 0.5))) * stride
      for (let x = 0; x < tw; x++, i++) {
        let r = 0
        let g = 0
        let b = 0
        for (let yy = 0, line = top + c0[x]; yy < box; yy++, line += stride) {
          for (let o = line, end = line + box * 3; o < end; o += 3) {
            r += src[o]
            g += src[o + 1]
            b += src[o + 2]
          }
        }
        t[i] = b / n
        t[plane + i] = g / n
        t[2 * plane + i] = r / n
      }
      continue
    }
    const y0 = Math.max(0, Math.min(img.h - 1, Math.floor(fy)))
    const r0 = y0 * stride
    const r1 = Math.min(img.h - 1, y0 + 1) * stride
    const ay = Math.max(0, Math.min(1, fy - y0))
    for (let x = 0; x < tw; x++, i++) {
      const ax = wx[x]
      const o00 = r0 + c0[x]
      const o01 = r0 + c1[x]
      const o10 = r1 + c0[x]
      const o11 = r1 + c1[x]
      const w00 = (1 - ax) * (1 - ay)
      const w01 = ax * (1 - ay)
      const w10 = (1 - ax) * ay
      const w11 = ax * ay
      t[i] = src[o00 + 2] * w00 + src[o01 + 2] * w01 + src[o10 + 2] * w10 + src[o11 + 2] * w11
      t[plane + i] = src[o00 + 1] * w00 + src[o01 + 1] * w01 + src[o10 + 1] * w10 + src[o11 + 1] * w11
      t[2 * plane + i] = src[o00] * w00 + src[o01] * w01 + src[o10] * w10 + src[o11] * w11
    }
  }
  return { tensor: t, width: W, height: H, scale, offX: sx, offY: sy }
}

/** Raw model outputs by name (cls_8 … kps_32). */
export type YunetOutputs = Record<string, Float32Array>

export function decode(out: YunetOutputs, lb: Pick<Letterbox, 'width' | 'height' | 'scale' | 'offX' | 'offY'>, scoreThreshold: number): Detection[] {
  const res: Detection[] = []
  const inv = 1 / lb.scale
  for (const s of STRIDES) {
    const cls = out[`cls_${s}`]
    const obj = out[`obj_${s}`]
    const bbox = out[`bbox_${s}`]
    const kps = out[`kps_${s}`]
    if (!cls || !obj || !bbox || !kps) throw new Error(`YuNet output for stride ${s} missing`)
    const cols = lb.width / s
    const rows = lb.height / s
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        const cs = Math.min(1, Math.max(0, cls[idx]))
        const os = Math.min(1, Math.max(0, obj[idx]))
        const score = Math.sqrt(cs * os)
        if (score < scoreThreshold) continue
        const cx = (c + bbox[idx * 4]) * s
        const cy = (r + bbox[idx * 4 + 1]) * s
        const w = Math.exp(bbox[idx * 4 + 2]) * s
        const h = Math.exp(bbox[idx * 4 + 3]) * s
        const k: number[] = new Array(10)
        for (let n = 0; n < 5; n++) {
          k[2 * n] = (kps[idx * 10 + 2 * n] + c) * s * inv + lb.offX
          k[2 * n + 1] = (kps[idx * 10 + 2 * n + 1] + r) * s * inv + lb.offY
        }
        res.push({ x: (cx - w / 2) * inv + lb.offX, y: (cy - h / 2) * inv + lb.offY, w: w * inv, h: h * inv, score, kps: k })
      }
    }
  }
  return res
}

export function iou(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const u = a.w * a.h + b.w * b.h - inter
  return u > 0 ? inter / u : 0
}

/** Greedy NMS by score (ties broken by position for determinism). */
export function nms(dets: Detection[], threshold = 0.4): Detection[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y)
  const keep: Detection[] = []
  for (const d of sorted) if (keep.every((k) => iou(k, d) <= threshold)) keep.push(d)
  return keep
}

export interface DetectOptions {
  scoreThreshold: number
  nmsThreshold?: number
  /** Allow the 2×2 tiled second pass for group photos / small faces. */
  tiles?: boolean
}

export type RunYunet = (input: Float32Array, width: number, height: number) => Promise<YunetOutputs>

/**
 * Pass 1 on the whole image at 640; tiled 2×2 pass (15% overlap) when pass 1 suggests a group shot or tiny faces
 * and the image has enough resolution for tiling to help (AI_ARCHITECTURE §3.1). Results in source pixels.
 */
export async function detectFaces(img: RgbImage, run: RunYunet, opts: DetectOptions): Promise<Detection[]> {
  const lb = letterbox(img)
  let dets = decode(await run(lb.tensor, lb.width, lb.height), lb, opts.scoreThreshold)
  dets = nms(dets, opts.nmsThreshold ?? 0.4)
  const long = Math.max(img.w, img.h)
  const smallFace = dets.some((d) => d.w * lb.scale < 24)
  if ((opts.tiles ?? true) && long >= YUNET_SIZE * 1.6 && (dets.length >= 3 || smallFace)) {
    const tw = Math.round(img.w * 0.575)
    const th = Math.round(img.h * 0.575)
    const all = [...dets]
    for (const [tx, ty] of [
      [0, 0],
      [img.w - tw, 0],
      [0, img.h - th],
      [img.w - tw, img.h - th]
    ]) {
      const t = letterbox(img, tx, ty, tw, th)
      for (const d of decode(await run(t.tensor, t.width, t.height), t, opts.scoreThreshold)) {
        // Drop detections cut by an inner tile edge; the neighbouring tile or pass 1 sees them whole.
        const m = 2
        const cut =
          (d.x < tx + m && tx > 0) || (d.y < ty + m && ty > 0) || (d.x + d.w > tx + tw - m && tx + tw < img.w) || (d.y + d.h > ty + th - m && ty + th < img.h)
        if (!cut) all.push(d)
      }
    }
    dets = nms(all, opts.nmsThreshold ?? 0.4)
  }
  return dets
    .map((d) => clampDet(d, img.w, img.h))
    .filter((d) => d.w >= 6 && d.h >= 6)
    .sort((a, b) => a.x - b.x || a.y - b.y)
}

function clampDet(d: Detection, W: number, H: number): Detection {
  const x = Math.max(0, d.x)
  const y = Math.max(0, d.y)
  return { ...d, x, y, w: Math.min(W, d.x + d.w) - x, h: Math.min(H, d.y + d.h) - y }
}

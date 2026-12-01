import { thumbHashToDataURL } from 'thumbhash'

/** ck:// URL helpers and ThumbHash placeholder decoding (cached). */

const hashCache = new Map<string, string>()
export function thumbHashUrl(b64: string | null): string | null {
  if (!b64) return null
  let url = hashCache.get(b64)
  if (!url) {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    url = thumbHashToDataURL(bytes)
    hashCache.set(b64, url)
    if (hashCache.size > 4000) hashCache.delete(hashCache.keys().next().value!)
  }
  return url
}

export function tierFor(cssPx: number): number {
  const px = cssPx * (window.devicePixelRatio || 1)
  if (px <= 170) return 160
  if (px <= 340) return 320
  return 640
}

export const thumbUrl = (id: number, tier: number, v: number) => `ck://thumb/${id}/${tier}?v=${v}`
export const originalUrl = (id: number) => `ck://original/${id}`
/** `v` (thumb_rev) changes whenever the photo is re-rendered (e.g. rotated), so cached pixels are not reused. */
export const previewUrl = (id: number, v?: number) => (v === undefined ? `ck://preview/${id}` : `ck://preview/${id}?v=${v}`)
export const faceUrl = (faceId: number, size = 192) => `ck://face/${faceId}?s=${size}`
export const regionUrl = (id: number, b: { x: number; y: number; w: number; h: number }, size = 256) =>
  `ck://region/${id}?x=${b.x.toFixed(4)}&y=${b.y.toFixed(4)}&w=${b.w.toFixed(4)}&h=${b.h.toFixed(4)}&s=${size}`

export const rgbHex = (rgb: number | null) => (rgb === null ? undefined : `#${rgb.toString(16).padStart(6, '0')}`)

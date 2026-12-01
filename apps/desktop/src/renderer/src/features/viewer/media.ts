import { useEffect, useState } from 'react'
import type { PhotoDetailDTO, ProxyStatusDTO } from '@shared/types'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { useResetOnChange } from './hooks'
import { originalUrl, previewUrl, thumbUrl } from '../../lib/thumb'

/**
 * Media sources for previews and the viewer (media slice: ck://full, ck://live, ck://media):
 * which URL shows a photo at fit / at full resolution, and the proxy-transcode state of videos and Live Photos.
 */

export const fullResUrl = (id: number, v?: number) => (v === undefined ? `ck://full/${id}` : `ck://full/${id}?v=${v}`)
export const liveUrl = (id: number) => `ck://live/${id}`
export const mediaUrl = (id: number) => `ck://media/${id}`

type DetailLike = Pick<PhotoDetailDTO, 'id' | 'nativeViewable' | 'off' | 'tv'> & Partial<Pick<PhotoDetailDTO, 'fullRes'>>

/** Display source at fit size: the original for browser-native formats, else the cached preview. */
export function fitUrl(d: DetailLike): string {
  if (d.off) return thumbUrl(d.id, 640, d.tv)
  return d.nativeViewable ? originalUrl(d.id) : previewUrl(d.id, d.tv)
}

/**
 * Full-resolution source for zoom > fit / loupe, or null when the fit source already is the best available
 * (native originals, or formats where only the embedded preview can be decoded).
 */
export function hiResUrl(d: DetailLike): string | null {
  if (d.off || d.nativeViewable) return null
  if (d.fullRes === 'full') return fullResUrl(d.id, d.tv)
  return d.fullRes === 'original' ? originalUrl(d.id) : null
}

/** Video element source; null = cannot play here. */
export function videoUrl(d: Pick<PhotoDetailDTO, 'id' | 'off'> & Partial<Pick<PhotoDetailDTO, 'playable'>>): string | null {
  if (d.off) return null
  if (d.playable == null) return originalUrl(d.id)
  return d.playable === 'unsupported' ? null : mediaUrl(d.id)
}

export interface Playable {
  state: ProxyStatusDTO['state'] | 'checking'
  progress: number | null
  error: string | null
  /** The stream can be loaded now. */
  ready: boolean
}

const IDLE: Playable = { state: 'idle', progress: null, error: null, ready: false }

/**
 * Proxy status for a video (`part: 'media'`) or Live Photo motion (`'live'`), starting the transcode when needed
 * and following `media.proxy.progress`. `enabled=false` skips the check (native playback or not requested yet).
 */
export function usePlayable(id: number | null, part: 'media' | 'live', enabled: boolean): Playable {
  const initial = (): Playable => (id === null || !enabled ? IDLE : { ...IDLE, state: 'checking' })
  const [st, setSt] = useState<Playable>(initial)
  // A new request starts from "checking" (or idle when disabled) until its first status arrives.
  useResetOnChange(`${id}:${part}:${enabled}`, () => setSt(initial()))
  useEffect(() => {
    if (id === null || !enabled) return
    let live = true
    const apply = (s: { state: ProxyStatusDTO['state']; progress: number | null; error: string | null }) =>
      live && setSt({ state: s.state, progress: s.progress, error: s.error, ready: s.state === 'ready' || s.state === 'native' })
    const off = onEvent('media.proxy.progress', (p) => p.id === id && p.part === part && apply(p))
    // A failed status call is shown by the player ("Couldn't prepare a playable copy: …").
    void rpc('photo.proxyStatus', { id, part, start: true })
      .then(apply)
      .catch((e: unknown) => apply({ state: 'failed', progress: null, error: errMessage(e) }))
    return () => {
      live = false
      off()
    }
  }, [id, part, enabled])
  return st
}

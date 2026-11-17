import type { CSSProperties } from 'react'
import { t, type MessageKey } from '@shared/i18n'
import type { PhotoDetailDTO } from '@shared/types'
import type { InfoMode } from '../../features/viewer/logic'

/** Pure viewer logic: stage backgrounds, persisted-pref parsing, fit/zoom/pan geometry, loupe and RAW badge. */

export type Background = 'black' | 'dark' | 'light' | 'checker'
export const BACKGROUNDS: Background[] = ['black', 'dark', 'light', 'checker']
export const BG_LABEL: Record<Background, MessageKey> = {
  black: 'viewer.background.black',
  dark: 'viewer.background.dark',
  light: 'viewer.background.light',
  checker: 'viewer.background.checker'
}
/** Checkerboard behind the image itself (shows transparency). */
export const CHECKER: CSSProperties = {
  backgroundColor: '#bbb',
  backgroundImage: 'conic-gradient(#888 25%, transparent 0 50%, #888 0 75%, transparent 0)',
  backgroundSize: '16px 16px'
}
export const STAGE_BG: Record<Background, CSSProperties> = {
  black: { background: '#000' },
  dark: { background: '#2a2a2a' },
  light: { background: '#cfcfcf' },
  checker: { background: '#2a2a2a' }
}

export const nextBackground = (b: Background, step: 1 | -1): Background =>
  BACKGROUNDS[(BACKGROUNDS.indexOf(b) + step + BACKGROUNDS.length) % BACKGROUNDS.length]

export const parseInfoMode = (v: string): InfoMode | null => (v === 'none' || v === 'exif' || v === 'basic' ? v : null)
export const parseBackground = (v: string): Background | null => BACKGROUNDS.find((b) => b === v) ?? null

export const LOUPE_MIN = 1
export const LOUPE_MAX = 4
export function parseLoupeZoom(v: string): number | null {
  const n = Number(v)
  return n >= LOUPE_MIN && n <= LOUPE_MAX ? n : null
}
/** Wheel over the loupe: 100–400 % in 50 % steps. */
export const stepLoupeZoom = (z: number, deltaY: number): number => Math.max(LOUPE_MIN, Math.min(LOUPE_MAX, z - Math.sign(deltaY) * 0.5))

export interface Size {
  w: number
  h: number
}
export interface Point {
  x: number
  y: number
}
export interface Rect extends Point, Size {}

export const ORIGIN: Point = { x: 0, y: 0 }
export type Zoom = 'fit' | number

export interface Geometry {
  /** Displayed (rotated) natural size. */
  nw: number
  nh: number
  rotated: boolean
  fitScale: number
  scale: number
  /** Displayed image rectangle in stage pixels. */
  rect: Rect
}

/**
 * Where the image sits on the stage. `natural` is the decoded size (rotation applied); before it is known the
 * catalog size `fallback` is used as is.
 */
export function viewerGeometry(natural: Size | null, fallback: Size, rotation: number, box: Size, zoom: Zoom, pan: Point): Geometry {
  const rotated = rotation % 180 !== 0
  const nw = natural ? (rotated ? natural.h : natural.w) : fallback.w
  const nh = natural ? (rotated ? natural.w : natural.h) : fallback.h
  const fitScale = Math.min(box.w / nw, box.h / nh, 1)
  const scale = zoom === 'fit' ? fitScale : zoom
  const w = nw * scale
  const h = nh * scale
  return { nw, nh, rotated, fitScale, scale, rect: { x: (box.w - w) / 2 + pan.x, y: (box.h - h) / 2 + pan.y, w, h } }
}

/** Wheel zoom keeping the image point under `cursor` (stage pixels) fixed; 5 %–1600 %. */
export function wheelZoom(scale: number, deltaY: number, cursor: Point, box: Size, pan: Point): { zoom: number; pan: Point } {
  const zoom = Math.max(0.05, Math.min(16, scale * Math.exp(-deltaY * 0.0025)))
  const k = zoom / scale
  return { zoom, pan: { x: (cursor.x - box.w / 2) * (1 - k) + pan.x * k, y: (cursor.y - box.h / 2) * (1 - k) + pan.y * k } }
}

/** Pan after zooming from `scale` to `next` around the view centre. */
export function centeredPan(pan: Point, scale: number, next: number): Point {
  const k = next / scale
  return { x: pan.x * k, y: pan.y * k }
}

/** Scale that fills the stage (crops the image). */
export const fillScale = (box: Size, nw: number, nh: number): number => Math.max(box.w / nw, box.h / nh)

export const inside = (p: Point, r: Rect): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h

/** Loupe background size/position: the image at `zoom` × natural size, the pixel under `mouse` at the centre. */
export function loupeBackground(mouse: Point, rect: Rect, nw: number, nh: number, zoom: number, radius: number): { size: string; position: string } {
  const x = radius - ((mouse.x - rect.x) / rect.w) * nw * zoom
  const y = radius - ((mouse.y - rect.y) / rect.h) * nh * zoom
  return { size: `${nw * zoom}px ${nh * zoom}px`, position: `${x}px ${y}px` }
}

/** Title-bar badge telling which RAW rendition is shown. */
export function rawBadge(d: Pick<PhotoDetailDTO, 'mt' | 'fullRes' | 'fullCapped'> | null): { label: string; title: string } | null {
  if (d?.mt !== 'raw' || !d.fullRes) return null
  if (d.fullRes === 'full') return { label: t(d.fullCapped ? 'viewer.raw.fullCapped' : 'viewer.raw.full'), title: t('viewer.raw.fullTitle') }
  return { label: t('viewer.raw.preview'), title: t('viewer.raw.previewTitle') }
}

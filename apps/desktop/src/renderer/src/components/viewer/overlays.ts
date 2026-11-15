import type { ComponentType } from 'react'
import type { PhotoDetailDTO } from '@shared/types'

/** Viewer overlay plug-ins (face boxes, focus check) drawn over the displayed image. */

export interface ViewerOverlayProps {
  detail: PhotoDetailDTO
  /** Displayed image rectangle in viewer-container CSS pixels. */
  rect: { x: number; y: number; w: number; h: number }
}

const registry: ComponentType<ViewerOverlayProps>[] = []

export function registerViewerOverlay(c: ComponentType<ViewerOverlayProps>): void {
  registry.push(c)
}

export const viewerOverlays = (): readonly ComponentType<ViewerOverlayProps>[] => registry

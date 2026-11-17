import type { ComponentType } from 'react'
import type { PhotoDetailDTO } from '@shared/types'
import type { MessageKey } from '@shared/i18n'
import type { Layout, View } from '../stores/app'

/** Keys of the center-panel view registry: views, plus the non-grid browse layouts. */
export type CenterViewKey = View | Exclude<Layout, 'grid'>

export interface InspectorProps {
  /** Detail of the focused photo (null while loading or when nothing is focused). */
  detail: PhotoDetailDTO | null
  /** Number of selected photos (≥ 2 → multi-selection editing). */
  count: number
  /** Re-fetch detail after an edit. */
  refresh(): void
}

/**
 * A renderer feature module. The shell (sidebar, center views, inspector, settings, menus) is assembled
 * from these registrations so features stay in their own folders.
 */
export interface FeatureModule {
  id: string
  /** Sidebar sections, sorted by `order` (Library = 0, Folders = 100). */
  sidebar?: { order: number; Component: ComponentType }[]
  /** Center-panel views by key; browse layouts other than the grid ('list', 'timeline') register here too. */
  views?: Partial<Record<CenterViewKey, ComponentType>>
  /** Inspector panels, sorted by `order` (Rating = 10, Description = 30, Camera = 70, File = 80). */
  inspector?: { order: number; Component: ComponentType<InspectorProps> }[]
  /** Rows above the browse grid (e.g. collection summaries), sorted by `order`; each renders nothing when not relevant. */
  browseHeaders?: { order: number; Component: ComponentType }[]
  /** Settings sections, sorted by `order`. `title` is the stable English id (deep links `params.section`); `label` is shown. */
  settings?: { order: number; title: string; label: MessageKey; Component: ComponentType }[]
  /** Handlers for main-menu commands (see MenuCommand in shared/native.ts). */
  commands?: Record<string, () => void>
  /** One-time setup: context-menu items, event listeners. */
  init?(): void
}

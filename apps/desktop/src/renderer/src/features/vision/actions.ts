import { create } from 'zustand'
import type { VisionStatusDTO, VisionTask } from '@shared/contract/ai'
import { t } from '@shared/i18n'
import { isMac, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'

/** Renderer cache of the on-device caption/OCR status (model installed, counts), refreshed on model and photo changes. */

export const useVision = create<{ status: VisionStatusDTO | null }>(() => ({ status: null }))

export async function refreshVision(): Promise<void> {
  useVision.setState({ status: await rpc('ai.vision.status', {}) })
}

let timer: ReturnType<typeof setTimeout> | undefined
/** Coalesces bursts (photo.changed arrives per batch while the background tasks run). */
function refreshSoon(): void {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshVision().catch(logged('ai.vision.status')), 1500)
}

export function watchVision(): void {
  void refreshVision().catch(logged('ai.vision.status'))
  onEvent('ai.models.changed', () => void refreshVision().catch(logged('ai.vision.status')))
  onEvent('photo.changed', refreshSoon)
  onEvent('settings.changed', (p) => {
    if (p.key.startsWith('ai.')) refreshSoon()
  })
}

/** "This Mac" / "This PC" in the platform's wording. */
export const mac = isMac ? 'yes' : 'no'

/** Runs a caption / OCR pass over the selection (or the given photos) now. */
export async function runVision(task: VisionTask, ids?: number[]): Promise<void> {
  const sel = ids ? { include: ids } : selectionDto()
  if (!sel) return useApp.getState().toast(t('ai.vision.selectFirst'))
  if (!useVision.getState().status?.installed) {
    useApp.getState().toast(t('ai.vision.notInstalled'), 'info', {
      label: t('ai.vision.openSettings'),
      run: () => useApp.getState().go({ view: 'settings', params: { section: 'AI Models' } })
    })
    return
  }
  try {
    const r = await rpc('ai.vision.run', { sel, task })
    useApp.getState().toast(t(task === 'caption' ? 'ai.vision.queuedCaption' : 'ai.vision.queuedOcr', { count: r.queued }))
  } catch (e) {
    toastError(e, 'ai.vision.run')
  }
}

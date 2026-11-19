import type { FeatureModule } from '../types'
import { t } from '@shared/i18n'
import { registerPhotoMenu } from '../../components/contextMenu'
import { LocalTextPanel } from './LocalTextPanel'
import { mac, runVision, useVision, watchVision } from './actions'

/**
 * On-device captions and text recognition (AI-05, AI-06): inspector panel, photo context menu and palette commands
 * for on-demand runs. Background tasks and their toggles live in Core / Settings › AI Models (VisionSettings).
 */

export const feature: FeatureModule = {
  id: 'vision',
  // Right after the LLM description panel (35).
  inspector: [{ order: 36, Component: LocalTextPanel }],
  commands: {
    // Palette labels come from these ids.
    'describe-on-this-computer': () => void runVision('caption'),
    'recognize-text': () => void runVision('ocr')
  },
  init() {
    watchVision()
    registerPhotoMenu({
      items: () =>
        useVision.getState().status?.installed
          ? [
              { id: 'vision:caption', label: t('ai.vision.menu.describe', { mac }) },
              { id: 'vision:ocr', label: t('ai.vision.menu.ocr') }
            ]
          : [],
      run: (id) => {
        if (id === 'vision:caption') void runVision('caption')
        else if (id === 'vision:ocr') void runVision('ocr')
        else return false
        return true
      }
    })
  }
}

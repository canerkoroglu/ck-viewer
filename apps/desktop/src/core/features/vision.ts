import type { HandlerModule } from '@shared/contract'
import { resolveSelection } from '../query'
import { initVision, localTexts, runNow, visionStatus } from '../vision'

/** On-device captions / text recognition (AI-05, AI-06): on-demand runs, inspector rows, settings status. */

export const handlers: HandlerModule = {
  'ai.vision.run': ({ sel, task }) => ({ queued: runNow(resolveSelection(sel), task) }),
  'ai.vision.texts': ({ photoId }) => localTexts(photoId),
  'ai.vision.status': () => visionStatus()
}

export function init(): void {
  initVision()
}

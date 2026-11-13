import type { HandlerModule } from '@shared/contract'
import { installModel, modelStatus, removeModel } from '../models'
import { core } from '../ctx'
import { log } from '../../node/log'

/** Model manager handlers. Installs run in the background; progress arrives as `ai.models.progress` events. */
export const handlers: HandlerModule = {
  'ai.models.list': () => modelStatus(),
  'ai.models.install'({ id }) {
    void installModel(id).catch((err: unknown) => {
      log.error('model install failed', err)
      core.emit('toast', { message: `Model download failed: ${err instanceof Error ? err.message : String(err)}`, kind: 'error' })
    })
  },
  'ai.models.remove': ({ id }) => removeModel(id)
}

export function init(): void {}

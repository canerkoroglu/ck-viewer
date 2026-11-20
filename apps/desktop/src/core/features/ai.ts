import type { HandlerModule } from '@shared/contract'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { installFromPath, installModel, modelSpec, modelStatus, removeModel, setActiveModel, syncModelRegistry } from '../models'
import { enqueue } from '../scheduler'
import { core } from '../ctx'
import { log } from '../../node/log'
// oxlint-disable-next-line import/no-unassigned-import -- intentional: the module registers the `labels` task and its settings hook on load.
import '../search/labels'
import { afterFlorenceInstall } from '../vision'

/** Model manager handlers. Downloads run in the background; progress arrives as `ai.models.progress` events. */

/** Work that waited for a model: AuraFace re-embeds faces, SigLIP indexes photos (then zero-shot labels), Florence captions/reads photos. */
function afterInstall(id: string): void {
  const task = modelSpec(id).task
  // enqueue() is a no-op while the feature using the model is turned off.
  if (task === 'face_embed') enqueue('faces_hq', undefined, true)
  if (task === 'image_text_embed') enqueue('embed')
  if (task === 'caption') afterFlorenceInstall()
}

export const handlers: HandlerModule = {
  'ai.models.list': () => modelStatus(),
  'ai.models.install'({ id }) {
    void installModel(id)
      .then(() => afterInstall(id))
      .catch((err: unknown) => {
        log.error('model install failed', err)
        core.emit('toast', { message: t('core.search.models.downloadFailed', { error: err instanceof Error ? err.message : String(err) }), kind: 'error' })
      })
  },
  async 'ai.models.installFromFile'({ id, pathToken }) {
    const path = await core.main.call<string | null>('main.resolvePathToken', { token: pathToken })
    if (!path) throw new RpcError('PERMISSION', t('core.search.models.tokenExpired'))
    const r = await installFromPath(id, path)
    if (!r.missing.length) afterInstall(id)
    return r
  },
  'ai.models.setActive': ({ id }) => setActiveModel(id),
  async 'ai.models.remove'({ id }) {
    // Close the AI process's sessions on the files first (Windows cannot delete open files).
    if (modelSpec(id).task === 'caption') await core.ai.call('florence.release').catch((err: unknown) => log.warn('florence release failed', String(err)))
    removeModel(id)
  }
}

export function init(): void {
  syncModelRegistry()
  // The face-recognition choice is also offered in Settings › People; keep the registry's active flag current.
  core.hooks.on('settings.changed', ({ key }) => {
    if (key === 'faces.highAccuracy') syncModelRegistry()
  })
}

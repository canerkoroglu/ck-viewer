import type { HandlerModule } from '@shared/contract'
import type { ModelTask } from '@shared/contract/ai'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { MODELS, checkFolder, installFromPath, installModel, modelSpec, modelStatus, removeModel, setActiveModel, syncModelRegistry } from '../models'
import { enqueue, retryFailed } from '../scheduler'
import { setting } from '../settings'
import { getState, HQ } from '../faces/state'
import { core } from '../ctx'
import { log } from '../../node/log'
// oxlint-disable-next-line import/no-unassigned-import -- intentional: the module registers the `labels` task and its settings hook on load.
import '../search/labels'
import { afterFlorenceInstall } from '../vision'

/** Model manager handlers. Downloads run in the background; progress arrives as `ai.models.progress` events. */

/** Catalog models: whether a feature using them is switched on ("Later" to re-indexing faces counts as off). */
const IN_USE: Partial<Record<ModelTask, () => boolean>> = {
  face_embed: () => setting('faces.enabled') && setting('faces.highAccuracy') && getState('hq.deferred') !== '1',
  image_text_embed: () => setting('semantic.enabled'),
  caption: () => setting('ai.localCaptions') || setting('ai.ocr')
}

/** Models the app needs as it is set up now, installed or not. */
export const neededModels = (): string[] => MODELS.filter((m) => m.distribution === 'bundled' || IN_USE[m.task]?.()).map((m) => m.id)

/** Work that waited for a model: the face models find faces, AuraFace re-embeds them, SigLIP indexes photos (then zero-shot labels), Florence captions/reads photos. */
function afterInstall(id: string): void {
  const task = modelSpec(id).task
  // enqueue() is a no-op while the feature using the model is turned off.
  if (id === HQ) enqueue('faces_hq', undefined, true)
  else if (task === 'face_detect' || task === 'face_embed') {
    enqueue('faces')
    retryFailed('faces')
  }
  if (task === 'image_text_embed') enqueue('embed')
  if (task === 'caption') afterFlorenceInstall()
}

export const handlers: HandlerModule = {
  'ai.models.list'() {
    const needed = new Set(neededModels())
    return modelStatus().map((m) => ({ ...m, needed: needed.has(m.id) }))
  },
  'ai.models.install'({ id, url }) {
    void installModel(id, url)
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
  async 'ai.models.checkFolder'({ id }) {
    const r = await checkFolder(id)
    if (r.installed) afterInstall(id)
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

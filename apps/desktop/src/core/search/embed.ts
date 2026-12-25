import { t } from '@shared/i18n'
import { core } from '../ctx'
import { enqueue, registerTask } from '../scheduler'
import { analysisAtHand, getAnalysis } from '../photos'
import { setting } from '../settings'
import { log } from '../../node/log'
import type { RgbImage } from '../../media/decode'
import { requestScan } from '../dupes/scan'
import { SIGLIP, siglipFiles } from './model'

/**
 * `embed`: SigLIP 2 image embedding of the shared analysis image (the thumbnail task's, while it is in memory) into
 * vectors.sqlite via the AI process, which also keeps its in-memory index current.
 */

export const EMBED_VERSION = '1'

registerTask({
  name: 'embed',
  version: EMBED_VERSION,
  get label() {
    return t('core.search.jobs.embed')
  },
  resource: 'ai',
  priority: 50,
  batch: 4,
  background: true,
  after: ['thumb'],
  prefer: analysisAtHand,
  enabled: () => setting('semantic.enabled') && siglipFiles() !== null,
  scopeSql: `p.media_type <> 'video'`,
  async run(ids) {
    const files = siglipFiles()
    if (!files) throw new Error('semantic search model is not installed')
    const errors = new Map<number, string | null>()
    const items: { photoId: number; img: RgbImage }[] = []
    // Decoded side by side: the media process has the threads, and the AI process would wait for each of them.
    await Promise.all(
      ids.map(async (id) => {
        try {
          items.push({ photoId: id, img: await getAnalysis(id) })
        } catch (err) {
          // Per-photo failure: returned to the scheduler, which records it as this photo's task error.
          errors.set(id, err instanceof Error ? err.message : String(err))
        }
      })
    )
    if (!items.length) return errors
    await core.ai.call<number[]>('clip.embedImages', { modelId: SIGLIP, vision: files.vision, items }, { timeoutMs: 120_000 })
    requestScan(30_000)
    // A new embedding means new zero-shot labels (search/labels.ts; no-op while tag suggestions are off).
    enqueue(
      'labels',
      items.map((i) => i.photoId),
      true
    )
    log.debug('embedded', { n: items.length })
    return errors
  }
})

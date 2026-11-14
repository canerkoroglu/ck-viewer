import type { HandlerModule } from '@shared/contract'
import type { XmpStatusDTO } from '@shared/contract/tags'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { retryFailed } from '../scheduler'
import { XMP_TASK, markXmpDirty, registerXmpTask, requeueDirty, sidecarEnabled } from '../xmp/sync'

/** XMP sidecar sync — feature module (handlers + init). */

function status(): XmpStatusDTO {
  const pending = (core.sql.q('SELECT count(*) AS n FROM photos WHERE xmp_synced_rev < user_rev').get() as { n: number }).n
  const failed = (core.sql.q(`SELECT count(*) AS n FROM processing_state WHERE task = ? AND status = 'failed'`).get(XMP_TASK) as { n: number }).n
  return { enabled: sidecarEnabled(), pending, failed }
}

export const handlers: HandlerModule = {
  'xmp.status': () => status(),
  'xmp.syncNow'({ sel }) {
    if (sel) markXmpDirty(resolveSelection(sel))
    else {
      retryFailed(XMP_TASK)
      requeueDirty()
    }
    return status()
  }
}

export function init(): void {
  registerXmpTask()
}

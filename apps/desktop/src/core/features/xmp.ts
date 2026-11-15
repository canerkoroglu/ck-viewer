import type { HandlerModule } from '@shared/contract'
import type { XmpStatusDTO } from '@shared/contract/tags'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { retryFailed } from '../scheduler'
import { XMP_TASK, markXmpDirty, registerXmpTask, requeueDirty, sidecarEnabled } from '../xmp/sync'

/** XMP sidecar sync — feature module (handlers + init). */

function status(): XmpStatusDTO {
  const pending = core.sql.val('SELECT count(*) AS n FROM photos WHERE xmp_synced_rev < user_rev') ?? 0
  const failed = core.sql.val(`SELECT count(*) AS n FROM processing_state WHERE task = ? AND status = 'failed'`, XMP_TASK) ?? 0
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

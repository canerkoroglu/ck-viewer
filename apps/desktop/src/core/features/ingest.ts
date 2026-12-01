import type { HandlerModule } from '@shared/contract'
import { cancelRun, closeSession, openSession, preview, run, setBackup, setDest } from '../ingest'

/** Import from a card, camera or folder (core/ingest). */
export const handlers: HandlerModule = {
  'ingest.open': ({ sourceToken }) => openSession(sourceToken),
  'ingest.setDest': ({ sessionId, token }) => setDest(sessionId, token),
  'ingest.setBackup': ({ sessionId, token }) => setBackup(sessionId, token),
  'ingest.preview': ({ sessionId, options }) => preview(sessionId, options),
  'ingest.run': ({ sessionId, options }) => run(sessionId, options),
  'ingest.cancel': () => cancelRun(),
  'ingest.close': ({ sessionId }) => closeSession(sessionId)
}

import { RpcPeer, type Handler } from '@shared/rpc'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { installCrashHandlers } from '../node/crash'
import { procEnv } from '../node/env'
import { setLocale } from '@shared/i18n'
import { ai } from './ctx'
import { openVectors } from './vectors'
import * as faces from './features/faces'
import * as clip from './features/clip'
import * as florence from './features/florence'
import { configureOrt } from './ort'

/**
 * AI utility process (ADR-002/006): ONNX sessions, face pipeline, image–text embeddings, captions/OCR, vector store.
 * Never writes the catalog and never touches the network.
 */

ai.env = procEnv()
setLocale(process.env.CK_LOCALE)
initLog(ai.env.logsDir, 'ai')
const checkpoint = () => ai.vectors.pragma('wal_checkpoint(TRUNCATE)')
// exit(1) on anything unhandled (the supervisor restarts us); flush vectors.sqlite's WAL first, best effort.
installCrashHandlers({ cleanup: checkpoint })
ai.vectors = openVectors(ai.env.catalogDir)

const modules = [faces, clip, florence]
const handlers: Record<string, Handler> = { ping: () => 'pong', 'ort.configure': (p: { gpu: boolean }) => configureOrt(p) }
for (const m of modules) Object.assign(handlers, m.handlers)
for (const m of modules) {
  try {
    m.init()
  } catch (err) {
    log.error('ai feature init failed', err)
  }
}

const onErr = (m: string, err: unknown) => log.warn(`ai.${m} failed`, err)
ai.main = new RpcPeer(parentEndpoint(), handlers, { onInternalError: onErr, name: 'ai<-main' })
onPortHandoff((h, port) => {
  // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
  if (h.name === 'core') new RpcPeer(portEndpoint(port), handlers, { onInternalError: onErr, name: 'ai<-core' })
})
process.parentPort.on('message', (e) => {
  const d: unknown = e.data
  if (d && typeof d === 'object' && 'ctl' in d && d.ctl === 'shutdown') {
    checkpoint()
    process.exit(0)
  }
})
log.info('ai process ready')

import { RpcPeer, type Handler } from '@shared/rpc'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { procEnv } from '../node/env'
import { ai } from './ctx'
import { openVectors } from './vectors'
import * as faces from './features/faces'
import * as clip from './features/clip'

/**
 * AI utility process (ADR-002/006): ONNX sessions, face pipeline, image–text embeddings, vector store.
 * Never writes the catalog and never touches the network.
 */

ai.env = procEnv()
initLog(ai.env.logsDir, 'ai')
ai.vectors = openVectors(ai.env.catalogDir)

const modules = [faces, clip]
const handlers: Record<string, Handler> = { ping: () => 'pong' }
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
  if (h.name === 'core') new RpcPeer(portEndpoint(port), handlers, { onInternalError: onErr, name: 'ai<-core' })
})
process.parentPort.on('message', (e) => {
  const d = e.data as { ctl?: string }
  if (d?.ctl === 'shutdown') {
    ai.vectors.pragma('wal_checkpoint(TRUNCATE)')
    process.exit(0)
  }
})
log.info('ai process ready')

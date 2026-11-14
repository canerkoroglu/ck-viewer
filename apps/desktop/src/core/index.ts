import { join } from 'node:path'
import { z } from 'zod'
import { RpcPeer, RpcError, type Handler } from '@shared/rpc'
import { contract, type Method, type HandlerModule } from '@shared/contract'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { procEnv } from '../node/env'
import { core } from './ctx'
import { openCatalog, openThumbs } from './db'
import { startScheduler, setThrottled } from './scheduler'
import { startFtsIndexer, drainFts } from './fts'
import { startWatchers, stopWatchers } from './watcher'
import { scanRoot } from './scanner'
import { renderNow } from './tasks/media-tasks'
import { assetHandlers } from './assets'
import * as library from './features/library'
import * as photo from './features/photo'
import * as misc from './features/core-misc'
import * as tags from './features/tags'
import * as people from './features/people'
import * as geo from './features/geo'
import * as events from './features/events'
import * as search from './features/search'
import * as dupes from './features/dupes'
import * as ai from './features/ai'
import * as importers from './features/importers'
import * as xmp from './features/xmp'
import * as fileops from './features/fileops'
import * as llm from './features/llm'
import * as memories from './features/memories'
import * as stacks from './features/stacks'

/**
 * Core utility process: catalog owner (single writer), domain logic, scheduler, scanner, watcher.
 * Renderer ↔ Core RPC is validated against the zod contract (`.strict()` params).
 */

core.env = procEnv()
initLog(core.env.logsDir, 'core')
core.sql = openCatalog(core.env.catalogDir, join(core.env.userData, 'backups'))
core.thumbs = openThumbs(core.env.cacheDir)

const modules: { handlers: HandlerModule; init?: () => void }[] = [
  library,
  photo,
  misc,
  tags,
  people,
  geo,
  events,
  search,
  dupes,
  ai,
  importers,
  xmp,
  fileops,
  llm,
  memories,
  stacks
]
const rendererHandlers: Record<string, Handler> = {}
for (const m of modules) Object.assign(rendererHandlers, m.handlers)
for (const m of modules) {
  try {
    m.init?.()
  } catch (err) {
    log.error('feature init failed', err)
  }
}

const isMethod = (m: string): m is Method => m in contract

function validate(method: string, params: unknown): unknown {
  if (!isMethod(method)) throw new RpcError('NOT_FOUND', `Unknown method ${method}`)
  const r = (contract[method].params as z.ZodType).safeParse(params)
  if (!r.success) throw new RpcError('VALIDATION', `Invalid params for ${method}`, z.treeifyError(r.error))
  return r.data
}

const onInternal = (m: string, err: unknown) => log.error(`handler ${m} failed`, err)

// Main ↔ Core (parentPort): privileged/internal methods only, not the renderer contract.
const mainPeer = new RpcPeer(
  parentEndpoint(),
  {
    ...assetHandlers,
    'core.thumbNow': ({ id }: { id: number }) => renderNow(id),
    'core.setThrottled': ({ on }: { on: boolean }) => setThrottled(on),
    'core.shutdown': async () => {
      await stopWatchers()
      drainFts(100000)
      core.sql.db.pragma('wal_checkpoint(TRUNCATE)')
      core.sql.db.pragma('optimize')
    },
    'core.invoke': ({ method, params }: { method: string; params: unknown }) => {
      const fn = rendererHandlers[method]
      if (!fn) throw new RpcError('NOT_FOUND', method)
      return fn(validate(method, params), { signal: new AbortController().signal })
    }
  },
  { onInternalError: onInternal, name: 'core<-main' }
)
core.main.set(mainPeer)
// Main mirrors some catalog settings (offline switch) into the NetGateway.
core.hooks.on('settings.changed', (p) => mainPeer.emit('settings.changed', p))

onPortHandoff((h, port) => {
  if (h.name === 'renderer') {
    const peer = new RpcPeer(portEndpoint(port), rendererHandlers, { validate, onInternalError: onInternal, name: 'core<-renderer' })
    core.renderers.add(peer)
    port.on('close', () => core.renderers.delete(peer))
    peer.emit('core.status', { ready: true, photoCount: 0, offline: false, facesEnabled: false, firstRun: false })
  } else if (h.name === 'media') {
    core.media.set(new RpcPeer(portEndpoint(port), {}, { name: 'core->media' }))
  } else if (h.name === 'ai') {
    core.ai.set(new RpcPeer(portEndpoint(port), {}, { name: 'core->ai' }))
  }
})

// Child restarts: main sends 'detach' so callers wait for the new port instead of failing forever.
process.parentPort.on('message', (e) => {
  const d = e.data as { ctl?: string; name?: string }
  if (d?.ctl === 'detach' && (d.name === 'media' || d.name === 'ai')) core[d.name].clear()
})

startScheduler()
startFtsIndexer()
void startWatchers()
// Startup reconciliation (LIB-04): incremental rescan of every online root catches changes made while closed.
setTimeout(() => {
  const roots = core.sql.q(`SELECT id FROM roots WHERE status <> 'removed'`).all() as { id: number }[]
  for (const r of roots) void scanRoot(r.id).catch((err) => log.warn('startup scan failed', String(err)))
}, 3000)
setInterval(() => void core.hooks.emit('idle.tick', {}), 60000).unref?.()

log.info('core ready', { photos: (core.sql.q('SELECT count(*) AS n FROM photos').get() as { n: number }).n })

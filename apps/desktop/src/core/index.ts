import { join } from 'node:path'
import { z } from 'zod'
import { RpcPeer, RpcError, type Handler } from '@shared/rpc'
import { contract, CONTRACT_VERSION, type Method } from '@shared/contract'
import { parentEndpoint, portEndpoint, onPortHandoff } from '../node/endpoints'
import { initLog, log } from '../node/log'
import { installCrashHandlers } from '../node/crash'
import { procEnv } from '../node/env'
import { setLocale } from '@shared/i18n'
import { core } from './ctx'
import { openCatalog, openThumbs } from './db'
import { startScheduler, setPowerState } from './scheduler'
import { setting } from './settings'
import { startFtsIndexer, drainFts } from './fts'
import { startWatchers, stopWatchers } from './watcher'
import { renderNow } from './tasks/media-tasks'
import { assetHandlers } from './assets'
import { privacyMainHandlers } from './privacy'
import { coreModules } from './modules'
import { reconcileRootsAtStartup } from './roots'

/**
 * Core utility process: catalog owner (single writer), domain logic, scheduler, scanner, watcher.
 * Renderer ↔ Core RPC is validated against the zod contract (`.strict()` params).
 */

core.env = procEnv()
setLocale(process.env.CK_LOCALE)
initLog(core.env.logsDir, 'core')
// Last resort: log, flush the WAL best-effort, exit(1) → main's supervisor restarts Core with backoff.
// (Both DBs may still be unset if the crash happens while opening the catalog.)
installCrashHandlers({
  cleanup: () => {
    for (const s of [core.sql, core.thumbs]) if (s) s.db.pragma('wal_checkpoint(PASSIVE)')
  }
})
core.sql = openCatalog(core.env.catalogDir, core.env.backupDir ?? join(core.env.userData, 'backups'), core.env.cacheDir)
core.thumbs = openThumbs(core.env.cacheDir)

const modules = Object.values(coreModules)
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
  const schema: z.ZodType = contract[method].params
  const r = schema.safeParse(params)
  if (!r.success) throw new RpcError('VALIDATION', `Invalid params for ${method}`, z.treeifyError(r.error))
  return r.data
}

const onInternal = (m: string, err: unknown) => log.error(`handler ${m} failed`, err)

// Main ↔ Core (parentPort): privileged/internal methods only, not the renderer contract.
const mainPeer = new RpcPeer(
  parentEndpoint(),
  {
    ...assetHandlers,
    ...privacyMainHandlers,
    'core.thumbNow': ({ id }: { id: number }) => renderNow(id),
    'core.setPower': (p: { onBattery?: boolean; idleSec?: number }) => setPowerState(p),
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
// GPU vs CPU execution providers (SYS-03): models loaded after this use the new choice.
core.hooks.on('settings.changed', ({ key }) => {
  if (key === 'perf.gpu')
    void core.ai.call('ort.configure', { gpu: setting('perf.gpu') }).catch((err: unknown) => log.warn('ort.configure failed', String(err)))
})

onPortHandoff((h, port) => {
  if (h.name === 'renderer') {
    const peer = new RpcPeer(portEndpoint(port), rendererHandlers, { validate, onInternalError: onInternal, name: 'core<-renderer' })
    core.renderers.add(peer)
    port.on('close', () => core.renderers.delete(peer))
    peer.emit('contract.hello', { version: CONTRACT_VERSION })
    peer.emit('core.status', { ready: true, photoCount: 0, offline: false, facesEnabled: false, firstRun: false })
  } else if (h.name === 'media') {
    core.media.set(new RpcPeer(portEndpoint(port), {}, { name: 'core->media' }))
  } else if (h.name === 'ai') {
    const peer = new RpcPeer(portEndpoint(port), {}, { name: 'core->ai' })
    // First message on the new port, so no model session is created before the EP choice is known.
    void peer.call('ort.configure', { gpu: setting('perf.gpu') }).catch((err: unknown) => log.warn('ort.configure failed', String(err)))
    core.ai.set(peer)
  }
})

// Child restarts: main sends 'detach' so callers wait for the new port instead of failing forever.
const Detach = z.object({ ctl: z.literal('detach'), name: z.enum(['media', 'ai']) })
process.parentPort.on('message', (e) => {
  const d = Detach.safeParse(e.data)
  if (d.success) core[d.data.name].clear()
})

startScheduler()
startFtsIndexer()
void startWatchers()
// Startup reconciliation (LIB-04): incremental rescan of every online root catches changes made while closed.
// Roots whose folder moved (portable catalog on another Mac, disk at another mount point) are resolved first.
setTimeout(() => void reconcileRootsAtStartup().catch((err: unknown) => log.warn('startup reconciliation failed', String(err))), 3000)
setInterval(() => void core.hooks.emit('idle.tick', {}), 60000).unref?.()

log.info('core ready', { photos: core.sql.val('SELECT count(*) FROM photos') })

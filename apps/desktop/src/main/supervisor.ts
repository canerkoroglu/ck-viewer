import { utilityProcess, MessageChannelMain, type UtilityProcess, type WebContents } from 'electron'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { RpcPeer, type Endpoint, type Handler } from '@shared/rpc'
import { log } from '../node/log'
import { nextRestart } from './backoff'

/**
 * Supervisor (SYSTEM_ARCHITECTURE §2.2): spawns Core, Media, AI utility processes, wires MessagePorts
 * (renderer↔core, core↔media, core↔ai), restarts crashed children with backoff.
 */

type Name = 'core' | 'media' | 'ai'

interface Child {
  name: Name
  proc: UtilityProcess | null
  peer: RpcPeer | null
  restarts: number[]
  stopping: boolean
}

export interface SupervisorOptions {
  outDir: string
  env: Record<string, string>
  mainHandlers: Record<string, Handler>
  onCoreEvent: (event: string, payload: unknown) => void
}

const children: Record<Name, Child> = {
  core: { name: 'core', proc: null, peer: null, restarts: [], stopping: false },
  media: { name: 'media', proc: null, peer: null, restarts: [], stopping: false },
  ai: { name: 'ai', proc: null, peer: null, restarts: [], stopping: false }
}
const renderers = new Set<WebContents>()
let opts: SupervisorOptions

function childEndpoint(p: UtilityProcess): Endpoint {
  return { post: (m) => p.postMessage(m), listen: (cb) => p.on('message', cb) }
}

/**
 * libuv threads of the media process = photos it can decode at the same time (sharp runs each pipeline on one). The
 * default of 4 would cap it whatever `perf.workers` allows; two cores stay free for the UI and Core.
 */
const mediaThreads = (): string => process.env.UV_THREADPOOL_SIZE ?? String(Math.min(12, Math.max(4, availableParallelism() - 2)))

function spawn(name: Name): void {
  const c = children[name]
  const proc = utilityProcess.fork(join(opts.outDir, `${name}.js`), [], {
    serviceName: `CK Viewer ${name[0].toUpperCase()}${name.slice(1)}`,
    env: { ...process.env, ...opts.env, CK_PROC: name, ...(name === 'media' ? { UV_THREADPOOL_SIZE: mediaThreads() } : {}) },
    stdio: 'pipe',
    execArgv: name === 'ai' ? ['--max-old-space-size=4096'] : ['--max-old-space-size=2048']
  })
  proc.stdout?.on('data', (d: Buffer) => process.env.CK_DEV && process.stdout.write(`[${name}] ${d}`))
  proc.stderr?.on('data', (d: Buffer) => process.stderr.write(`[${name}] ${d}`))
  c.proc = proc
  c.peer = new RpcPeer(childEndpoint(proc), opts.mainHandlers, { name: `main<-${name}` })
  if (name === 'core') c.peer.onAny((e, p) => opts.onCoreEvent(e, p))
  proc.on('exit', (code) => {
    c.peer?.failAll('UNAVAILABLE', `${name} exited`)
    c.proc = null
    c.peer = null
    if (c.stopping) return
    log.error(`${name} process exited`, { code })
    const { history, delay } = nextRestart(c.restarts, Date.now())
    c.restarts = history
    if (name !== 'core') children.core.proc?.postMessage({ ctl: 'detach', name })
    setTimeout(() => {
      spawn(name)
      if (name === 'core') {
        wireCoreChild('media')
        wireCoreChild('ai')
        for (const wc of renderers) connectRenderer(wc)
      } else wireCoreChild(name)
    }, delay)
  })
}

function wireCoreChild(name: 'media' | 'ai'): void {
  const core = children.core.proc
  const child = children[name].proc
  if (!core || !child) return
  const { port1, port2 } = new MessageChannelMain()
  core.postMessage({ ctl: 'port', name }, [port1])
  child.postMessage({ ctl: 'port', name: 'core' }, [port2])
}

/** Hand the renderer a fresh MessagePort to Core (on load and after Core restarts). */
export function connectRenderer(wc: WebContents): void {
  const core = children.core.proc
  if (!core || wc.isDestroyed()) return
  renderers.add(wc)
  wc.once('destroyed', () => renderers.delete(wc))
  const { port1, port2 } = new MessageChannelMain()
  core.postMessage({ ctl: 'port', name: 'renderer', wcId: wc.id }, [port1])
  wc.postMessage('ck:port', null, [port2])
}

export function startProcesses(o: SupervisorOptions): void {
  opts = o
  spawn('core')
  spawn('media')
  spawn('ai')
  wireCoreChild('media')
  wireCoreChild('ai')
}

export function peer(name: Name): RpcPeer {
  const p = children[name].peer
  if (!p) throw new Error(`${name} not running`)
  return p
}

export function tryPeer(name: Name): RpcPeer | null {
  return children[name].peer
}

export async function stopProcesses(): Promise<void> {
  for (const c of Object.values(children)) c.stopping = true
  try {
    await children.core.peer?.call('core.shutdown', {}, { timeoutMs: 4000 })
  } catch (err) {
    log.warn('core shutdown failed', String(err))
  }
  for (const n of ['media', 'ai'] as const) children[n].proc?.postMessage({ ctl: 'shutdown' })
  await sleep(300)
  for (const c of Object.values(children)) c.proc?.kill()
}

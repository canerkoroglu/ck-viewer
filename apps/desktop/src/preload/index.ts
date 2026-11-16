import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { RpcPeer, RpcError } from '@shared/rpc'
import { CONTRACT_VERSION } from '@shared/contract/version'
import type { CkApi } from './api'

/**
 * Preload bridge (no logic beyond transport): Core RPC over a MessagePort handed over by main,
 * privileged ops via the ipcRenderer.invoke allowlist, menu commands.
 */

let peer: RpcPeer | null = null
let waiters: (() => void)[] = []
const listeners = new Map<string, Set<(p: unknown) => void>>()
let connectedOnce = false
/** Core speaks a different contract (stale window after an update): refuse calls instead of mis-parsing. */
let versionMismatch: number | null = null

ipcRenderer.on('ck:port', (e) => {
  const port = e.ports[0]
  if (!port) return
  peer?.failAll('UNAVAILABLE', 'core reconnected')
  peer = new RpcPeer({ post: (m) => port.postMessage(m), listen: (cb) => (port.onmessage = (ev) => cb(ev.data)) })
  peer.onAny((event, payload) => listeners.get(event)?.forEach((cb) => cb(payload)))
  peer.on<{ version: number }>('contract.hello', ({ version }) => {
    versionMismatch = version === CONTRACT_VERSION ? null : version
  })
  port.start()
  for (const w of waiters.splice(0)) w()
  if (connectedOnce) listeners.get('core.reconnected')?.forEach((cb) => cb(null))
  connectedOnce = true
})

function ready(): Promise<void> {
  if (peer) return Promise.resolve()
  const { promise, resolve } = Promise.withResolvers<void>()
  waiters.push(resolve)
  return promise
}

const api: CkApi = {
  async rpc(method, params) {
    await ready()
    if (versionMismatch !== null)
      throw { code: 'UNAVAILABLE', message: `CK Viewer was updated (contract v${versionMismatch}, window v${CONTRACT_VERSION}). Restart the app.` }
    try {
      return await peer!.call(method, params)
    } catch (err) {
      if (err instanceof RpcError && err.code === 'UNAVAILABLE') {
        await ready()
        return peer!.call(method, params)
      }
      throw err instanceof RpcError ? { code: err.code, message: err.message, details: err.details } : err
    }
  },
  on(event, cb) {
    let s = listeners.get(event)
    if (!s) listeners.set(event, (s = new Set()))
    s.add(cb)
    return () => void s.delete(cb)
  },
  native: (op, args) => ipcRenderer.invoke('ck:invoke', op, args ?? {}),
  onCommand(cb) {
    const fn = (_e: unknown, cmd: string) => cb(cmd)
    ipcRenderer.on('ck:command', fn)
    return () => void ipcRenderer.removeListener('ck:command', fn)
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  platform: process.platform,
  // Main passes the launch locale as `--ck-locale=<tag>` (webPreferences.additionalArguments).
  locale: process.argv.find((a) => a.startsWith('--ck-locale='))?.slice('--ck-locale='.length) ?? 'en'
}

contextBridge.exposeInMainWorld('ck', api)

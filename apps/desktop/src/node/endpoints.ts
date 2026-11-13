import type { MessagePortMain } from 'electron'
import type { Endpoint } from '@shared/rpc'

/** RPC endpoint over an Electron MessagePortMain (main process or utility process). */
export function portEndpoint(port: MessagePortMain): Endpoint {
  return {
    post: (m) => port.postMessage(m),
    listen: (cb) => {
      port.on('message', (e) => cb(e.data))
      port.start()
    }
  }
}

/** Control message sent by main on the parentPort to hand over MessagePorts. */
export interface PortHandoff {
  ctl: 'port'
  name: string
  /** Renderer webContents id when name === 'renderer'. */
  wcId?: number
}

export const isHandoff = (d: unknown): d is PortHandoff =>
  !!d && typeof d === 'object' && (d as { ctl?: unknown }).ctl === 'port'

/** RPC endpoint over process.parentPort inside a utility process; ignores control messages. */
export function parentEndpoint(): Endpoint {
  const pp = process.parentPort
  return {
    post: (m) => pp.postMessage(m),
    listen: (cb) => {
      pp.on('message', (e) => {
        if (!isHandoff(e.data)) cb(e.data)
      })
    }
  }
}

/** Subscribe to MessagePort handoffs from main. */
export function onPortHandoff(cb: (h: PortHandoff, port: MessagePortMain) => void): void {
  process.parentPort.on('message', (e) => {
    if (isHandoff(e.data) && e.ports[0]) cb(e.data, e.ports[0])
  })
}

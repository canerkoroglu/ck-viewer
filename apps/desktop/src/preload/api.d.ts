import type { MenuCommand, NativeOp, NativeOps } from '../shared/native'

/** Surface exposed on `window.ck` by the preload. Typed wrappers live in renderer/src/lib/rpc.ts. */
export interface CkApi {
  rpc(method: string, params: unknown): Promise<unknown>
  on(event: string, cb: (payload: unknown) => void): () => void
  native<K extends NativeOp>(op: K, args?: NativeOps[K]['args']): Promise<NativeOps[K]['result']>
  onCommand(cb: (cmd: MenuCommand | string) => void): () => void
  pathForFile(file: File): string
  platform: string
}

declare global {
  interface Window {
    ck: CkApi
  }
}

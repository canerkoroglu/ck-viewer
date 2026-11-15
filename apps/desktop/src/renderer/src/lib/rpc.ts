import type { EventMap, EventName, Method, ParamsIn, ResultOf } from '@shared/contract'
import type { NativeOp, NativeOps } from '@shared/native'

/**
 * Typed Core RPC (single-sourced from the zod contract). The two casts below are the renderer's only ones: the
 * preload bridge is untyped transport; method names, params and results are typed by the shared contract.
 */
export function rpc<M extends Method>(method: M, params: ParamsIn<M>): Promise<ResultOf<M>> {
  return window.ck.rpc(method, params) as Promise<ResultOf<M>>
}

export function onEvent<E extends EventName>(event: E, cb: (payload: EventMap[E]) => void): () => void {
  return window.ck.on(event, cb as (p: unknown) => void)
}

/** Privileged main-process operation (dialogs, trash, reveal, context menus). */
export function native<K extends NativeOp>(op: K, args?: NativeOps[K]['args']): Promise<NativeOps[K]['result']> {
  return window.ck.native(op, args)
}

export interface RpcFailure {
  code: string
  message: string
}
export const errMessage = (e: unknown): string => (e && typeof e === 'object' && 'message' in e && typeof e.message === 'string' ? e.message : String(e))

export const isMac = window.ck.platform === 'darwin'

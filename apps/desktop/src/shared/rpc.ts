/**
 * Minimal bidirectional RPC over any message endpoint (MessagePort, MessagePortMain, parentPort).
 * Wire format:
 *   {t:'req', id, m, p} · {t:'res', id, ok:true, r} · {t:'res', id, ok:false, e} · {t:'evt', e, p} · {t:'cancel', id}
 * No Node or DOM imports: used by main, preload, renderer, and utility processes.
 */

export type RpcErrorCode = 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT' | 'OFFLINE_ROOT' | 'CANCELLED' | 'INTERNAL' | 'PERMISSION' | 'UNAVAILABLE' | 'TIMEOUT'

export class RpcError extends Error {
  constructor(
    public code: RpcErrorCode,
    message: string,
    public details?: unknown
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export interface Endpoint {
  post(msg: unknown): void
  listen(cb: (msg: unknown) => void): void
}

export interface HandlerCtx {
  signal: AbortSignal
}

/** Bivariant params so feature handlers can declare their concrete (already validated) param types. */
export type Handler = { bivarianceHack(params: unknown, ctx: HandlerCtx): unknown }['bivarianceHack']

type Wire =
  | { t: 'req'; id: number; m: string; p: unknown }
  | { t: 'res'; id: number; ok: true; r: unknown }
  | { t: 'res'; id: number; ok: false; e: { code: RpcErrorCode; message: string; details?: unknown } }
  | { t: 'evt'; e: string; p: unknown }
  | { t: 'cancel'; id: number }

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
  timer?: ReturnType<typeof setTimeout>
}

/** Messages are structured-cloned objects from our own peers; anything without a tag is ignored. */
const isWire = (m: unknown): m is Wire => !!m && typeof m === 'object' && 't' in m

/** RpcErrors thrown in another bundle/realm fail `instanceof` but keep their name and fields. */
const isRpcError = (err: unknown): err is RpcError => err instanceof RpcError || (err instanceof Error && err.name === 'RpcError')

export interface RpcPeerOptions {
  /** Validates/transforms params before the handler runs; throw RpcError('VALIDATION') to reject. */
  validate?: (method: string, params: unknown) => unknown
  /** Called for handler exceptions that are not RpcErrors (for logging). */
  onInternalError?: (method: string, err: unknown) => void
  name?: string
}

export class RpcPeer {
  private seq = 1
  private pending = new Map<number, Pending>()
  private inflight = new Map<number, AbortController>()
  private handlers = new Map<string, Handler>()
  private listeners = new Map<string, Set<(p: unknown) => void>>()
  private anyListeners = new Set<(e: string, p: unknown) => void>()

  constructor(
    private ep: Endpoint,
    handlers: Record<string, Handler> = {},
    private opts: RpcPeerOptions = {}
  ) {
    for (const [k, v] of Object.entries(handlers)) this.handlers.set(k, v)
    ep.listen((m) => this.onMessage(m))
  }

  handle(method: string, fn: Handler): void {
    this.handlers.set(method, fn)
  }

  handleAll(handlers: Record<string, Handler>): void {
    for (const [k, v] of Object.entries(handlers)) this.handlers.set(k, v)
  }

  call<T = unknown>(method: string, params?: unknown, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const id = this.seq++
    const { promise, resolve, reject } = Promise.withResolvers<T>()
    const p: Pending = { resolve: resolve as (v: unknown) => void, reject }
    if (opts.signal?.aborted) {
      reject(new RpcError('CANCELLED', 'cancelled'))
      return promise
    }
    if (opts.timeoutMs) {
      p.timer = setTimeout(() => {
        this.pending.delete(id)
        this.ep.post({ t: 'cancel', id } satisfies Wire)
        reject(new RpcError('TIMEOUT', `${method} timed out after ${opts.timeoutMs} ms`))
      }, opts.timeoutMs)
    }
    opts.signal?.addEventListener(
      'abort',
      () => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        clearTimeout(p.timer)
        this.ep.post({ t: 'cancel', id } satisfies Wire)
        reject(new RpcError('CANCELLED', 'cancelled'))
      },
      { once: true }
    )
    this.pending.set(id, p)
    this.ep.post({ t: 'req', id, m: method, p: params ?? {} } satisfies Wire)
    return promise
  }

  emit(event: string, payload?: unknown): void {
    this.ep.post({ t: 'evt', e: event, p: payload ?? null } satisfies Wire)
  }

  on<T = unknown>(event: string, cb: (payload: T) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    const fn = cb as (p: unknown) => void // payload type is the caller's declared event contract
    set.add(fn)
    return () => set.delete(fn)
  }

  onAny(cb: (event: string, payload: unknown) => void): () => void {
    this.anyListeners.add(cb)
    return () => this.anyListeners.delete(cb)
  }

  /** Reject all pending calls (e.g. the remote process died). */
  failAll(code: RpcErrorCode, message: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new RpcError(code, message))
      this.pending.delete(id)
    }
  }

  private onMessage(msg: unknown): void {
    if (!isWire(msg)) return
    switch (msg.t) {
      case 'res': {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.ok) p.resolve(msg.r)
        else p.reject(new RpcError(msg.e.code, msg.e.message, msg.e.details))
        return
      }
      case 'evt': {
        this.listeners.get(msg.e)?.forEach((cb) => cb(msg.p))
        this.anyListeners.forEach((cb) => cb(msg.e, msg.p))
        return
      }
      case 'cancel': {
        this.inflight.get(msg.id)?.abort()
        return
      }
      case 'req':
        void this.dispatch(msg)
        return
    }
  }

  private async dispatch(msg: { id: number; m: string; p: unknown }): Promise<void> {
    const fn = this.handlers.get(msg.m)
    if (!fn) {
      this.ep.post({ t: 'res', id: msg.id, ok: false, e: { code: 'NOT_FOUND', message: `Unknown method ${msg.m}` } })
      return
    }
    const ac = new AbortController()
    this.inflight.set(msg.id, ac)
    try {
      const params = this.opts.validate ? this.opts.validate(msg.m, msg.p) : msg.p
      const r = await fn(params, { signal: ac.signal })
      this.ep.post({ t: 'res', id: msg.id, ok: true, r: r === undefined ? null : r })
    } catch (err) {
      const e = isRpcError(err)
        ? { code: err.code, message: err.message, details: err.details }
        : ac.signal.aborted
          ? { code: 'CANCELLED' as const, message: 'cancelled' }
          : { code: 'INTERNAL' as const, message: err instanceof Error ? err.message : String(err) }
      if (e.code === 'INTERNAL') this.opts.onInternalError?.(msg.m, err)
      this.ep.post({ t: 'res', id: msg.id, ok: false, e })
    } finally {
      this.inflight.delete(msg.id)
    }
  }
}

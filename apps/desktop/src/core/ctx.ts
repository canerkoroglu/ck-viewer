import type { RpcPeer } from '@shared/rpc'
import type { EventMap, EventName } from '@shared/contract'
import type { ProcEnv } from '../node/env'
import type { Sql } from './db'
import type { MetadataRecord } from '../media/metadata'
import { log } from '../node/log'

/** Resolves once the named utility process has connected its MessagePort. */
class LazyPeer {
  private peer: RpcPeer | null = null
  private waiters: ((p: RpcPeer) => void)[] = []
  /** Event subscriptions survive peer restarts (re-attached on set). */
  private subs = new Set<{ event: string; cb: (p: unknown) => void; off?: () => void }>()
  constructor(public name: string) {}
  set(p: RpcPeer): void {
    this.peer = p
    for (const s of this.subs) s.off = p.on(s.event, s.cb)
    for (const w of this.waiters.splice(0)) w(p)
  }
  on<T = unknown>(event: string, cb: (payload: T) => void): () => void {
    const s = { event, cb: cb as (p: unknown) => void, off: undefined as (() => void) | undefined } // payload type is the caller's event contract
    s.off = this.peer?.on(event, s.cb)
    this.subs.add(s)
    return () => {
      s.off?.()
      this.subs.delete(s)
    }
  }
  clear(): void {
    this.peer?.failAll('UNAVAILABLE', `${this.name} restarting`)
    this.peer = null
  }
  get ready(): boolean {
    return !!this.peer
  }
  get(): Promise<RpcPeer> {
    if (this.peer) return Promise.resolve(this.peer)
    const { promise, resolve } = Promise.withResolvers<RpcPeer>()
    this.waiters.push(resolve)
    return promise
  }
  async call<T = unknown>(method: string, params?: unknown, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T> {
    return (await this.get()).call<T>(method, params, opts)
  }
}

export interface MetadataHookArgs {
  photoId: number
  /** Normalised record from media.metadata (see media/metadata.ts MetadataRecord). */
  record: MetadataRecord
  /** True when this is the first extraction for the photo. */
  first: boolean
}

type HookMap = {
  /** After metadata is written for a photo (inside no transaction). */
  'metadata.written': MetadataHookArgs
  /** Photos were registered (new) by the scanner. */
  'photos.added': { ids: number[] }
  /** Photos were removed from the catalog. */
  'photos.removed': { ids: number[] }
  /** User-state changed (rating/label/tags...) — used by XMP sync. */
  'photos.userChanged': { ids: number[] }
  /** A setting changed (`prev`: its value before). */
  'settings.changed': { key: string; value: unknown; prev: unknown }
  /** Catalog-wide maintenance tick (every ~60 s while idle). */
  'idle.tick': Record<string, never>
}

class Hooks {
  private map = new Map<string, Set<(a: unknown) => unknown>>()
  on<K extends keyof HookMap>(name: K, fn: (a: HookMap[K]) => unknown): () => void {
    let s = this.map.get(name)
    if (!s) this.map.set(name, (s = new Set()))
    const f = fn as (a: unknown) => unknown // HookMap[K] is the declared payload type for this hook
    s.add(f)
    return () => s.delete(f)
  }
  /** Runs listeners sequentially; errors are logged and never propagate to the emitter. */
  async emit<K extends keyof HookMap>(name: K, args: HookMap[K]): Promise<void> {
    const s = this.map.get(name)
    if (!s) return
    for (const fn of s) {
      try {
        await fn(args)
      } catch (err) {
        log.error(`hook ${name} failed`, err)
      }
    }
  }
}

/** Process-wide Core context. Initialised once in core/index.ts before any handler runs. */
export const core = {
  env: null as unknown as ProcEnv,
  sql: null as unknown as Sql,
  thumbs: null as unknown as Sql,
  main: new LazyPeer('main'),
  media: new LazyPeer('media'),
  ai: new LazyPeer('ai'),
  renderers: new Set<RpcPeer>(),
  hooks: new Hooks(),
  emit<E extends EventName>(event: E, payload: EventMap[E]): void {
    for (const r of core.renderers) r.emit(event, payload)
  }
}

export type { LazyPeer }

import { useSyncExternalStore } from 'react'
import type { SemanticStatusDTO } from '@shared/contract/search'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'

/** Shared semantic-search status (model, index progress), refreshed by settings/model/job events. */

let snapshot: SemanticStatusDTO | null = null
let wired = false
let inflight: Promise<SemanticStatusDTO | null> | null = null
let timer: number | null = null
const subs = new Set<() => void>()

export function setStatus(s: SemanticStatusDTO): void {
  snapshot = s
  for (const f of subs) f()
}

export function refreshStatus(): Promise<SemanticStatusDTO | null> {
  inflight ??= rpc('search.status', {})
    .then((s) => {
      setStatus(s)
      return s
    })
    // Callers treat null as "status unknown" (settings show Loading…, no search suggestion).
    .catch(logged('search.status', null))
    .finally(() => (inflight = null))
  return inflight
}

/** Coalesced refresh for chatty events (job progress). */
function soon(): void {
  if (timer) return
  timer = window.setTimeout(() => {
    timer = null
    void refreshStatus()
  }, 1500)
}

function wire(): void {
  if (wired) return
  wired = true
  onEvent('settings.changed', ({ key }) => key.startsWith('semantic.') && void refreshStatus())
  onEvent('ai.models.changed', () => void refreshStatus())
  onEvent('ai.models.progress', ({ id, done, total }) => {
    if (snapshot && id === 'siglip2-base-224') setStatus({ ...snapshot, installing: true, progress: total ? done / total : 0 })
  })
  onEvent('jobs.progress', (jobs) => jobs.some((j) => j.kind === 'embed') && soon())
}

export async function semanticStatus(): Promise<SemanticStatusDTO | null> {
  wire()
  return snapshot ?? refreshStatus()
}

function subscribe(cb: () => void): () => void {
  wire()
  subs.add(cb)
  if (!snapshot) void refreshStatus()
  return () => subs.delete(cb)
}

export function useSemanticStatus(): SemanticStatusDTO | null {
  return useSyncExternalStore(subscribe, () => snapshot)
}

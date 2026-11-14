import { useSyncExternalStore } from 'react'
import type { Settings, SettingsKey } from '@shared/contract'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'

/** Shared catalog-settings snapshot for settings panels (one fetch, kept current by `settings.changed`). */

let snapshot: Settings | null = null
let loading = false
let wired = false
const subs = new Set<() => void>()

function publish(next: Settings): void {
  snapshot = next
  for (const s of subs) s()
}

function ensure(): void {
  if (!wired) {
    wired = true
    onEvent('settings.changed', ({ key, value }) => {
      if (snapshot && key in snapshot) publish({ ...snapshot, [key]: value } as Settings)
    })
    window.ck.on('core.reconnected', () => void load())
  }
  if (!snapshot && !loading) void load()
}

async function load(): Promise<void> {
  loading = true
  try {
    publish(await rpc('settings.getAll', {}))
  } catch {
    /* core not ready yet; the next subscriber retries */
  } finally {
    loading = false
  }
}

function subscribe(cb: () => void): () => void {
  ensure()
  subs.add(cb)
  return () => subs.delete(cb)
}

export function useSettings(): Settings | null {
  return useSyncExternalStore(subscribe, () => snapshot)
}

export async function setSetting<K extends SettingsKey>(key: K, value: Settings[K]): Promise<void> {
  const prev = snapshot
  if (snapshot) publish({ ...snapshot, [key]: value })
  try {
    publish(await rpc('settings.set', { key, value }))
  } catch (e) {
    if (prev) publish(prev)
    useApp.getState().toast(errMessage(e), 'error')
  }
}

import { useSyncExternalStore } from 'react'
import { SETTINGS_SCHEMA, type Settings, type SettingsKey } from '@shared/contract/settings'
import { onEvent, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'

/** Shared catalog-settings snapshot for settings panels (one fetch, kept current by `settings.changed`). */

let snapshot: Settings | null = null
let loading = false
let wired = false
const subs = new Set<() => void>()

function publish(next: Settings): void {
  snapshot = next
  for (const s of subs) s()
}

const isKey = (k: string): k is SettingsKey => k in SETTINGS_SCHEMA

function ensure(): void {
  if (!wired) {
    wired = true
    onEvent('settings.changed', ({ key, value }) => {
      if (!snapshot || !isKey(key)) return
      const r = SETTINGS_SCHEMA[key].safeParse(value)
      if (r.success) publish({ ...snapshot, [key]: r.data })
      else reportError(`settings.changed ${key}`, r.error)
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
    toastError(e, `settings.set ${key}`)
  }
}

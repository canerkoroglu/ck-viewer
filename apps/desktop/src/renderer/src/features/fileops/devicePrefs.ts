import { RELOAD_RESTORE_KEY } from '../../components/ErrorBoundary'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { SESSION_KEY } from '../../stores/session'

/**
 * Device preferences in catalog backups (LIB-11). Theme, accent, layout and other UI choices live in this window's
 * localStorage (`ck.*`); a copy is mirrored into the catalog so every backup carries it, and after a restore the
 * restored copy is written back once and the window reloads to apply it.
 */

const APPLIED_KEY = 'ck.restoreAppliedAt'
/** Per-session state, not preferences. */
const EXCLUDED: Record<string, true> = { [SESSION_KEY]: true, [RELOAD_RESTORE_KEY]: true, [APPLIED_KEY]: true }
const MAX_KEYS = 500
const SYNC_EVERY_MS = 60_000

const isPref = (k: string) => k.startsWith('ck.') && !Object.hasOwn(EXCLUDED, k)

export function collectDevicePrefs(storage: Storage = localStorage): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < storage.length && Object.keys(out).length < MAX_KEYS; i++) {
    const k = storage.key(i)
    if (k && isPref(k)) out[k] = storage.getItem(k) ?? ''
  }
  return out
}

/** Replace this window's preferences with `prefs` (session state is kept). */
export function applyDevicePrefs(prefs: Record<string, string>, storage: Storage = localStorage): void {
  const old: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i)
    if (k && isPref(k)) old.push(k)
  }
  for (const k of old) storage.removeItem(k)
  for (const [k, v] of Object.entries(prefs)) if (isPref(k)) storage.setItem(k, v)
}

let lastPushed = ''
/** Mirror the current preferences into the catalog (no-op when unchanged). */
export async function pushDevicePrefs(): Promise<void> {
  const prefs = collectDevicePrefs()
  const json = JSON.stringify(prefs)
  if (json === lastPushed) return
  await rpc('fileops.setDevicePrefs', { prefs })
  lastPushed = json
}

/** On startup: apply preferences from a just-restored backup (once per restore), then keep the catalog copy current. */
export async function initDevicePrefs(): Promise<void> {
  try {
    const st = await rpc('fileops.restoreStatus', {})
    const at = st.last?.ok ? String(st.last.at) : null
    if (at && localStorage.getItem(APPLIED_KEY) !== at) {
      localStorage.setItem(APPLIED_KEY, at)
      const saved = await rpc('fileops.devicePrefs', {})
      if (Object.keys(saved).length && JSON.stringify(saved) !== JSON.stringify(collectDevicePrefs())) {
        applyDevicePrefs(saved)
        window.location.reload()
        return
      }
    }
  } catch (e) {
    logged('devicePrefs.restore')(e)
  }
  const push = () => void pushDevicePrefs().catch(logged('devicePrefs.push'))
  push()
  setInterval(push, SYNC_EVERY_MS)
  window.addEventListener('beforeunload', push)
}

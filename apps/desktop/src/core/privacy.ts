import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HiddenLockDTO } from '@shared/contract/privacy'
import { core } from './ctx'
import { setSetting, setting } from './settings'

/**
 * Hidden photos lock. With `privacy.lockHidden` on, hidden photos stay out of every query (the Hidden collection
 * itself is refused) until main reports a successful system authentication (Touch ID or the login password, see
 * main/privacy.ts). The unlock lives only in this process's memory: it ends when the renderer closes the Hidden
 * collection, when the screen locks or the Mac sleeps (main), and with the app. Changing the setting goes through
 * main as well, so a compromised renderer can neither unlock nor switch the lock off.
 */

let unlocked = false

export const lockEnabled = (): boolean => setting('privacy.lockHidden')

/** Hidden photos may be shown now. */
export const hiddenOpen = (): boolean => !lockEnabled() || unlocked

export const lockState = (): HiddenLockDTO => ({ enabled: lockEnabled(), open: hiddenOpen() })

/** Refuse the Hidden collection while it is locked. */
export function assertHiddenOpen(): void {
  if (!hiddenOpen()) throw new RpcError('PERMISSION', t('core.privacy.hiddenLocked'))
}

function changed(): HiddenLockDTO {
  const s = lockState()
  core.emit('privacy.changed', s)
  // Open queries that showed (or hid) hidden photos are recomputed by the views.
  core.emit('query.invalidated', { reason: 'privacy' })
  return s
}

export function relock(): HiddenLockDTO {
  if (!unlocked) return lockState()
  unlocked = false
  return changed()
}

/** Main only, after a successful authentication. */
export function unlock(): HiddenLockDTO {
  unlocked = true
  return changed()
}

/** Main only, after a successful authentication: switching the lock on closes Hidden at once. */
export async function setLockEnabled(on: boolean): Promise<HiddenLockDTO> {
  unlocked = false
  await writeLockSetting(on)
  return changed()
}

let writing = false
async function writeLockSetting(on: boolean): Promise<void> {
  writing = true
  try {
    await setSetting('privacy.lockHidden', on)
  } finally {
    writing = false
  }
}

/** `settings.set` from the renderer must not switch the lock (see setLockEnabled). */
export function guardSettingWrite(key: string): void {
  if (key === 'privacy.lockHidden' && !writing) throw new RpcError('PERMISSION', t('core.privacy.lockNeedsAuth'))
  // A folder path the renderer could set would become a write target for the next import (paths come from dialogs).
  if (key === 'ingest.lastDest') throw new RpcError('PERMISSION', t('core.ingest.settingReadOnly'))
}

/** Privileged methods for main (core/index.ts mainPeer). */
export const privacyMainHandlers = {
  'privacy.unlock': () => unlock(),
  'privacy.setLock': ({ on }: { on: boolean }) => setLockEnabled(on),
  'privacy.relock': () => relock()
}

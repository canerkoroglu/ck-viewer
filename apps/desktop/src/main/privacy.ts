import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { powerMonitor, systemPreferences } from 'electron'
import { t } from '@shared/i18n'
import type { HiddenLockDTO } from '@shared/contract/privacy'
import type { AuthInfo } from '@shared/native'
import { peer, tryPeer } from './supervisor'
import { log } from '../node/log'

/**
 * Hidden photos lock, main side (Settings › Privacy). Main is the only process that may unlock Hidden or switch the
 * lock on/off in Core, and only after a system authentication:
 * - Touch ID through Electron's prompt (shown as "CK Viewer"), when this Mac has it;
 * - otherwise, or when the user picks "Use Password", the system owner authentication (login password / Touch ID /
 *   Apple Watch) through the ck-imageio helper's LocalAuthentication call.
 * Hidden locks again when the screen locks or the Mac sleeps (and with the app, since the unlock lives in Core memory).
 */

let helperBin: string | null = null

interface HelperReply {
  ok: boolean
  code?: string
  error?: string
  result?: Record<string, unknown>
}

/** One-shot helper request (the helper exits when stdin closes and its work is done). */
function helperCall(op: string, args: Record<string, unknown> = {}): Promise<HelperReply> {
  return new Promise((resolve) => {
    if (!helperBin) return resolve({ ok: false, code: 'unavailable', error: 'helper missing' })
    const child = spawn(helperBin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => (out += d))
    child.on('error', (err) => resolve({ ok: false, code: 'unavailable', error: err.message }))
    child.on('close', () => {
      const line = out.split('\n').find((l) => l.trim())
      try {
        resolve(line ? (JSON.parse(line) as HelperReply) : { ok: false, code: 'failed', error: 'no reply' })
      } catch {
        resolve({ ok: false, code: 'failed', error: 'bad reply' })
      }
    })
    child.stdin.end(JSON.stringify({ id: 1, op, args }) + '\n')
  })
}

export async function authInfo(): Promise<AuthInfo> {
  if (process.platform !== 'darwin') return { available: false, touchId: false }
  const touchId = systemPreferences.canPromptTouchID()
  const r = await helperCall('authStatus')
  return { available: touchId || (r.ok && r.result?.available === true), touchId }
}

export type AuthOutcome = 'ok' | 'cancelled' | 'unavailable'

/** System authentication: Touch ID when available (unless `password`), else the owner authentication. */
export async function authenticate(reason: string, password = false): Promise<AuthOutcome> {
  if (process.platform !== 'darwin') return 'unavailable'
  if (!password && systemPreferences.canPromptTouchID()) {
    try {
      await systemPreferences.promptTouchID(reason)
      return 'ok'
    } catch (err) {
      // Cancelled, failed or "Use Password": the lock screen offers the password route explicitly.
      log.info('touch id not accepted', { err: String(err) })
      return 'cancelled'
    }
  }
  const r = await helperCall('authenticate', { reason })
  if (r.ok) return 'ok'
  log.info('owner authentication not accepted', { code: r.code })
  return r.code === 'unavailable' ? 'unavailable' : 'cancelled'
}

/** Unlock Hidden for this session (renderer: lock screen button). */
export async function unlockHidden(password: boolean): Promise<HiddenLockDTO | null> {
  const r = await authenticate(t('dialogs.privacy.unlockReason'), password)
  if (r !== 'ok') return null
  return peer('core').call<HiddenLockDTO>('privacy.unlock', {})
}

/** Switch the lock on or off (Settings › Privacy); both directions need the owner's authentication. */
export async function setHiddenLock(on: boolean, password: boolean): Promise<HiddenLockDTO | null> {
  const r = await authenticate(t(on ? 'dialogs.privacy.enableReason' : 'dialogs.privacy.disableReason'), password)
  if (r !== 'ok') return null
  return peer('core').call<HiddenLockDTO>('privacy.setLock', { on })
}

/** Relock on screen lock / sleep. */
export function initPrivacy(resourcesDir: string): void {
  const bin = join(resourcesDir, 'bin', 'ck-imageio')
  helperBin = process.platform === 'darwin' && existsSync(bin) ? bin : null
  const relock = () =>
    void tryPeer('core')
      ?.call<HiddenLockDTO>('privacy.relock', {})
      .catch((err: unknown) => log.debug('relock skipped', String(err)))
  powerMonitor.on('lock-screen', relock)
  powerMonitor.on('suspend', relock)
}

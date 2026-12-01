import { useEffect, useState } from 'react'
import { Fingerprint, KeyRound, Lock } from 'lucide-react'
import { t } from '@shared/i18n'
import type { HiddenLockDTO } from '@shared/contract/privacy'
import type { AuthInfo } from '@shared/native'
import { native, rpc } from '../../lib/rpc'
import { reportError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Empty, Toggle } from '../../components/ui'
import { Field, Group } from '../settings/parts'
import { useLive } from '../people/data'

/**
 * Hidden photos lock (renderer side): the lock screen shown in place of the Hidden collection, and the Settings ›
 * Privacy switch. Authentication and every unlock happen in main (Touch ID / password); Core enforces the lock.
 */

export function useHiddenLock(): HiddenLockDTO | null {
  return useLive<HiddenLockDTO | null>(() => rpc('privacy.hiddenLock', {}), ['privacy.changed', 'settings.changed'], null).data
}

let authInfoCache: Promise<AuthInfo> | null = null
function useAuthInfo(): AuthInfo | null {
  const [info, setInfo] = useState<AuthInfo | null>(null)
  useEffect(() => {
    authInfoCache ??= native('privacy.authInfo', {})
    let live = true
    authInfoCache.then((i) => live && setInfo(i)).catch((e: unknown) => reportError('privacy.authInfo', e))
    return () => {
      live = false
    }
  }, [])
  return info
}

const notAuthenticated = () => useApp.getState().toast(t('privacy.notAuthenticated'), 'info')

export const isHiddenSource = (s: { kind: string; key?: string }): boolean => s.kind === 'builtin' && s.key === 'hidden'

/** Shown instead of the grid while the Hidden collection is locked. */
export function HiddenLocked() {
  const info = useAuthInfo()
  const [busy, setBusy] = useState(false)
  const unlock = async (password: boolean) => {
    setBusy(true)
    try {
      const r = await native('privacy.unlockHidden', { password })
      if (!r) notAuthenticated()
    } catch (e) {
      reportError('privacy.unlockHidden', e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Empty
      title={t('privacy.lockedTitle')}
      action={
        <div className="flex flex-col items-center gap-2">
          <Button variant="primary" disabled={busy || info?.available === false} onClick={() => void unlock(false)}>
            {info?.touchId ? <Fingerprint size={14} /> : <KeyRound size={14} />}
            {info?.touchId ? t('privacy.unlockTouchId') : t('privacy.unlock')}
          </Button>
          {info?.touchId && (
            <button className="text-[12px] text-muted underline-offset-2 hover:text-fg hover:underline" disabled={busy} onClick={() => void unlock(true)}>
              {t('privacy.usePassword')}
            </button>
          )}
        </div>
      }
    >
      <div className="flex flex-col items-center gap-3">
        <Lock size={28} className="text-muted" />
        {t('privacy.lockedBody')}
      </div>
    </Empty>
  )
}

/** Settings › Privacy: lock Hidden photos. */
export function HiddenLockGroup() {
  const state = useHiddenLock()
  const info = useAuthInfo()
  const [busy, setBusy] = useState(false)
  const set = async (on: boolean) => {
    setBusy(true)
    try {
      const r = await native('privacy.setHiddenLock', { on })
      if (!r) notAuthenticated()
    } catch (e) {
      reportError('privacy.setHiddenLock', e)
    } finally {
      setBusy(false)
    }
  }
  const unavailable = info?.available === false
  return (
    <Group title={t('privacy.groupTitle')}>
      <Field
        label={t('privacy.lockHidden')}
        description={unavailable ? t('privacy.unavailable') : t(info?.touchId ? 'privacy.lockHiddenDescTouchId' : 'privacy.lockHiddenDesc')}
      >
        <Toggle
          label={t('privacy.lockHidden')}
          checked={state?.enabled ?? false}
          disabled={!state || busy || (unavailable && !state.enabled)}
          onChange={(v) => void set(v)}
        />
      </Field>
    </Group>
  )
}

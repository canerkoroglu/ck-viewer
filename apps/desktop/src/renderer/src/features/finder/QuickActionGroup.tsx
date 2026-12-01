import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { QuickActionInfo } from '@shared/native'
import { native } from '../../lib/rpc'
import { reportError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button } from '../../components/ui'
import { Field, Group } from '../settings/parts'

/** Settings › General › Finder: install or remove the "Open in CK Viewer" Quick Action (main/finder.ts). */
export function QuickActionGroup() {
  const [info, setInfo] = useState<QuickActionInfo | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    native('finder.quickAction', {})
      .then(setInfo)
      .catch((e: unknown) => reportError('finder.quickAction', e))
  }, [])
  if (!info?.available) return null
  const set = async (installed: boolean) => {
    setBusy(true)
    try {
      setInfo(await native('finder.setQuickAction', { installed }))
      useApp.getState().toast(t(installed ? 'settings.general.quickActionInstalled' : 'settings.general.quickActionRemoved'), 'success')
    } catch (e) {
      reportError('finder.setQuickAction', e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group title={t('settings.general.finder')}>
      <Field label={t('settings.general.quickAction')} description={t('settings.general.quickActionDesc')}>
        <Button disabled={busy} onClick={() => void set(!info.installed)}>
          {info.installed ? t('settings.general.quickActionRemove') : t('settings.general.quickActionInstall')}
        </Button>
      </Field>
    </Group>
  )
}

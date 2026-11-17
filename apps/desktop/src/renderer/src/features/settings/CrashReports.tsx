import { useEffect, useState } from 'react'
import { FolderOpen, Trash2 } from 'lucide-react'
import type { CrashReportsInfo } from '@shared/native'
import { native } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { Button, Toggle } from '../../components/ui'
import { Field, Group } from './parts'
import { t } from '@shared/i18n'

/** Settings › Privacy › Crash reports (SYS-01): local minidumps only, off by default, never sent anywhere. */
export function CrashReportsGroup() {
  const [info, setInfo] = useState<CrashReportsInfo | null>(null)
  useEffect(() => void native('crash.info', {}).then(setInfo).catch(logged('crash.info')), [])
  const run = (p: Promise<CrashReportsInfo | void>, what: string) => void p.then((r) => r && setInfo(r)).catch((e: unknown) => toastError(e, what))

  const remove = async () => {
    if (!info?.count) return
    const c = await native('dialog.confirm', {
      message: t('settings.crash.deleteConfirm', { count: info.count, countText: fmtCount(info.count) }),
      buttons: [t('common.delete'), t('common.cancel')],
      destructive: true
    })
    if (c === 0) run(native('crash.delete', {}), 'crash.delete')
  }

  const changed = info && info.enabled !== info.active
  return (
    <Group title={t('settings.crash.title')}>
      <Field
        label={t('settings.crash.keep')}
        description={
          <>
            {t('settings.crash.keepDesc')}
            {changed && <span className="mt-1 block text-warn">{t('settings.crash.pending', { on: info.enabled ? 'yes' : 'no' })}</span>}
          </>
        }
      >
        <Toggle
          label={t('settings.crash.keep')}
          checked={info?.enabled ?? false}
          disabled={!info}
          onChange={(on) => run(native('crash.setEnabled', { on }), 'crash.setEnabled')}
        />
      </Field>
      <Field
        label={t('settings.crash.saved')}
        description={info ? (info.count ? t('settings.crash.savedCount', { countText: fmtCount(info.count) }) : t('settings.crash.none')) : '…'}
      >
        <Button size="sm" onClick={() => run(native('crash.reveal', {}), 'crash.reveal')}>
          <FolderOpen size={12} /> {t('settings.crash.show')}
        </Button>
        <Button size="sm" variant="ghost" disabled={!info?.count} onClick={() => void remove()}>
          <Trash2 size={12} /> {t('common.delete')}
        </Button>
      </Field>
    </Group>
  )
}

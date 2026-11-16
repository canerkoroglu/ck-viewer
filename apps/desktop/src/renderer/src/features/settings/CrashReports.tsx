import { useEffect, useState } from 'react'
import { FolderOpen, Trash2 } from 'lucide-react'
import type { CrashReportsInfo } from '@shared/native'
import { native } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { Button, Toggle } from '../../components/ui'
import { Field, Group } from './parts'

/** Settings › Privacy › Crash reports (SYS-01): local minidumps only, off by default, never sent anywhere. */
export function CrashReportsGroup() {
  const [info, setInfo] = useState<CrashReportsInfo | null>(null)
  useEffect(() => void native('crash.info', {}).then(setInfo).catch(logged('crash.info')), [])
  const run = (p: Promise<CrashReportsInfo | void>, what: string) => void p.then((r) => r && setInfo(r)).catch((e: unknown) => toastError(e, what))

  const remove = async () => {
    if (!info?.count) return
    const c = await native('dialog.confirm', {
      message: `Delete ${fmtCount(info.count)} crash ${info.count === 1 ? 'report' : 'reports'}?`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (c === 0) run(native('crash.delete', {}), 'crash.delete')
  }

  const changed = info && info.enabled !== info.active
  return (
    <Group title="Crash reports">
      <Field
        label="Keep crash reports on this Mac"
        description={
          <>
            When CK Viewer or one of its background processes crashes, a technical report (a minidump of the crashed process) is saved locally. Nothing is ever
            uploaded; you decide whether to share a report, e.g. by attaching it to a bug report yourself. Takes effect the next time CK Viewer starts.
            {changed && <span className="mt-1 block text-warn">{info.enabled ? 'Turns on' : 'Turns off'} when CK Viewer restarts.</span>}
          </>
        }
      >
        <Toggle
          label="Keep crash reports on this Mac"
          checked={info?.enabled ?? false}
          disabled={!info}
          onChange={(on) => run(native('crash.setEnabled', { on }), 'crash.setEnabled')}
        />
      </Field>
      <Field label="Saved reports" description={info ? (info.count ? `${fmtCount(info.count)} on this Mac.` : 'None.') : '…'}>
        <Button size="sm" onClick={() => run(native('crash.reveal', {}), 'crash.reveal')}>
          <FolderOpen size={12} /> Show Reports in Finder
        </Button>
        <Button size="sm" variant="ghost" disabled={!info?.count} onClick={() => void remove()}>
          <Trash2 size={12} /> Delete
        </Button>
      </Field>
    </Group>
  )
}

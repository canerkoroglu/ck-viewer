import { useState } from 'react'
import { t } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Toggle } from '../../components/ui'
import { Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'

/** Settings → Duplicates: automatic rescans and detection thresholds. */
export function DupesSettings() {
  const s = useSettings()
  const [busy, setBusy] = useState(false)
  if (!s) return <Field label={t('common.loading')} />
  const scan = async () => {
    setBusy(true)
    try {
      const r = await rpc('dupes.scan', {})
      useApp.getState().toast(t('dupes.toast.scanned', { count: r.groups }), 'success')
    } catch (e) {
      toastError(e, 'dupes.scan')
    } finally {
      setBusy(false)
    }
  }
  const windows = [1, 2, 5, 10, 30, 60, 240]
  return (
    <Group title={t('dupes.title')}>
      <Field label={t('dupes.settings.autoScan')} description={t('dupes.settings.autoScanHint')}>
        <Toggle checked={s['dupes.autoScan']} onChange={(v) => void setSetting('dupes.autoScan', v)} label={t('dupes.settings.autoScan')} />
      </Field>
      <Field label={t('dupes.settings.tolerance')} description={t('dupes.settings.toleranceHint')}>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={8}
            step={1}
            value={s['dupes.contentDistance']}
            onChange={(e) => void setSetting('dupes.contentDistance', Number(e.target.value))}
            aria-label={t('dupes.settings.tolerance')}
            className="w-32"
          />
          <span className="w-12 tabular-nums">{t('dupes.settings.bits', { count: s['dupes.contentDistance'] })}</span>
        </div>
      </Field>
      <Field label={t('dupes.settings.similarity')} description={t('dupes.settings.similarityHint')}>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0.85}
            max={0.995}
            step={0.005}
            value={s['dupes.nearThreshold']}
            onChange={(e) => void setSetting('dupes.nearThreshold', Number(e.target.value))}
            aria-label={t('dupes.settings.similarityAria')}
            className="w-32"
          />
          <span className="w-12 tabular-nums">{t('dupes.settings.similarityValue', { value: s['dupes.nearThreshold'] })}</span>
        </div>
      </Field>
      <Field label={t('dupes.settings.window')} description={t('dupes.settings.windowHint')}>
        <select
          className="h-7 rounded-md border border-line bg-bg px-2 text-[13px]"
          value={s['dupes.nearWindowMin']}
          onChange={(e) => void setSetting('dupes.nearWindowMin', Number(e.target.value))}
          aria-label={t('dupes.settings.windowAria')}
        >
          {[...new Set([...windows, s['dupes.nearWindowMin']])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {m < 60 ? t('dupes.settings.minutes', { n: m }) : t('dupes.settings.hours', { n: m / 60 })}
              </option>
            ))}
        </select>
      </Field>
      <Field label={t('dupes.settings.scan')} description={t('dupes.settings.scanHint')}>
        <Button size="sm" onClick={() => void scan()} disabled={busy}>
          {busy ? t('dupes.scanning') : t('dupes.scanNow')}
        </Button>
      </Field>
    </Group>
  )
}

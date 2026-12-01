import { useEffect, useState } from 'react'
import type { StacksSummaryDTO } from '@shared/contract/stacks'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { pickBestShots } from './stacks'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Toggle } from '../../components/ui'
import { Choice, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'

/** Settings → Stacks: automatic RAW+JPEG / burst stacking, grid collapse, cover choice, burst gap. */
export function StacksSettings() {
  const s = useSettings()
  const [sum, setSum] = useState<StacksSummaryDTO | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const load = () => void rpc('stacks.summary', {}).then(setSum).catch(logged('stacks.summary'))
    load()
    return onEvent('stacks.changed', load)
  }, [])
  if (!s) return <Field label={t('common.loading')} />
  const rescan = async () => {
    setBusy(true)
    try {
      const r = await rpc('stacks.rescan', {})
      setSum(r)
      useApp.getState().toast(t('stacks.settings.rescanned', { count: r.stacks }), 'success')
    } catch (e) {
      toastError(e, 'stacks.rescan')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Group
        title={t('stacks.settings.title')}
        right={
          <Button size="sm" disabled={busy} onClick={() => void rescan()}>
            {busy ? t('stacks.settings.finding') : t('stacks.settings.findNow')}
          </Button>
        }
      >
        <Field label={t('stacks.settings.collapse')} description={t('stacks.settings.collapseHint')}>
          <Toggle checked={s['grid.collapseStacks']} onChange={(v) => void setSetting('grid.collapseStacks', v)} label={t('stacks.settings.collapseToggle')} />
        </Field>
        <Field label={t('stacks.settings.rawJpeg')} description={t('stacks.settings.rawJpegHint')}>
          <Toggle checked={s['stacks.autoRawJpeg']} onChange={(v) => void setSetting('stacks.autoRawJpeg', v)} label={t('stacks.settings.rawJpeg')} />
        </Field>
        <Field label={t('stacks.settings.bursts')} description={t('stacks.settings.burstsHint')}>
          <Toggle checked={s['stacks.autoBursts']} onChange={(v) => void setSetting('stacks.autoBursts', v)} label={t('stacks.settings.bursts')} />
        </Field>
        <Field label={t('stacks.settings.burstGap')} description={t('stacks.settings.burstGapHint')}>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0.5}
              max={10}
              step={0.5}
              value={s['stacks.burstGapSec']}
              onChange={(e) => void setSetting('stacks.burstGapSec', Number(e.target.value))}
              aria-label={t('stacks.settings.burstGap')}
              className="w-32"
            />
            <span className="w-12 tabular-nums">{t('stacks.settings.seconds', { n: s['stacks.burstGapSec'] })}</span>
          </div>
        </Field>
        {sum && (
          <Field label={t('stacks.settings.inLibrary')}>
            <span className="text-muted tabular-nums">
              {t('stacks.settings.inLibraryValue', { rawJpeg: sum.byKind.raw_jpeg, burst: sum.byKind.burst, manual: sum.byKind.manual })}
            </span>
          </Field>
        )}
      </Group>
      <Group title={t('stacks.settings.best')}>
        <Field label={t('stacks.settings.bestAsCover')} description={t('stacks.settings.bestAsCoverHint')}>
          <Toggle checked={s['stacks.bestAsCover']} onChange={(v) => void setSetting('stacks.bestAsCover', v)} label={t('stacks.settings.bestAsCover')} />
        </Field>
        <Field label={t('stacks.settings.pickBest')} description={t('stacks.settings.pickBestHint')}>
          <Button size="sm" disabled={!sum?.byKind.burst} onClick={() => void pickBestShots('all')}>
            {t('stacks.settings.pickBest')}
          </Button>
        </Field>
      </Group>
      <Group title={t('stacks.settings.cover')}>
        <Choice
          label={t('stacks.settings.cover')}
          value={s['stacks.rawJpegCover']}
          onChange={(v) => void setSetting('stacks.rawJpegCover', v)}
          options={[
            { id: 'jpeg', title: t('stacks.settings.coverJpeg'), description: t('stacks.settings.coverJpegHint') },
            { id: 'raw', title: t('stacks.settings.coverRaw'), description: t('stacks.settings.coverRawHint') }
          ]}
        />
      </Group>
    </>
  )
}

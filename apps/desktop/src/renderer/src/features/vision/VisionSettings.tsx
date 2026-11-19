import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { Toggle } from '../../components/ui'
import { logged } from '../../lib/report'
import { fmtCount } from '../../lib/format'
import { Choice, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { mac, refreshVision, useVision } from './actions'

/** Settings › AI Models › Captions & text: background captioning / text recognition with Florence-2 (opt-in). */
export function VisionSettings() {
  const s = useSettings()
  const st = useVision((v) => v.status)
  useEffect(() => void refreshVision().catch(logged('ai.vision.status')), [])
  if (!s) return null
  const off = !st?.installed
  const hint = off ? t('ai.vision.settings.needsModel', { name: st?.modelName ?? 'Florence-2' }) : null
  return (
    <Group title={t('ai.vision.settings.title')}>
      <Field label={t('ai.vision.settings.captions', { mac })} description={hint ?? t('ai.vision.settings.captionsDesc')}>
        <Toggle
          checked={s['ai.localCaptions']}
          disabled={off}
          onChange={(v) => void setSetting('ai.localCaptions', v)}
          label={t('ai.vision.settings.captions', { mac })}
        />
      </Field>
      <Choice<'short' | 'detailed'>
        label={t('ai.vision.settings.detail')}
        value={s['ai.captionDetail']}
        disabled={off}
        onChange={(v) => void setSetting('ai.captionDetail', v)}
        options={[
          { id: 'detailed', title: t('ai.vision.settings.detailed'), description: t('ai.vision.settings.detailedDesc') },
          { id: 'short', title: t('ai.vision.settings.short'), description: t('ai.vision.settings.shortDesc') }
        ]}
      />
      <Field label={t('ai.vision.settings.ocr')} description={hint ?? t('ai.vision.settings.ocrDesc')}>
        <Toggle checked={s['ai.ocr']} disabled={off} onChange={(v) => void setSetting('ai.ocr', v)} label={t('ai.vision.settings.ocr')} />
      </Field>
      {st?.installed && (
        <Field
          label={t('ai.vision.settings.progress')}
          description={t('ai.vision.settings.progressDesc', {
            captioned: fmtCount(st.captioned),
            withText: fmtCount(st.withText),
            pending: fmtCount(st.pendingCaptions + st.pendingOcr),
            pendingN: st.pendingCaptions + st.pendingOcr
          })}
        />
      )}
    </Group>
  )
}

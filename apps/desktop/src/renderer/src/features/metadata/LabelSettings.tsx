import { t } from '@shared/i18n'
import { useEffect, useState } from 'react'
import type { ColorLabel } from '@shared/types'
import type { XmpStatusDTO } from '@shared/contract/tags'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, COLOR_LABELS, Input, LABEL_COLORS } from '../../components/ui'
import { Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { run } from '../organize/data'
import { deleteLabel, newCustomLabel, renameLabel, useCustomLabels } from './data'

/** Settings › Metadata additions: colour label names (RATE-02), custom labels (RATE-05), sidecar conflicts (META-06). */

function LabelNameInput({
  label,
  value,
  taken,
  onSave
}: {
  label: ColorLabel
  value: string
  /** The name is already used by another colour (case-insensitive). */
  taken: (name: string) => boolean
  onSave: (v: string) => void
}) {
  const [text, setText] = useState(value)
  const [synced, setSynced] = useState(value)
  if (synced !== value) {
    setSynced(value)
    setText(value)
  }
  const name = text.trim()
  const duplicate = !!name && name !== value && taken(name)
  return (
    <div className="flex flex-col items-end gap-0.5">
      <label className="flex items-center gap-2">
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: LABEL_COLORS[label] }} />
        <Input
          value={text}
          maxLength={60}
          aria-label={t('metadata.settings.labelName', { label })}
          aria-invalid={duplicate || undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => (!name ? setText(value) : name !== value && !duplicate && onSave(name))}
          className="w-36"
        />
      </label>
      {duplicate && <span className="text-[11px] text-err">{t('metadata.settings.colorNameTaken', { name })}</span>}
    </div>
  )
}

function ConflictsGroup() {
  const [status, setStatus] = useState<XmpStatusDTO | null>(null)
  useEffect(() => {
    const load = () => void rpc('xmp.status', {}).then(setStatus).catch(logged('settings.xmpStatus'))
    load()
    return onEvent('photo.changed', load)
  }, [])
  if (!status?.conflicts) return null
  const all = async (action: 'keep' | 'file' | 'merge') => {
    const ids = await rpc('xmp.conflictPhotos', {})
    await run(() => rpc('xmp.resolve', { sel: { include: ids }, action, field: action === 'merge' ? 'keywords' : undefined }))
  }
  const show = async () => {
    const ids = await rpc('xmp.conflictPhotos', {})
    const label = t('metadata.settings.conflictsSource')
    useApp.getState().go({ view: 'browse', source: { kind: 'ids', ids, label }, label })
  }
  return (
    <Group title={t('metadata.settings.conflictsTitle')}>
      <Field label={t('metadata.settings.conflictsCount', { count: status.conflicts })} description={t('metadata.settings.conflictsDetail')}>
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" onClick={() => void show()}>
            {t('metadata.settings.showPhotos')}
          </Button>
          <Button size="sm" onClick={() => void all('keep')}>
            {t('metadata.keepCkValues')}
          </Button>
          <Button size="sm" onClick={() => void all('file')}>
            {t('metadata.useFileValues')}
          </Button>
          <Button size="sm" onClick={() => void all('merge')}>
            {t('metadata.mergeKeywords')}
          </Button>
        </div>
      </Field>
    </Group>
  )
}

export function LabelSettings() {
  const s = useSettings()
  const labels = useCustomLabels()
  if (!s) return null
  const names = s['metadata.labelNames']
  return (
    <>
      <Group title={t('metadata.settings.colorNamesTitle')}>
        <Field label={t('metadata.settings.colorNames')} description={t('metadata.settings.colorNamesDetail')}>
          <div className="flex flex-col gap-1.5">
            {COLOR_LABELS.map((l) => (
              <LabelNameInput
                key={l}
                label={l}
                value={names[l]}
                taken={(name) => COLOR_LABELS.some((o) => o !== l && names[o].toLowerCase() === name.toLowerCase())}
                onSave={(v) => void setSetting('metadata.labelNames', { ...names, [l]: v })}
              />
            ))}
          </div>
        </Field>
      </Group>
      <Group
        title={t('metadata.settings.customTitle')}
        right={
          <Button size="sm" onClick={() => void newCustomLabel(false)}>
            {t('metadata.settings.newLabel')}
          </Button>
        }
      >
        <Field label={t('metadata.settings.custom')} description={t('metadata.settings.customDetail')}>
          <div className="flex min-w-48 flex-col gap-1">
            {labels.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="text-[11px] text-faint tabular">{l.count}</span>
                <Button size="sm" variant="ghost" onClick={() => void renameLabel(l)}>
                  {t('common.rename')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void deleteLabel(l)}>
                  {t('common.delete')}
                </Button>
              </div>
            ))}
            {!labels.length && <span className="text-[12px] text-muted">{t('metadata.settings.noCustom')}</span>}
          </div>
        </Field>
      </Group>
      <ConflictsGroup />
    </>
  )
}

import { useState } from 'react'
import {
  FACE_THRESHOLD_MAX,
  FACE_THRESHOLD_MIN,
  FACE_THRESHOLD_PRESETS,
  type FaceEmbedderId,
  type FacePreset,
  type FaceThresholds,
  type PeopleSummaryDTO
} from '@shared/contract/people'
import type { Settings } from '@shared/contract/settings'
import { native, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Toggle } from '../../components/ui'
import { Badge, Choice, Field, Group, externalLink } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { act, useSummary } from './data'
import { pct } from './logic'
import { t, type MessageKey } from '@shared/i18n'
import { empty, rich } from '../../lib/rich'

type ThresholdTable = Settings['faces.thresholds']

const presetTable = (p: FacePreset): ThresholdTable => ({
  'sface-2021dec': FACE_THRESHOLD_PRESETS['sface-2021dec'][p],
  'auraface-v1': FACE_THRESHOLD_PRESETS['auraface-v1'][p]
})

/** Thresholds recognition uses now: the preset's table, or the custom numbers. */
function effectiveThresholds(s: Settings): ThresholdTable {
  const p = s['faces.preset']
  return p === 'custom' ? s['faces.thresholds'] : presetTable(p)
}

/** Choosing a preset writes its numbers (so the advanced editor shows them); 'custom' keeps the current ones. */
async function choosePreset(s: Settings, p: Settings['faces.preset']): Promise<void> {
  await setSetting('faces.thresholds', p === 'custom' ? effectiveThresholds(s) : presetTable(p))
  await setSetting('faces.preset', p)
}

const THRESHOLD_FIELDS: { key: keyof FaceThresholds; label: MessageKey; description: MessageKey }[] = [
  { key: 'auto', label: 'people.settings.thresholds.auto', description: 'people.settings.thresholds.autoDesc' },
  { key: 'suggest', label: 'people.settings.thresholds.suggest', description: 'people.settings.thresholds.suggestDesc' },
  { key: 'cluster', label: 'people.settings.thresholds.cluster', description: 'people.settings.thresholds.clusterDesc' }
]

/** One threshold: typed freely, saved on Enter / blur when valid (else reverts). Editing switches to 'Custom'. */
function ThresholdInput({ s, model, field }: { s: Settings; model: FaceEmbedderId; field: keyof FaceThresholds }) {
  const table = effectiveThresholds(s)
  const value = table[model][field]
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const v = Number(draft)
    setDraft(null)
    if (draft === null || !Number.isFinite(v) || v === value) return
    const next = { ...table[model], [field]: Math.round(v * 1000) / 1000 }
    const values = [next.auto, next.suggest, next.cluster]
    if (values.some((x) => x < FACE_THRESHOLD_MIN || x > FACE_THRESHOLD_MAX) || next.suggest > next.auto) return
    void setSetting('faces.thresholds', { ...table, [model]: next }).then(() => setSetting('faces.preset', 'custom'))
  }
  return (
    <Input
      type="number"
      min={FACE_THRESHOLD_MIN}
      max={FACE_THRESHOLD_MAX}
      step={0.01}
      value={draft ?? String(value)}
      disabled={!s['faces.enabled']}
      aria-label={t(THRESHOLD_FIELDS.find((f) => f.key === field)!.label)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') setDraft(null)
      }}
      className="w-20 text-right tabular"
    />
  )
}

/** Turning on high accuracy re-indexes every face: ask first (Re-index now / Later). */
async function setHighAccuracy(on: boolean, summary: PeopleSummaryDTO | null): Promise<void> {
  const faces = summary?.hq.total ?? 0
  if (!on || !summary || !faces) return setSetting('faces.highAccuracy', on)
  const r = await native('dialog.confirm', {
    message: t('people.settings.hqMessage'),
    detail: t('people.settings.hqDetail', { bytes: fmtBytes(summary.hq.bytes), faces: fmtCount(faces) }),
    buttons: [t('people.settings.reindexNow'), t('people.settings.later'), t('common.cancel')]
  })
  if (r !== 0 && r !== 1) return
  await act(() => rpc('people.hqReindex', { defer: r === 1 }), r === 0 ? t('people.toast.reindexing') : t('people.toast.reindexPostponed'), false)
  await setSetting('faces.highAccuracy', true)
}

/** Two-stage indexing status: AuraFace download, then background re-embedding. */
export function HqProgress({ summary, compact }: { summary: PeopleSummaryDTO; compact?: boolean }) {
  const { hq } = summary
  if (!summary.enabled || !hq.enabled) return null
  if (hq.installing)
    return (
      <div className="mb-4 max-w-md text-[12px] text-muted">
        {t('people.settings.downloading', { pct: hq.progress !== null ? pct(hq.progress) : '' })}
        <Progress value={hq.progress ?? 0} />
      </div>
    )
  if (!hq.installed || !hq.total || hq.done >= hq.total)
    return compact ? null : <div className="text-[12px] text-muted">{hq.installed ? t('people.settings.allHq') : t('people.settings.notDownloaded')}</div>
  if (hq.deferred)
    return (
      <div className="mb-4 flex max-w-md items-center gap-3 text-[12px] text-muted">
        <span className="flex-1">{t('people.settings.postponed', { count: fmtCount(hq.total - hq.done) })}</span>
        <Button size="sm" onClick={() => void act(() => rpc('people.hqReindex', { defer: false }), t('people.toast.reindexing'), false)}>
          {t('people.settings.reindexNow')}
        </Button>
      </div>
    )
  return (
    <div className="mb-4 max-w-md text-[12px] text-muted">
      {t('people.settings.improving', { done: fmtCount(hq.done), total: fmtCount(hq.total) })}
      <Progress value={hq.done / hq.total} />
    </div>
  )
}

export function FacesSettings() {
  const s = useSettings()
  const { data: summary } = useSummary()
  const [advanced, setAdvanced] = useState(false)
  if (!s) return null
  const showAdvanced = advanced || s['faces.preset'] === 'custom'
  const sidecar = s['metadata.writePolicy'] === 'sidecar'
  const deleteAll = async () => {
    const ok = await native('dialog.confirm', {
      message: t('people.settings.deleteAllMessage'),
      detail: t('people.settings.deleteAllDetail', { count: fmtCount(summary?.people ?? 0) }),
      buttons: [t('people.settings.deleteAllButton'), t('common.cancel')],
      destructive: true
    })
    if (ok === 0) await act(() => rpc('people.deleteAllData', {}), t('people.toast.allDeleted'), false)
  }
  return (
    <div>
      <Group title={t('people.settings.groupRecognition')}>
        <Field label={t('people.settings.recognise')} description={t('people.settings.recogniseDesc')}>
          <Toggle checked={s['faces.enabled']} onChange={(v) => void setSetting('faces.enabled', v)} label={t('people.settings.recognise')} />
        </Field>
        <div className="px-4 py-3">
          <div className="mb-1 text-[13px]">{t('people.settings.matching')}</div>
          <Choice
            label={t('people.settings.matchingPreset')}
            value={s['faces.preset']}
            onChange={(v) => void choosePreset(s, v)}
            disabled={!s['faces.enabled']}
            options={[
              { id: 'strict', title: t('people.settings.strict'), description: t('people.settings.strictDesc') },
              { id: 'balanced', title: t('people.settings.balanced'), description: t('people.settings.balancedDesc') },
              { id: 'loose', title: t('people.settings.loose'), description: t('people.settings.looseDesc') },
              { id: 'custom', title: t('people.settings.custom'), description: t('people.settings.customDesc') }
            ]}
          />
          <button className="mt-1 text-[12px] text-accent hover:underline" onClick={() => setAdvanced(!showAdvanced)}>
            {showAdvanced ? t('people.settings.hideThresholds') : t('people.settings.showThresholds')}
          </button>
        </div>
        {showAdvanced && (
          <div className="px-4 pb-3">
            <div className="mb-1 grid grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-2">
              <span />
              <span className="w-20 text-right text-[11px] text-faint">{t('people.settings.fast')}</span>
              <span className="w-20 text-right text-[11px] text-faint">{t('people.settings.highAccuracy')}</span>
              {THRESHOLD_FIELDS.map((f) => (
                <div key={f.key} className="contents">
                  <span className="min-w-0">
                    <span className="block text-[13px]">{t(f.label)}</span>
                    <span className="block text-[12px] leading-[1.45] text-muted">{t(f.description)}</span>
                  </span>
                  <ThresholdInput s={s} model="sface-2021dec" field={f.key} />
                  <ThresholdInput s={s} model="auraface-v1" field={f.key} />
                </div>
              ))}
            </div>
            <div className="text-[11px] text-faint">{t('people.settings.thresholdNote', { min: FACE_THRESHOLD_MIN, max: FACE_THRESHOLD_MAX })}</div>
          </div>
        )}
        {summary && summary.enabled && (
          <Field
            label={t('people.settings.status')}
            description={t('people.settings.statusDesc', {
              model: summary.activeModel === 'auraface-v1' ? t('people.settings.modelHq') : t('people.settings.modelFast')
            })}
          >
            <span className="text-[12px] text-muted tabular">
              {t('people.settings.statusCounts', {
                faces: fmtCount(summary.faces),
                people: fmtCount(summary.people),
                groups: fmtCount(summary.unknownClusters)
              })}
            </span>
          </Field>
        )}
      </Group>
      <Group title={t('people.settings.groupModel')}>
        <Field
          label={
            <span className="flex items-center gap-2">
              {t('people.settings.highAccuracy')}{' '}
              {summary?.hq.installed ? (
                <Badge tone="ok">{t('people.settings.installed')}</Badge>
              ) : summary?.hq.installing ? (
                <Badge tone="accent">{t('people.settings.downloadingBadge')}</Badge>
              ) : null}
            </span>
          }
          description={
            <>
              {rich('people.settings.modelDesc', {
                bytes: summary ? fmtBytes(summary.hq.bytes) : t('people.settings.bytesUnknown'),
                license: summary?.hq.license || 'Apache-2.0',
                link: summary?.hq.licenseUrl ? externalLink(summary.hq.licenseUrl) : empty
              })}
            </>
          }
        >
          <Toggle
            checked={s['faces.highAccuracy']}
            onChange={(v) => void setHighAccuracy(v, summary)}
            label={t('people.settings.highAccuracy')}
            disabled={!s['faces.enabled']}
          />
        </Field>
        {summary && (
          <div className="px-4 pb-3">
            <HqProgress summary={summary} />
          </div>
        )}
        <Field label={t('people.settings.detection')} description={t('people.settings.detectionDesc')}>
          <input
            type="range"
            min={0.3}
            max={0.95}
            step={0.05}
            value={s['faces.detScore']}
            onChange={(e) => void setSetting('faces.detScore', Number(e.target.value))}
            aria-label={t('people.settings.detectionThreshold')}
            className="w-32 accent-[var(--ck-accent)]"
          />
          <span className="w-8 text-[12px] text-muted tabular">{s['faces.detScore'].toFixed(2)}</span>
        </Field>
      </Group>
      <Group title={t('people.settings.groupPrivacy')}>
        <Field
          label={t('people.settings.encrypt')}
          description={
            summary && !summary.encryption.keyAvailable
              ? t('people.settings.encryptNoKey')
              : summary
                ? t('people.settings.encryptDescCounts', {
                    encrypted: fmtCount(summary.encryption.encrypted),
                    plain: fmtCount(summary.encryption.plain)
                  })
                : t('people.settings.encryptDesc')
          }
        >
          <Toggle checked={s['faces.encryptVectors']} onChange={(v) => void setSetting('faces.encryptVectors', v)} label={t('people.settings.encrypt')} />
        </Field>
        {summary?.enabled && summary.encryption.foreignKey && (
          <Field
            label={
              <span className="flex items-center gap-2">
                {t('people.settings.foreignKey')} <Badge tone="warn">{t('catalogs.settings.title')}</Badge>
              </span>
            }
            description={t('people.settings.foreignKeyDesc')}
          >
            <Button
              size="sm"
              onClick={() =>
                void act(
                  () => rpc('people.reindexUnreadable', {}),
                  (r) => t('people.settings.foreignKeyQueued', { count: r.photos }),
                  false
                )
              }
            >
              {t('people.settings.foreignKeyButton')}
            </Button>
          </Field>
        )}
        <Field label={t('people.settings.writeXmp')} description={sidecar ? t('people.settings.writeXmpDesc') : t('people.settings.writeXmpUnavailable')}>
          <Toggle
            checked={s['faces.writeXmpRegions']}
            disabled={!sidecar}
            onChange={(v) => void setSetting('faces.writeXmpRegions', v)}
            label={t('people.settings.writeXmp')}
          />
        </Field>
        <Field label={t('people.settings.deleteAll')} description={t('people.settings.deleteAllDesc')}>
          <Button variant="danger" size="sm" onClick={() => void deleteAll()}>
            {t('people.settings.deleteButton')}
          </Button>
        </Field>
      </Group>
      {summary?.enabled && (
        <Button size="sm" variant="ghost" onClick={() => useApp.getState().go({ view: 'people', label: t('people.nav.people') })}>
          {t('people.settings.openPeople')}
        </Button>
      )}
    </div>
  )
}

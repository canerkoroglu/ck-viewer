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
import { Badge, Choice, ExternalLink, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { act, useSummary } from './data'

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

const THRESHOLD_FIELDS: { key: keyof FaceThresholds; label: string; description: string }[] = [
  { key: 'auto', label: 'Auto-assign', description: 'Match score at which a face is named automatically (with a clear lead and ≥ 3 confirmed faces).' },
  { key: 'suggest', label: 'Suggest', description: 'Match score at which a face is offered for review. Must not be above auto-assign.' },
  { key: 'cluster', label: 'Group unknown faces', description: 'Similarity at which unnamed faces join a group.' }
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
      aria-label={THRESHOLD_FIELDS.find((f) => f.key === field)!.label}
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
    message: 'Re-index faces with the high-accuracy model?',
    detail:
      `AuraFace (${fmtBytes(summary.hq.bytes)} download) re-embeds all ${fmtCount(faces)} faces in the background. On a large library this takes a long time and keeps the AI engine busy. ` +
      'Until it finishes, recognition keeps using the current model; then groups and suggestions are refined. Confirmed names never change. ' +
      'It can be paused in the Job Center and resumes after restarts. With “Later”, the model is downloaded and re-indexing waits until you start it here.',
    buttons: ['Re-index Now', 'Later', 'Cancel']
  })
  if (r !== 0 && r !== 1) return
  await act(() => rpc('people.hqReindex', { defer: r === 1 }), r === 0 ? 'Re-indexing faces in the background' : 'Re-indexing postponed', false)
  await setSetting('faces.highAccuracy', true)
}

/** Two-stage indexing status: AuraFace download, then background re-embedding. */
export function HqProgress({ summary, compact }: { summary: PeopleSummaryDTO; compact?: boolean }) {
  const { hq } = summary
  if (!summary.enabled || !hq.enabled) return null
  if (hq.installing)
    return (
      <div className="mb-4 max-w-md text-[12px] text-muted">
        Downloading the high-accuracy face model… {hq.progress !== null ? `${Math.round(hq.progress * 100)}%` : ''}
        <Progress value={hq.progress ?? 0} />
      </div>
    )
  if (!hq.installed || !hq.total || hq.done >= hq.total)
    return compact ? null : <div className="text-[12px] text-muted">{hq.installed ? 'All faces use the high-accuracy model.' : 'Not downloaded yet.'}</div>
  if (hq.deferred)
    return (
      <div className="mb-4 flex max-w-md items-center gap-3 text-[12px] text-muted">
        <span className="flex-1">
          Re-indexing {fmtCount(hq.total - hq.done)} faces with the high-accuracy model is postponed; recognition uses the fast model meanwhile.
        </span>
        <Button size="sm" onClick={() => void act(() => rpc('people.hqReindex', { defer: false }), 'Re-indexing faces in the background', false)}>
          Re-index Now
        </Button>
      </div>
    )
  return (
    <div className="mb-4 max-w-md text-[12px] text-muted">
      Improving recognition in the background · {fmtCount(hq.done)} / {fmtCount(hq.total)} faces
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
      message: 'Delete all face data?',
      detail: `All faces, ${fmtCount(summary?.people ?? 0)} named people, groups, and face vectors are removed from this catalog and the databases are compacted. Face recognition is turned off. XMP files are not changed. This cannot be undone.`,
      buttons: ['Delete All Face Data', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await act(() => rpc('people.deleteAllData', {}), 'All face data deleted', false)
  }
  return (
    <div>
      <Group title="Face recognition">
        <Field
          label="Recognise faces"
          description="Finds faces and groups the same person across your library. Everything is computed and stored on this Mac — face data never leaves it. Named faces from XMP (Lightroom, digiKam, Windows Photo Gallery, ACDSee) are imported either way."
        >
          <Toggle checked={s['faces.enabled']} onChange={(v) => void setSetting('faces.enabled', v)} label="Recognise faces" />
        </Field>
        <div className="px-4 py-3">
          <div className="mb-1 text-[13px]">Matching</div>
          <Choice
            label="Matching preset"
            value={s['faces.preset']}
            onChange={(v) => void choosePreset(s, v)}
            disabled={!s['faces.enabled']}
            options={[
              { id: 'strict', title: 'Strict', description: 'Fewer automatic matches; more to review.' },
              { id: 'balanced', title: 'Balanced', description: 'Recommended.' },
              { id: 'loose', title: 'Loose', description: 'More automatic matches; occasional mix-ups.' },
              { id: 'custom', title: 'Custom', description: 'Your own thresholds (below).' }
            ]}
          />
          <button className="mt-1 text-[12px] text-accent hover:underline" onClick={() => setAdvanced(!showAdvanced)}>
            {showAdvanced ? 'Hide thresholds' : 'Thresholds…'}
          </button>
        </div>
        {showAdvanced && (
          <div className="px-4 pb-3">
            <div className="mb-1 grid grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-2">
              <span />
              <span className="w-20 text-right text-[11px] text-faint">Fast (SFace)</span>
              <span className="w-20 text-right text-[11px] text-faint">High accuracy</span>
              {THRESHOLD_FIELDS.map((f) => (
                <div key={f.key} className="contents">
                  <span className="min-w-0">
                    <span className="block text-[13px]">{f.label}</span>
                    <span className="block text-[12px] leading-[1.45] text-muted">{f.description}</span>
                  </span>
                  <ThresholdInput s={s} model="sface-2021dec" field={f.key} />
                  <ThresholdInput s={s} model="auraface-v1" field={f.key} />
                </div>
              ))}
            </div>
            <div className="text-[11px] text-faint">
              Cosine-similarity scores ({FACE_THRESHOLD_MIN}–{FACE_THRESHOLD_MAX}); higher is stricter. Changes re-score open faces; confirmed names never
              change.
            </div>
          </div>
        )}
        {summary && summary.enabled && (
          <Field
            label="Status"
            description={`Recognition uses ${summary.activeModel === 'auraface-v1' ? 'AuraFace (high accuracy)' : 'SFace (fast, bundled)'}.`}
          >
            <span className="text-[12px] text-muted tabular">
              {fmtCount(summary.faces)} faces · {fmtCount(summary.people)} people · {fmtCount(summary.unknownClusters)} unknown groups
            </span>
          </Field>
        )}
      </Group>
      <Group title="Model">
        <Field
          label={
            <span className="flex items-center gap-2">
              High accuracy{' '}
              {summary?.hq.installed ? <Badge tone="ok">Installed</Badge> : summary?.hq.installing ? <Badge tone="accent">Downloading</Badge> : null}
            </span>
          }
          description={
            <>
              Faces are grouped instantly with the bundled SFace model; AuraFace v1 ({summary ? fmtBytes(summary.hq.bytes) : '≈ 260 MB'} download,{' '}
              {summary?.hq.license || 'Apache-2.0'}) then re-indexes them in the background — when faces already exist you are asked first — and refines groups
              and suggestions. Confirmed names are never changed. {summary?.hq.licenseUrl && <ExternalLink href={summary.hq.licenseUrl}>License</ExternalLink>}
            </>
          }
        >
          <Toggle checked={s['faces.highAccuracy']} onChange={(v) => void setHighAccuracy(v, summary)} label="High accuracy" disabled={!s['faces.enabled']} />
        </Field>
        {summary && (
          <div className="px-4 pb-3">
            <HqProgress summary={summary} />
          </div>
        )}
        <Field
          label="Detection sensitivity"
          description="Lower finds more (smaller, blurrier) faces but also more false detections. Applies to newly indexed photos."
        >
          <input
            type="range"
            min={0.3}
            max={0.95}
            step={0.05}
            value={s['faces.detScore']}
            onChange={(e) => void setSetting('faces.detScore', Number(e.target.value))}
            aria-label="Detection threshold"
            className="w-32 accent-[var(--ck-accent)]"
          />
          <span className="w-8 text-[12px] text-muted tabular">{s['faces.detScore'].toFixed(2)}</span>
        </Field>
      </Group>
      <Group title="Privacy">
        <Field
          label="Encrypt face data"
          description={
            summary && !summary.encryption.keyAvailable
              ? 'The macOS Keychain is not available, so face vectors are stored unencrypted.'
              : `Face vectors are encrypted with AES-256-GCM using a key kept in the macOS Keychain.${summary ? ` ${fmtCount(summary.encryption.encrypted)} encrypted · ${fmtCount(summary.encryption.plain)} not encrypted.` : ''}`
          }
        >
          <Toggle checked={s['faces.encryptVectors']} onChange={(v) => void setSetting('faces.encryptVectors', v)} label="Encrypt face data" />
        </Field>
        <Field
          label="Write face names to XMP"
          description={
            sidecar
              ? 'Saves named faces as MWG face regions in XMP sidecars so other apps (Lightroom, digiKam) see them.'
              : 'Available when metadata is written to XMP sidecars (Settings › Metadata).'
          }
        >
          <Toggle
            checked={s['faces.writeXmpRegions']}
            disabled={!sidecar}
            onChange={(v) => void setSetting('faces.writeXmpRegions', v)}
            label="Write face names to XMP"
          />
        </Field>
        <Field label="Delete all face data" description="Removes faces, people, groups, and face vectors, and compacts the databases.">
          <Button variant="danger" size="sm" onClick={() => void deleteAll()}>
            Delete…
          </Button>
        </Field>
      </Group>
      {summary?.enabled && (
        <Button size="sm" variant="ghost" onClick={() => useApp.getState().go({ view: 'people', label: 'People' })}>
          Open People
        </Button>
      )}
    </div>
  )
}

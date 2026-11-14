import type { PeopleSummaryDTO } from '@shared/contract/people'
import { native, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Progress, Toggle } from '../../components/ui'
import { Badge, Choice, ExternalLink, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { act, useSummary } from './data'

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
  if (!s) return null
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
            onChange={(v) => void setSetting('faces.preset', v)}
            disabled={!s['faces.enabled']}
            options={[
              { id: 'strict', title: 'Strict', description: 'Fewer automatic matches; more to review.' },
              { id: 'balanced', title: 'Balanced', description: 'Recommended.' },
              { id: 'loose', title: 'Loose', description: 'More automatic matches; occasional mix-ups.' }
            ]}
          />
        </div>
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
              {summary?.hq.license || 'Apache-2.0'}) then re-indexes them in the background and silently refines groups and suggestions. Confirmed names are
              never changed. {summary?.hq.licenseUrl && <ExternalLink href={summary.hq.licenseUrl}>License</ExternalLink>}
            </>
          }
        >
          <Toggle
            checked={s['faces.highAccuracy']}
            onChange={(v) => void setSetting('faces.highAccuracy', v)}
            label="High accuracy"
            disabled={!s['faces.enabled']}
          />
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

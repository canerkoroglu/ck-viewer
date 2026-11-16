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

function LabelNameInput({ label, value, onSave }: { label: ColorLabel; value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value)
  const [synced, setSynced] = useState(value)
  if (synced !== value) {
    setSynced(value)
    setText(value)
  }
  return (
    <label className="flex items-center gap-2">
      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: LABEL_COLORS[label] }} />
      <Input
        value={text}
        maxLength={60}
        aria-label={`${label} label name`}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (text.trim() ? text.trim() !== value && onSave(text.trim()) : setText(value))}
        className="w-36"
      />
    </label>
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
    useApp.getState().go({ view: 'browse', source: { kind: 'ids', ids, label: 'Metadata conflicts' }, label: 'Metadata conflicts' })
  }
  return (
    <Group title="Sidecar conflicts">
      <Field
        label={`${status.conflicts} photo${status.conflicts === 1 ? '' : 's'} with conflicts`}
        description="Another app changed these fields in the XMP sidecar while they were also edited in CK Viewer. They are not overwritten until you choose. Decide per photo in the inspector, or for all of them here."
      >
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" onClick={() => void show()}>
            Show Photos
          </Button>
          <Button size="sm" onClick={() => void all('keep')}>
            Keep CK Values
          </Button>
          <Button size="sm" onClick={() => void all('file')}>
            Use File Values
          </Button>
          <Button size="sm" onClick={() => void all('merge')}>
            Merge Keywords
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
      <Group title="Color label names">
        <Field
          label="Names written to XMP"
          description="Written as the XMP label (xmp:Label) and recognised when reading sidecars. Match the names your other apps use, e.g. Lightroom’s label set. Changing a name rewrites the label in existing sidecars."
        >
          <div className="flex flex-col gap-1.5">
            {COLOR_LABELS.map((l) => (
              <LabelNameInput key={l} label={l} value={names[l]} onSave={(v) => void setSetting('metadata.labelNames', { ...names, [l]: v })} />
            ))}
          </div>
        </Field>
      </Group>
      <Group
        title="Custom labels"
        right={
          <Button size="sm" onClick={() => void newCustomLabel(false)}>
            New Label…
          </Button>
        }
      >
        <Field
          label="Your own labels"
          description="Stored only in the catalog (never written to files). Assign them from the inspector or the photo context menu; filter with the Labels sidebar section or the “Custom label” smart-album rule."
        >
          <div className="flex min-w-48 flex-col gap-1">
            {labels.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="text-[11px] text-faint tabular">{l.count}</span>
                <Button size="sm" variant="ghost" onClick={() => void renameLabel(l)}>
                  Rename
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void deleteLabel(l)}>
                  Delete
                </Button>
              </div>
            ))}
            {!labels.length && <span className="text-[12px] text-muted">No custom labels yet.</span>}
          </div>
        </Field>
      </Group>
      <ConflictsGroup />
    </>
  )
}

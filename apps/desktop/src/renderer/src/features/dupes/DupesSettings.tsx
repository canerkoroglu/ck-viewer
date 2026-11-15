import { useState } from 'react'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Toggle } from '../../components/ui'
import { Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'

/** Settings → Duplicates: automatic rescans and detection thresholds. */
export function DupesSettings() {
  const s = useSettings()
  const [busy, setBusy] = useState(false)
  if (!s) return <Field label="Loading…" />
  const scan = async () => {
    setBusy(true)
    try {
      const r = await rpc('dupes.scan', {})
      useApp.getState().toast(`${fmtCount(r.groups)} duplicate ${r.groups === 1 ? 'group' : 'groups'} found`, 'success')
    } catch (e) {
      toastError(e, 'dupes.scan')
    } finally {
      setBusy(false)
    }
  }
  const windows = [1, 2, 5, 10, 30, 60, 240]
  return (
    <Group title="Duplicates">
      <Field
        label="Find duplicates automatically"
        description="Rescans in the background when new photos are hashed, thumbnailed or indexed. Nothing is deleted without you."
      >
        <Toggle checked={s['dupes.autoScan']} onChange={(v) => void setSetting('dupes.autoScan', v)} label="Find duplicates automatically" />
      </Field>
      <Field
        label="Visual duplicate tolerance"
        description="How different (in perceptual-hash bits of 64) a resized or re-encoded copy may look. Higher finds more, with more false matches."
      >
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={8}
            step={1}
            value={s['dupes.contentDistance']}
            onChange={(e) => void setSetting('dupes.contentDistance', Number(e.target.value))}
            aria-label="Visual duplicate tolerance"
            className="w-32"
          />
          <span className="w-12 tabular-nums">{s['dupes.contentDistance']} bits</span>
        </div>
      </Field>
      <Field label="Similar shots: similarity" description="AI image-embedding similarity for burst / near-identical shots (needs semantic search).">
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0.85}
            max={0.995}
            step={0.005}
            value={s['dupes.nearThreshold']}
            onChange={(e) => void setSetting('dupes.nearThreshold', Number(e.target.value))}
            aria-label="Similar shots similarity"
            className="w-32"
          />
          <span className="w-12 tabular-nums">{(s['dupes.nearThreshold'] * 100).toFixed(1)}%</span>
        </div>
      </Field>
      <Field label="Similar shots: time window" description="Only photos taken within this time of each other count as similar shots.">
        <select
          className="h-7 rounded-md border border-line bg-bg px-2 text-[13px]"
          value={s['dupes.nearWindowMin']}
          onChange={(e) => void setSetting('dupes.nearWindowMin', Number(e.target.value))}
          aria-label="Similar shots time window"
        >
          {[...new Set([...windows, s['dupes.nearWindowMin']])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {m < 60 ? `${m} min` : `${m / 60} h`}
              </option>
            ))}
        </select>
      </Field>
      <Field label="Scan now" description="Run a full duplicate scan of the library.">
        <Button size="sm" onClick={() => void scan()} disabled={busy}>
          {busy ? 'Scanning…' : 'Scan Now'}
        </Button>
      </Field>
    </Group>
  )
}

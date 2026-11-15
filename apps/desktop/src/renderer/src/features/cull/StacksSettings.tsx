import { useEffect, useState } from 'react'
import type { StacksSummaryDTO } from '@shared/contract/stacks'
import { onEvent, rpc } from '../../lib/rpc'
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
  if (!s) return <Field label="Loading…" />
  const rescan = async () => {
    setBusy(true)
    try {
      const r = await rpc('stacks.rescan', {})
      setSum(r)
      useApp.getState().toast(`${r.stacks} ${r.stacks === 1 ? 'stack' : 'stacks'}`, 'success')
    } catch (e) {
      toastError(e, 'stacks.rescan')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Group
        title="Stacks"
        right={
          <Button size="sm" disabled={busy} onClick={() => void rescan()}>
            {busy ? 'Finding…' : 'Find stacks now'}
          </Button>
        }
      >
        <Field
          label="Collapse stacks in the grid"
          description="One tile per stack (the cover). Off shows both RAW and JPEG and every burst frame. Rating, flags and actions on a collapsed tile apply to the cover only — expand the stack (click its badge or press G) to act on each photo."
        >
          <Toggle checked={s['grid.collapseStacks']} onChange={(v) => void setSetting('grid.collapseStacks', v)} label="Collapse stacks" />
        </Field>
        <Field
          label="Stack RAW+JPEG pairs"
          description="A RAW and a JPEG/HEIC with the same name in the same folder become one stack. Each file keeps its own rating (Lightroom-compatible)."
        >
          <Toggle checked={s['stacks.autoRawJpeg']} onChange={(v) => void setSetting('stacks.autoRawJpeg', v)} label="Stack RAW+JPEG pairs" />
        </Field>
        <Field
          label="Stack bursts"
          description="Consecutive, similar shots from the same camera (or an iPhone burst). The sharpest shot — by face and eye focus when faces were found — is the cover."
        >
          <Toggle checked={s['stacks.autoBursts']} onChange={(v) => void setSetting('stacks.autoBursts', v)} label="Stack bursts" />
        </Field>
        <Field label="Burst gap" description="Maximum time between two frames of a burst.">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0.5}
              max={10}
              step={0.5}
              value={s['stacks.burstGapSec']}
              onChange={(e) => void setSetting('stacks.burstGapSec', Number(e.target.value))}
              aria-label="Burst gap"
              className="w-32"
            />
            <span className="w-12 tabular-nums">{s['stacks.burstGapSec']} s</span>
          </div>
        </Field>
        {sum && (
          <Field label="In this library">
            <span className="text-muted tabular-nums">
              {sum.byKind.raw_jpeg} RAW+JPEG · {sum.byKind.burst} bursts · {sum.byKind.manual} manual
            </span>
          </Field>
        )}
      </Group>
      <Group title="RAW+JPEG cover">
        <Choice
          label="RAW+JPEG cover"
          value={s['stacks.rawJpegCover']}
          onChange={(v) => void setSetting('stacks.rawJpegCover', v)}
          options={[
            { id: 'jpeg', title: 'JPEG / HEIC', description: 'The camera rendering: fast to show, matches what you saw on the camera.' },
            { id: 'raw', title: 'RAW', description: 'The raw file (decoded from sensor data where supported).' }
          ]}
        />
      </Group>
    </>
  )
}

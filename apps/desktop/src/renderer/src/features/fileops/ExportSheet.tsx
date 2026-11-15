import { useEffect, useState } from 'react'
import type { SelectionDTO } from '@shared/types'
import type { ExportInfoDTO, ExportOptions, ExportResultDTO } from '@shared/contract/fileops'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet, Tabs } from '../../components/ui'
import { Field, Select, ToggleRow } from './form'

/** Export sheet (LIB-10): originals or resized JPEGs, metadata options, progress and summary. Originals are never touched. */

const METADATA: { id: ExportOptions['metadata']; label: string; hint: string }[] = [
  { id: 'strip_gps', label: 'Include metadata, remove location', hint: 'Camera data, date, rating, keywords, title and caption; GPS removed.' },
  { id: 'all', label: 'Include all metadata', hint: 'Everything, including GPS coordinates.' },
  { id: 'none', label: 'Remove all metadata', hint: 'No EXIF/XMP/IPTC at all (RAW originals keep camera EXIF).' }
]

export function ExportSheet({ sel, onClose }: { sel: SelectionDTO; onClose: () => void }) {
  const [opts, setOpts] = useState<ExportOptions>({
    mode: 'jpeg',
    longEdge: 2048,
    quality: 85,
    metadata: 'strip_gps',
    template: '{name}',
    onConflict: 'suffix',
    sidecars: true
  })
  const [info, setInfo] = useState<ExportInfoDTO | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<ExportResultDTO | null>(null)
  const set = <K extends keyof ExportOptions>(k: K, v: ExportOptions[K]) => setOpts((o) => ({ ...o, [k]: v }))

  useEffect(() => {
    void rpc('fileops.exportInfo', { sel }).then(setInfo).catch(logged('fileops.exportInfo'))
    void rpc('settings.getAll', {})
      .then((s) => setOpts((o) => ({ ...o, ...s['export.defaults'] })))
      .catch(logged('fileops.exportDefaults'))
    return onEvent('fileops.progress', (p) => p.op === 'export' && p.message !== 'done' && setProgress({ done: p.done, total: p.total }))
  }, [sel])

  const run = async () => {
    const dest = await native('dialog.openFile', { title: 'Export to folder', directory: true })
    if (!dest) return
    setResult(null)
    setProgress({ done: 0, total: info?.count ?? 0 })
    void rpc('settings.set', {
      key: 'export.defaults',
      value: { mode: opts.mode, longEdge: opts.longEdge, quality: opts.quality, metadata: opts.metadata, template: opts.template }
    }).catch(logged('fileops.exportDefaults'))
    try {
      const r = await rpc('fileops.export', { sel, destToken: dest.token, options: opts })
      setResult(r)
      useApp
        .getState()
        .toast(
          `Exported ${r.done} ${r.done === 1 ? 'photo' : 'photos'} (${fmtBytes(r.bytes)})${r.failed ? `, ${r.failed} failed` : ''}${r.cancelled ? ' — cancelled' : ''}`,
          r.failed ? 'error' : 'success'
        )
    } catch (e) {
      toastError(e, 'fileops.export')
    } finally {
      setProgress(null)
    }
  }

  const running = progress !== null
  return (
    <Sheet
      title={`Export ${info ? `${info.count} ${info.count === 1 ? 'Photo' : 'Photos'}` : 'Photos'}`}
      onClose={() => !running && onClose()}
      width={600}
      footer={
        running ? (
          <Button onClick={() => void rpc('fileops.cancelExport', {})}>Cancel Export</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {result ? 'Done' : 'Cancel'}
            </Button>
            <Button variant="primary" disabled={!info?.count} onClick={() => void run()}>
              Choose Folder & Export…
            </Button>
          </>
        )
      }
    >
      {info && (
        <p className="mb-3 text-xs text-muted">
          {info.count} selected · {fmtBytes(info.bytes)} originals
          {info.offline ? ` · ${info.offline} offline (will be skipped)` : ''}
          {info.raw ? ` · ${info.raw} RAW` : ''}
          {info.video ? ` · ${info.video} video` : ''}
        </p>
      )}
      <Field label="Format">
        <Tabs
          value={opts.mode}
          onChange={(v) => set('mode', v)}
          tabs={[
            { id: 'jpeg', label: 'JPEG (resized)' },
            { id: 'original', label: 'Original files' }
          ]}
        />
      </Field>
      {opts.mode === 'jpeg' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Long edge (px)">
            <Input
              type="number"
              min={128}
              max={16000}
              className="w-full"
              value={opts.longEdge}
              onChange={(e) => set('longEdge', Math.max(128, Math.min(16000, Math.floor(Number(e.target.value) || 0))))}
            />
          </Field>
          <Field label={`Quality: ${opts.quality}`}>
            <input
              type="range"
              min={30}
              max={100}
              value={opts.quality}
              onChange={(e) => set('quality', Number(e.target.value))}
              className="w-full accent-accent"
            />
          </Field>
        </div>
      ) : (
        <p className="mb-3 text-xs text-muted">Originals are copied byte for byte; metadata options below edit only the copies.</p>
      )}
      <Field label="Metadata">
        <div className="space-y-1">
          {METADATA.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-start gap-2">
              <input type="radio" name="ck-export-meta" className="mt-1" checked={opts.metadata === m.id} onChange={() => set('metadata', m.id)} />
              <span>
                <span className="block text-[13px]">{m.label}</span>
                <span className="block text-[11px] text-faint">{m.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </Field>
      {opts.mode === 'original' && opts.metadata !== 'none' && (
        <ToggleRow
          label="Copy XMP sidecars"
          hint="Edits stored next to RAW files travel with the copies."
          checked={opts.sidecars}
          onChange={(v) => set('sidecars', v)}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="File names" hint="Tokens: {name} {date:YYYY-MM-DD} {time} {camera} {seq:3} {rating} {city}">
          <Input className="w-full font-mono" value={opts.template} onChange={(e) => set('template', e.target.value)} spellCheck={false} />
        </Field>
        <Field label="Existing files in the folder">
          <Select className="w-full" value={opts.onConflict} onChange={(e) => set('onConflict', e.target.value === 'skip' ? 'skip' : 'suffix')}>
            <option value="suffix">Keep both (add a number)</option>
            <option value="skip">Skip</option>
          </Select>
        </Field>
      </div>
      {running && (
        <div className="mt-2">
          <div className="mb-1 text-xs text-muted">
            Exporting {progress.done} of {progress.total}…
          </div>
          <Progress value={progress.total ? progress.done / progress.total : 0} />
        </div>
      )}
      {result && (
        <div className="mt-2 rounded-md border border-line p-2 text-xs">
          <div>
            {result.done} exported to <span className="text-fg">{result.dest}</span> · {fmtBytes(result.bytes)}
            {result.skipped ? ` · ${result.skipped} skipped` : ''}
            {result.failed ? ` · ${result.failed} failed` : ''}
            {result.cancelled ? ' · cancelled' : ''}
          </div>
          {result.errors.length > 0 && (
            <div className="mt-1 max-h-32 overflow-auto font-mono text-[11px] text-warn">
              {result.errors.map((e, i) => (
                <div key={i}>
                  {e.name}: {e.error}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  )
}

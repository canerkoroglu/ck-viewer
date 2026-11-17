import { useEffect, useState, type ReactNode } from 'react'
import type { SelectionDTO } from '@shared/types'
import { t, tRich, type MessageKey } from '@shared/i18n'
import type { ExportInfoDTO, ExportOptions, ExportResultDTO } from '@shared/contract/fileops'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet, Tabs } from '../../components/ui'
import { Field, Select, ToggleRow } from './form'

/** Export sheet (LIB-10): originals or resized JPEGs, metadata options, progress and summary. Originals are never touched. */

const METADATA: { id: ExportOptions['metadata']; label: MessageKey; hint: MessageKey }[] = [
  { id: 'strip_gps', label: 'fileops.export.metadata.stripGps', hint: 'fileops.export.metadata.stripGpsHint' },
  { id: 'all', label: 'fileops.export.metadata.all', hint: 'fileops.export.metadata.allHint' },
  { id: 'none', label: 'fileops.export.metadata.none', hint: 'fileops.export.metadata.noneHint' }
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
    const dest = await native('dialog.openFile', { title: t('fileops.export.destTitle'), directory: true })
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
          t('fileops.export.toast', { done: r.done, size: fmtBytes(r.bytes), failed: r.failed, cancelled: r.cancelled ? 'yes' : 'no' }),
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
      title={info ? t('fileops.export.title', { count: info.count }) : t('fileops.export.titleNoCount')}
      onClose={() => !running && onClose()}
      width={600}
      footer={
        running ? (
          <Button onClick={() => void rpc('fileops.cancelExport', {})}>{t('fileops.export.cancelExport')}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {result ? t('common.done') : t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!info?.count} onClick={() => void run()}>
              {t('fileops.export.chooseAndExport')}
            </Button>
          </>
        )
      }
    >
      {info && (
        <p className="mb-3 text-xs text-muted">
          {t('fileops.export.summary', { count: info.count, size: fmtBytes(info.bytes), offline: info.offline, raw: info.raw, video: info.video })}
        </p>
      )}
      <Field label={t('fileops.export.format')}>
        <Tabs
          value={opts.mode}
          onChange={(v) => set('mode', v)}
          tabs={[
            { id: 'jpeg', label: t('fileops.export.jpeg') },
            { id: 'original', label: t('fileops.export.original') }
          ]}
        />
      </Field>
      {opts.mode === 'jpeg' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('fileops.export.longEdge')}>
            <Input
              type="number"
              min={128}
              max={16000}
              className="w-full"
              value={opts.longEdge}
              onChange={(e) => set('longEdge', Math.max(128, Math.min(16000, Math.floor(Number(e.target.value) || 0))))}
            />
          </Field>
          <Field label={t('fileops.export.quality', { quality: opts.quality })}>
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
        <p className="mb-3 text-xs text-muted">{t('fileops.export.originalsNote')}</p>
      )}
      <Field label={t('fileops.export.metadataLabel')}>
        <div className="space-y-1">
          {METADATA.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-start gap-2">
              <input type="radio" name="ck-export-meta" className="mt-1" checked={opts.metadata === m.id} onChange={() => set('metadata', m.id)} />
              <span>
                <span className="block text-[13px]">{t(m.label)}</span>
                <span className="block text-[11px] text-faint">{t(m.hint)}</span>
              </span>
            </label>
          ))}
        </div>
      </Field>
      {opts.mode === 'original' && opts.metadata !== 'none' && (
        <ToggleRow label={t('fileops.export.sidecars')} hint={t('fileops.export.sidecarsHint')} checked={opts.sidecars} onChange={(v) => set('sidecars', v)} />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('fileops.export.fileNames')} hint={t('fileops.export.fileNamesHint')}>
          <Input className="w-full font-mono" value={opts.template} onChange={(e) => set('template', e.target.value)} spellCheck={false} />
        </Field>
        <Field label={t('fileops.export.existing')}>
          <Select className="w-full" value={opts.onConflict} onChange={(e) => set('onConflict', e.target.value === 'skip' ? 'skip' : 'suffix')}>
            <option value="suffix">{t('fileops.export.keepBoth')}</option>
            <option value="skip">{t('fileops.export.skip')}</option>
          </Select>
        </Field>
      </div>
      {running && (
        <div className="mt-2">
          <div className="mb-1 text-xs text-muted">{t('fileops.export.progress', { done: progress.done, total: progress.total })}</div>
          <Progress value={progress.total ? progress.done / progress.total : 0} />
        </div>
      )}
      {result && (
        <div className="mt-2 rounded-md border border-line p-2 text-xs">
          <div>
            {tRich<ReactNode>('fileops.export.result', {
              done: result.done,
              dest: (chunks) => (
                <span key="dest" className="text-fg">
                  {chunks}
                </span>
              ),
              path: result.dest,
              size: fmtBytes(result.bytes),
              skipped: result.skipped,
              failed: result.failed,
              cancelled: result.cancelled ? 'yes' : 'no'
            })}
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

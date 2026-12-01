import { useEffect, useRef, useState } from 'react'
import { HardDrive, FolderOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import type { IngestOptions, IngestPreviewDTO, IngestResultDTO, IngestSessionDTO } from '@shared/contract/ingest'
import type { CardInfo } from '@shared/native'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet } from '../../components/ui'
import { Field, ToggleRow, fmtDate } from '../fileops/form'

/** File › Import from Card, Camera or Folder: pick a source, a destination and options, preview, copy. */

const DEFAULTS: IngestOptions = { folders: '{date:YYYY}/{date:YYYY-MM-DD}', rename: null, skipDuplicates: true, eject: true }
const RENAME_EXAMPLE = '{date:YYYYMMDD}-{seq:4}'

export function IngestSheet({ card, onClose }: { card: CardInfo | null; onClose: () => void }) {
  const [cards, setCards] = useState<CardInfo[]>([])
  const [session, setSession] = useState<IngestSessionDTO | null>(null)
  const [isCard, setIsCard] = useState<string | null>(null)
  const [opts, setOpts] = useState<IngestOptions>(DEFAULTS)
  const [preview, setPreview] = useState<IngestPreviewDTO | null>(null)
  const [loading, setLoading] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<IngestResultDTO | null>(null)
  const sessionRef = useRef<string | null>(null)
  const set = <K extends keyof IngestOptions>(k: K, v: IngestOptions[K]) => setOpts((o) => ({ ...o, [k]: v }))

  const openSource = async (token: string, cardId: string | null) => {
    try {
      if (sessionRef.current) void rpc('ingest.close', { sessionId: sessionRef.current }).catch(() => undefined)
      const s = await rpc('ingest.open', { sourceToken: token })
      sessionRef.current = s.sessionId
      setSession(s)
      setIsCard(cardId)
      setPreview(null)
      setResult(null)
    } catch (e) {
      toastError(e, 'ingest.open')
    }
  }

  useEffect(() => {
    void rpc('settings.getAll', {})
      .then((s) => s['ingest.defaults'] && setOpts({ ...DEFAULTS, ...s['ingest.defaults'] }))
      .catch(logged('ingest.defaults'))
    void native('ingest.cards', {})
      .then((list) => {
        setCards(list)
        const pick = card ? list.find((c) => c.id === card.id) : list.length === 1 ? list[0] : null
        if (pick) void openSource(pick.token.token, pick.id)
      })
      .catch(logged('ingest.cards'))
    const off = onEvent('fileops.progress', (p) => p.op === 'import' && p.message !== 'done' && setProgress({ done: p.done, total: p.total }))
    return () => {
      off()
      if (sessionRef.current) void rpc('ingest.close', { sessionId: sessionRef.current }).catch(() => undefined)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per sheet
  }, [])

  // Re-plan when the options change (the source is read once per session).
  useEffect(() => {
    if (!session) return
    let live = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      rpc('ingest.preview', { sessionId: session.sessionId, options: opts })
        .then((p) => live && setPreview(p))
        .catch((e: unknown) => live && toastError(e, 'ingest.preview'))
        .finally(() => live && setLoading(false))
    }, 300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [session, opts])

  const chooseFolder = async () => {
    const tok = await native('dialog.openFile', { title: t('ingest.chooseSource'), directory: true })
    if (tok) await openSource(tok.token, null)
  }
  const chooseDest = async () => {
    if (!session) return
    const tok = await native('dialog.openFile', { title: t('ingest.chooseDest'), directory: true })
    if (!tok) return
    try {
      setSession(await rpc('ingest.setDest', { sessionId: session.sessionId, token: tok.token }))
    } catch (e) {
      toastError(e, 'ingest.setDest')
    }
  }
  const chooseBackup = async (on: boolean) => {
    if (!session) return
    try {
      if (!on) return setSession(await rpc('ingest.setBackup', { sessionId: session.sessionId, token: null }))
      const tok = await native('dialog.openFile', { title: t('ingest.chooseBackup'), directory: true })
      if (tok) setSession(await rpc('ingest.setBackup', { sessionId: session.sessionId, token: tok.token }))
    } catch (e) {
      toastError(e, 'ingest.setBackup')
    }
  }

  const run = async () => {
    if (!session) return
    setResult(null)
    setProgress({ done: 0, total: preview?.toCopy ?? 0 })
    void rpc('settings.set', { key: 'ingest.defaults', value: opts }).catch(logged('ingest.defaults'))
    try {
      const r = await rpc('ingest.run', { sessionId: session.sessionId, options: opts })
      setResult(r)
      let ejected = false
      if (isCard && opts.eject && !r.failed && !r.cancelled) ejected = await native('ingest.eject', { id: isCard }).catch(() => false)
      useApp
        .getState()
        .toast(
          t('ingest.toast', { copied: r.copied, size: fmtBytes(r.bytes), skipped: r.skipped, failed: r.failed, ejected: ejected ? 'yes' : 'no' }),
          r.failed ? 'error' : 'success'
        )
    } catch (e) {
      toastError(e, 'ingest.run')
    } finally {
      setProgress(null)
    }
  }

  const running = progress !== null
  const canRun = !!session?.dest && !!preview && !preview.templateError && preview.toCopy > 0 && !loading
  return (
    <Sheet
      title={session ? t('ingest.titleFrom', { name: session.sourceName }) : t('ingest.title')}
      onClose={() => !running && onClose()}
      width={620}
      footer={
        running ? (
          <Button onClick={() => void rpc('ingest.cancel', {})}>{t('common.cancel')}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {result ? t('common.done') : t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!canRun} onClick={() => void run()}>
              {preview && preview.toCopy > 0 ? t('ingest.importCount', { count: preview.toCopy }) : t('ingest.import')}
            </Button>
          </>
        )
      }
    >
      <Field label={t('ingest.source')}>
        <div className="flex flex-wrap items-center gap-2">
          {cards.map((c) => (
            <Button key={c.id} variant={isCard === c.id ? 'primary' : 'default'} disabled={running} onClick={() => void openSource(c.token.token, c.id)}>
              <HardDrive size={13} />
              {c.name}
            </Button>
          ))}
          <Button disabled={running} onClick={() => void chooseFolder()}>
            <FolderOpen size={13} />
            {t('ingest.chooseFolder')}
          </Button>
        </div>
        {!cards.length && !session && <span className="mt-1 block text-[11px] text-faint">{t('ingest.noCards')}</span>}
        {session && <span className="mt-1 block truncate text-[11px] text-faint">{session.source}</span>}
      </Field>
      {session && (
        <>
          <Field label={t('ingest.dest')} hint={session.dest && !session.destInLibrary ? t('ingest.destAdded') : undefined}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[13px]">{session.dest ?? t('ingest.noDest')}</span>
              <Button disabled={running} onClick={() => void chooseDest()}>
                {session.dest ? t('ingest.change') : t('ingest.choose')}
              </Button>
            </div>
          </Field>
          <Field label={t('ingest.folders')} hint={t('ingest.foldersHint')}>
            <Input className="w-full font-mono" value={opts.folders} spellCheck={false} disabled={running} onChange={(e) => set('folders', e.target.value)} />
          </Field>
          <ToggleRow
            label={t('ingest.rename')}
            hint={t('ingest.renameHint')}
            checked={opts.rename !== null}
            disabled={running}
            onChange={(v) => set('rename', v ? RENAME_EXAMPLE : null)}
          />
          {opts.rename !== null && (
            <Input
              className="mb-2 w-full font-mono"
              value={opts.rename}
              spellCheck={false}
              disabled={running}
              onChange={(e) => set('rename', e.target.value || RENAME_EXAMPLE)}
            />
          )}
          <ToggleRow
            label={t('ingest.skipDuplicates')}
            hint={t('ingest.skipDuplicatesHint')}
            checked={opts.skipDuplicates}
            disabled={running}
            onChange={(v) => set('skipDuplicates', v)}
          />
          <ToggleRow
            label={t('ingest.backup')}
            hint={session.backup ?? t('ingest.backupHint')}
            checked={!!session.backup}
            disabled={running || !session.dest}
            onChange={(v) => void chooseBackup(v)}
          />
          {isCard && <ToggleRow label={t('ingest.eject')} checked={opts.eject} disabled={running} onChange={(v) => set('eject', v)} />}
          <div className="mt-3 rounded-md border border-line bg-bg px-3 py-2 text-[12px]">
            {!preview || loading ? (
              <span className="text-muted">{t('ingest.reading')}</span>
            ) : preview.templateError ? (
              <span className="text-err">{preview.templateError}</span>
            ) : (
              <>
                <div>
                  {t('ingest.summary', {
                    files: preview.files,
                    size: fmtBytes(preview.bytes),
                    copy: preview.toCopy,
                    copySize: fmtBytes(preview.copyBytes),
                    inLibrary: preview.inLibrary,
                    atDest: preview.atDest,
                    folders: preview.folders
                  })}
                </div>
                {preview.firstTaken !== null && preview.lastTaken !== null && (
                  <div className="text-faint">
                    {t('ingest.range', {
                      from: fmtDate(preview.firstTaken + new Date().getTimezoneOffset() * 60000),
                      to: fmtDate(preview.lastTaken + new Date().getTimezoneOffset() * 60000)
                    })}
                  </div>
                )}
                {preview.sample.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 font-mono text-[11px] text-muted">
                    {preview.sample.map((s) => (
                      <li key={s.from} className="truncate">
                        {s.from} → {s.to}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </>
      )}
      {running && progress && (
        <div className="mt-3">
          <Progress value={progress.total ? progress.done / progress.total : 0} />
          <div className="mt-1 text-[11px] text-muted">{t('ingest.progress', { done: progress.done, total: progress.total })}</div>
        </div>
      )}
      {result && result.errors.length > 0 && (
        <ul className="mt-3 max-h-32 space-y-0.5 overflow-auto text-[11px] text-err">
          {result.errors.map((e, i) => (
            <li key={i}>
              {e.name}: {e.error}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}

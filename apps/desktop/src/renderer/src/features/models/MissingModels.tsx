import { useCallback, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Progress, Sheet } from '../../components/ui'
import { missingModels, sheetState } from './missing'
import { OtherWays } from './OtherWays'

/**
 * "Some AI models are missing": offered at launch, and when a feature is switched on whose model is missing. Nothing
 * is downloaded before the user agrees; the download goes on when the sheet is closed.
 */

/** Settings that put a model to use without downloading it themselves. */
const USES_MODEL = new Set(['faces.enabled', 'ai.localCaptions', 'ai.ocr'])

export function MissingModelsHost() {
  const booted = useApp((s) => s.booted)
  const tour = useApp((s) => s.tour)
  const [ids, setIds] = useState<string[] | null>(null)
  const askedAtLaunch = useRef(false)
  const close = useCallback(() => setIds(null), [])

  useEffect(() => {
    if (!booted || tour) return
    let timer = 0
    /** `atLaunch`: the question comes by itself, so it can be switched off and waits for the welcome sheet and tour. */
    const check = async (atLaunch: boolean) => {
      const s = await rpc('settings.getAll', {})
      if (!s['app.firstRunDone'] || document.querySelector('[data-first-run]')) return
      if (atLaunch) {
        if (askedAtLaunch.current || !s['ai.askMissingModels'] || s['privacy.offline']) return
        const tourToCome = !s['app.tourDone'] && (await rpc('library.listRoots', {})).some((r) => r.status !== 'removed')
        if (tourToCome) return
      }
      const missing = missingModels(await rpc('ai.models.list', {}))
      askedAtLaunch.current = true
      if (missing.length) setIds((open) => open ?? missing.map((m) => m.id))
    }
    // The delay lets the setting take effect (Core may start a download itself) and the welcome sheet close.
    const schedule = (atLaunch: boolean) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void check(atLaunch).catch(logged('models.missing')), 800)
    }
    schedule(true)
    const off = onEvent('settings.changed', ({ key, value }) => {
      if (key === 'app.firstRunDone' || key === 'app.tourDone') schedule(true)
      else if (USES_MODEL.has(key) && value === true) schedule(false)
    })
    return () => {
      off()
      window.clearTimeout(timer)
    }
  }, [booted, tour])

  return ids ? <MissingModels ids={ids} onClose={close} /> : null
}

function MissingModels({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [models, setModels] = useState<ModelStatusDTO[]>([])
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [started, setStarted] = useState(false)
  const [offline, setOffline] = useState(false)
  const [dontAsk, setDontAsk] = useState(false)
  /** Model whose other ways to install are shown; by default the first one whose download failed. */
  const [other, setOther] = useState<string | null | undefined>(undefined)

  const load = useCallback(async () => {
    const all = await rpc('ai.models.list', {})
    setModels(all.filter((m) => ids.includes(m.id)))
  }, [ids])
  useEffect(() => {
    void load().catch(logged('models.missing.load'))
    void rpc('settings.getAll', {})
      .then((s) => setOffline(s['privacy.offline']))
      .catch(logged('models.missing.settings'))
    const offs = [
      onEvent('ai.models.changed', () => void load().catch(logged('models.missing.load'))),
      onEvent('ai.models.progress', ({ id, done, total }) => setProgress((p) => ({ ...p, [id]: total ? done / total : 0 }))),
      onEvent('settings.changed', ({ key, value }) => key === 'privacy.offline' && setOffline(value === true))
    ]
    return () => offs.forEach((off) => off())
  }, [load])

  const { open, busy, done, failed, bytes } = sheetState(models, started)
  useEffect(() => {
    if (!done) return
    useApp.getState().toast(t('settings.models.missing.done'), 'success')
    onClose()
  }, [done, onClose])

  const dismiss = useCallback(() => {
    if (dontAsk) void rpc('settings.set', { key: 'ai.askMissingModels', value: false }).catch(logged('models.missing.dontAsk'))
    onClose()
  }, [dontAsk, onClose])
  const download = async () => {
    try {
      await Promise.all(open.map((m) => rpc('ai.models.install', { id: m.id })))
      await load()
      setStarted(true)
    } catch (e) {
      toastError(e, 'models.missing.install')
    }
  }
  const shown = other === undefined ? open.find((m) => m.error)?.id : other

  return (
    <Sheet
      title={t('settings.models.missing.title')}
      onClose={dismiss}
      footer={
        <>
          {!started && (
            <label className="flex flex-1 items-center gap-2 text-[12px] text-muted">
              <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
              {t('settings.models.missing.dontAsk')}
            </label>
          )}
          <Button variant="ghost" onClick={dismiss}>
            {t(busy ? 'settings.models.missing.background' : 'settings.models.missing.notNow')}
          </Button>
          {open.length > 0 && (
            <Button variant="primary" onClick={() => void download()} disabled={offline}>
              <Download size={12} /> {t(failed ? 'settings.models.missing.retry' : 'settings.models.missing.download', { size: fmtBytes(bytes) })}
            </Button>
          )}
        </>
      }
    >
      <p className="mb-3 leading-relaxed text-muted">{t('settings.models.missing.body')}</p>
      {models.map((m) => (
        <div key={m.id} className="border-t border-line py-2" data-missing-model={m.id}>
          <div className="flex items-center gap-2">
            <span className="flex-1 font-medium">{m.name}</span>
            <span className="text-[12px] text-muted tabular">
              {m.installed ? t('settings.models.installedBadge') : started && !m.installing ? t('settings.models.missing.failed') : fmtBytes(m.bytes)}
            </span>
          </div>
          <div className="text-[12px] text-muted">{t('settings.models.missing.usedFor', { task: t(`settings.models.tasksLower.${m.task}`) })}</div>
          {m.installing && (
            <div className="mt-2">
              <Progress value={progress[m.id] ?? m.progress ?? 0} />
            </div>
          )}
          {!m.installed && !m.installing && (
            <>
              {m.error && <div className="mt-1 break-words text-[12px] text-err">{t('settings.models.other.failed', { error: m.error })}</div>}
              <button
                className="mt-1 text-[12px] text-accent hover:underline"
                aria-expanded={shown === m.id}
                onClick={() => setOther(shown === m.id ? null : m.id)}
              >
                {t('settings.models.other.title')}
              </button>
              {shown === m.id && <OtherWays model={m} offline={offline} onStarted={() => setStarted(true)} />}
            </>
          )}
        </div>
      ))}
      <p className="mt-3 text-[12px] text-faint">{t(offline ? 'settings.models.missing.offline' : 'settings.models.missing.source')}</p>
    </Sheet>
  )
}

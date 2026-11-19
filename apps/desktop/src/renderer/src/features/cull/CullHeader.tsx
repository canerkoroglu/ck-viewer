import { ArrowLeft } from 'lucide-react'
import { t } from '@shared/i18n'
import { useApp } from '../../stores/app'
import { Button, Progress, Toggle } from '../../components/ui'
import type { CullProgress } from './logic'
import { useCull } from './store'

/** Culling toolbar: back, session label, progress, review preferences, finish. */
export function CullHeader({ label, sessionKey, progress }: { label: string; sessionKey: string; progress: CullProgress | null }) {
  const autoAdvance = useCull((s) => s.autoAdvance)
  const onlyUnreviewed = useCull((s) => s.onlyUnreviewed)
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-panel px-3 text-[12px]">
      <Button size="sm" variant="ghost" onClick={() => useApp.getState().goBack()} title={t('cull.header.back')}>
        <ArrowLeft size={12} /> {t('common.done')}
      </Button>
      <div className="min-w-0 max-w-[260px] truncate font-medium" title={label}>
        {label}
      </div>
      {progress && (
        <div className="flex min-w-[220px] flex-1 items-center gap-2">
          <div className="w-40">
            <Progress value={progress.total ? progress.reviewed / progress.total : 0} />
          </div>
          <span className="tabular text-muted">{t('cull.header.progress', { reviewed: progress.reviewed, total: progress.total })}</span>
          <span className="tabular text-ok">{t('cull.header.picks', { count: progress.picks })}</span>
          <span className="tabular text-err">{t('cull.header.rejects', { count: progress.rejects })}</span>
        </div>
      )}
      <label className="flex items-center gap-1.5 text-muted">
        <Toggle checked={onlyUnreviewed} onChange={(v) => useCull.getState().setPref('onlyUnreviewed', v)} label={t('cull.header.onlyUnreviewed')} />{' '}
        {t('cull.header.onlyUnreviewed')}
      </label>
      <label className="flex items-center gap-1.5 text-muted">
        <Toggle checked={autoAdvance} onChange={(v) => useCull.getState().setPref('autoAdvance', v)} label={t('cull.header.autoAdvance')} />{' '}
        {t('cull.header.autoAdvance')}
      </label>
      <Button size="sm" variant="ghost" onClick={() => useCull.getState().setFinished(sessionKey)} disabled={!progress?.reviewed}>
        {t('cull.header.finish')}
      </Button>
    </header>
  )
}

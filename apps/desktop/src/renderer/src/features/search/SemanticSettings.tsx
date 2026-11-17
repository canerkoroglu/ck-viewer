import { Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { t, tRich } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { fmtBytes, fmtCount } from '../../lib/format'
import { Button, Progress, Toggle } from '../../components/ui'
import { Badge, ExternalLink, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { setStatus, useSemanticStatus } from './status'

/** Settings → Semantic search: enable (downloads SigLIP 2 on first use), index progress, default relevance. */
export function SemanticSettings() {
  const st = useSemanticStatus()
  const s = useSettings()
  if (!st || !s) return <Field label={t('common.loading')} />
  const offline = s['privacy.offline']
  const toggle = async (on: boolean) => {
    try {
      setStatus(await rpc('search.setEnabled', { on }))
    } catch (e) {
      toastError(e, 'search.setEnabled')
    }
  }
  const downloading = st.enabled && !st.installed
  return (
    <>
      <div className="mb-4 flex gap-2 text-[12px] leading-[1.5] text-muted">
        <Sparkles size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>
          {tRich<ReactNode>('search.settings.intro', {
            model: st.modelName,
            license: st.license,
            link: (chunks) => (
              <ExternalLink key="link" href={st.licenseUrl}>
                {chunks}
              </ExternalLink>
            )
          })}
        </span>
      </div>
      <Group title={t('search.settings.title')}>
        <Field
          label={t('search.settings.enable')}
          description={
            st.installed ? (
              t('search.settings.installedDesc')
            ) : (
              <>
                {t('search.settings.downloadDesc', { size: fmtBytes(st.modelBytes), license: st.license })}
                {offline && <span className="text-warn"> {t('search.settings.offline')}</span>}
              </>
            )
          }
        >
          <div className="flex items-center gap-2">
            {st.installed ? <Badge tone="ok">{t('search.settings.installed')}</Badge> : <Badge tone="muted">{fmtBytes(st.modelBytes)}</Badge>}
            <Toggle checked={st.enabled} onChange={(v) => void toggle(v)} label={t('search.settings.enable')} />
          </div>
        </Field>
        {downloading && (
          <div className="px-4 pb-3">
            {st.installing ? (
              <div className="mb-1 text-[12px] text-muted">{t('search.settings.downloading', { percent: Math.round((st.progress ?? 0) * 100) })}</div>
            ) : (
              <div className="mb-1 flex items-center gap-2 text-[12px] text-muted">
                {t('search.settings.notDownloaded')}
                <Button size="sm" disabled={offline} onClick={() => void toggle(true)}>
                  {t('search.settings.downloadNow')}
                </Button>
              </div>
            )}
            <Progress value={st.progress ?? 0} />
          </div>
        )}
        {st.enabled && st.installed && (
          <div className="px-4 pb-3">
            <div className="mb-1 text-[12px] text-muted">
              {st.pending > 0
                ? t('search.settings.indexing', { indexed: fmtCount(st.indexed), total: fmtCount(st.total) })
                : t('search.settings.indexed', { indexed: fmtCount(st.indexed) })}
            </div>
            <Progress value={st.total ? st.indexed / st.total : 1} />
          </div>
        )}
        <Field label={t('search.settings.defaultRelevance')} description={t('search.settings.defaultRelevanceDesc')}>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={0.25}
              step={0.005}
              value={s['semantic.minScore']}
              onChange={(e) => void setSetting('semantic.minScore', Number(e.target.value))}
              aria-label={t('search.settings.defaultRelevance')}
              className="w-36"
            />
            <span className="w-9 text-right tabular-nums">{Math.round(s['semantic.minScore'] * 100)}%</span>
          </div>
        </Field>
      </Group>
    </>
  )
}

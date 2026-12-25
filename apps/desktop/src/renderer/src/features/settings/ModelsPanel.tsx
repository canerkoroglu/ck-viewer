import { useCallback, useEffect, useState } from 'react'
import { Download, FileUp, Trash2 } from 'lucide-react'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { VOCAB } from '@shared/ai-vocab'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { reportError, toastError } from '../../lib/report'
import { Button, Progress, Toggle } from '../../components/ui'
import { Badge, Field, Group, externalLink } from './parts'
import { setSetting, useSettings } from './useSettings'
import { t, type MessageKey } from '@shared/i18n'
import { rich } from '../../lib/rich'
import { OtherWays, installFromFile } from '../models/OtherWays'
import { VisionSettings } from '../vision/VisionSettings'

/**
 * Settings › AI Models: on-device models (version, license, size), install by download or from a local file
 * (offline, SHA-256 verified), remove, and the active model per task where alternatives are installed.
 */

const TASK_LABEL: Record<ModelStatusDTO['task'], MessageKey> = {
  face_detect: 'settings.models.tasks.face_detect',
  face_embed: 'settings.models.tasks.face_embed',
  image_text_embed: 'settings.models.tasks.image_text_embed',
  caption: 'settings.models.tasks.caption'
}
const TASK_LOWER: Record<ModelStatusDTO['task'], MessageKey> = {
  face_detect: 'settings.models.tasksLower.face_detect',
  face_embed: 'settings.models.tasksLower.face_embed',
  image_text_embed: 'settings.models.tasksLower.image_text_embed',
  caption: 'settings.models.tasksLower.caption'
}

export function ModelsPanel() {
  const s = useSettings()
  const [models, setModels] = useState<ModelStatusDTO[] | null>(null)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [copying, setCopying] = useState<string | null>(null)
  const [other, setOther] = useState<string | null>(null)
  const load = useCallback(
    () =>
      void rpc('ai.models.list', {})
        .then(setModels)
        .catch((e: unknown) => {
          reportError('ai.models.list', e)
          setModels([])
        }),
    []
  )
  useEffect(() => {
    load()
    const offs = [
      onEvent('ai.models.changed', () => {
        setProgress({})
        load()
      }),
      onEvent('ai.models.progress', ({ id, done, total }) => setProgress((p) => ({ ...p, [id]: total ? done / total : 0 })))
    ]
    return () => offs.forEach((o) => o())
  }, [load])

  const install = async (m: ModelStatusDTO) => {
    try {
      setProgress((p) => ({ ...p, [m.id]: 0 }))
      await rpc('ai.models.install', { id: m.id })
      load()
    } catch (e) {
      toastError(e, 'ai.models.install')
    }
  }
  const fromFile = async (m: ModelStatusDTO) => {
    try {
      await installFromFile(m, () => setCopying(m.id))
    } catch (e) {
      toastError(e, 'ai.models.installFromFile')
    } finally {
      setCopying(null)
      load()
    }
  }
  const remove = async (m: ModelStatusDTO) => {
    const c = await native('dialog.confirm', {
      message: t('settings.models.removeConfirm', { name: m.name }),
      detail: t('settings.models.removeDetail', { size: fmtBytes(m.bytes) }),
      buttons: [t('common.remove'), t('common.cancel')],
      destructive: true
    })
    if (c !== 0) return
    try {
      await rpc('ai.models.remove', { id: m.id })
      load()
    } catch (e) {
      toastError(e, 'ai.models.remove')
    }
  }
  const activate = async (m: ModelStatusDTO) => {
    try {
      await rpc('ai.models.setActive', { id: m.id })
      load()
    } catch (e) {
      toastError(e, 'ai.models.setActive')
    }
  }

  const offline = s?.['privacy.offline'] ?? false
  const acceptMin = s?.['tags.acceptAllMin'] ?? 0.8
  return (
    <>
      <div className="mb-4 text-[12px] leading-[1.5] text-muted">{t('settings.models.intro')}</div>
      <Group title={t('settings.models.title')}>
        {!models && <Field label={t('common.loading')} />}
        {models?.map((m) => {
          const p = progress[m.id] ?? m.progress
          const busy = m.installing || copying === m.id || (p !== null && p !== undefined && !m.installed)
          return (
            <div key={m.id} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{m.name}</span>
                <Badge tone="muted">{t(TASK_LABEL[m.task])}</Badge>
                <Badge tone={m.distribution === 'bundled' ? 'accent' : 'muted'}>
                  {t(m.distribution === 'bundled' ? 'settings.models.bundled' : 'settings.models.download')}
                </Badge>
                {m.installed && <Badge tone="ok">{t('settings.models.installedBadge')}</Badge>}
                {m.active && <Badge tone="accent">{t('settings.models.active')}</Badge>}
                <span className="flex-1" />
                <span className="text-[12px] text-muted tabular">{fmtBytes(m.bytes)}</span>
                {m.selectable && !m.active && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void activate(m)}
                    title={t('settings.models.useTitle', { name: m.name, task: t(TASK_LOWER[m.task]) })}
                  >
                    {t('settings.models.use')}
                  </Button>
                )}
                {!m.installed && !busy && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => void fromFile(m)} title={t('settings.models.fromFileTitle')}>
                      <FileUp size={12} /> {t('settings.models.fromFile')}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void install(m)}
                      disabled={offline}
                      title={offline ? t('settings.models.offlineOn') : undefined}
                    >
                      <Download size={12} /> {t('settings.models.install')}
                    </Button>
                  </>
                )}
                {m.installed && m.distribution !== 'bundled' && (
                  <Button size="sm" variant="ghost" onClick={() => void remove(m)}>
                    <Trash2 size={12} /> {t('common.remove')}
                  </Button>
                )}
              </div>
              <div className="mt-1 text-[12px] leading-[1.45] text-muted">{m.description}</div>
              <div className="mt-1 text-[11px] text-faint">
                {rich('settings.models.version', { version: m.version, license: m.license, link: externalLink(m.licenseUrl) })}
                {!m.installed && m.distribution !== 'bundled' && t('settings.models.files', { files: m.files.join(', ') })}
              </div>
              {!m.installed && !busy && (
                <>
                  {m.error && <div className="mt-1 break-words text-[12px] text-err">{t('settings.models.other.failed', { error: m.error })}</div>}
                  <button
                    className="mt-1 text-[12px] text-accent hover:underline"
                    aria-expanded={other === m.id}
                    onClick={() => setOther(other === m.id ? null : m.id)}
                  >
                    {t('settings.models.other.title')}
                  </button>
                  {other === m.id && <OtherWays model={m} offline={offline} onStarted={load} />}
                </>
              )}
              {busy && (
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex-1">
                    <Progress value={copying === m.id ? 0 : (p ?? 0)} />
                  </div>
                  <span className="w-16 text-right text-[11px] text-muted tabular">
                    {copying === m.id ? t('settings.models.verifying') : t('settings.models.percent', { value: p ?? 0 })}
                  </span>
                </div>
              )}
            </div>
          )
        })}
        {s && (
          <Field label={t('settings.models.askMissing')} description={t('settings.models.askMissingDesc')}>
            <Toggle checked={s['ai.askMissingModels']} onChange={(v) => void setSetting('ai.askMissingModels', v)} label={t('settings.models.askMissing')} />
          </Field>
        )}
      </Group>
      <VisionSettings />
      {s && (
        <Group title={t('settings.models.tags')}>
          <Field label={t('settings.models.suggest')} description={t('settings.models.suggestDesc', { count: VOCAB.length })}>
            <Toggle checked={s['ai.tagSuggestions']} onChange={(v) => void setSetting('ai.tagSuggestions', v)} label={t('settings.models.suggest')} />
          </Field>
          <Field label={t('settings.models.threshold')} description={t('settings.models.thresholdDesc')}>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.5}
                max={1}
                step={0.05}
                value={acceptMin}
                onChange={(e) => void setSetting('tags.acceptAllMin', Number(e.target.value))}
                aria-label={t('settings.models.thresholdLabel')}
                className="w-32"
              />
              <span className="w-10 tabular-nums">{t('settings.models.percent', { value: acceptMin })}</span>
            </div>
          </Field>
        </Group>
      )}
    </>
  )
}

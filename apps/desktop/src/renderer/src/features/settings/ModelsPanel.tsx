import { useCallback, useEffect, useState } from 'react'
import { Download, Trash2 } from 'lucide-react'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { reportError, toastError } from '../../lib/report'
import { Button, Progress } from '../../components/ui'
import { Badge, ExternalLink, Field, Group } from './parts'
import { useSettings } from './useSettings'

/** Settings › AI Models: on-device models, install / remove with download progress. */

const TASK_LABEL: Record<ModelStatusDTO['task'], string> = {
  face_detect: 'Face detection',
  face_embed: 'Face recognition',
  image_text_embed: 'Semantic search'
}

export function ModelsPanel() {
  const s = useSettings()
  const [models, setModels] = useState<ModelStatusDTO[] | null>(null)
  const [progress, setProgress] = useState<Record<string, number>>({})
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
  const remove = async (m: ModelStatusDTO) => {
    const c = await native('dialog.confirm', {
      message: `Remove ${m.name}?`,
      detail: `Frees ${fmtBytes(m.bytes)}. Features that use it fall back to the bundled models or turn off until it is installed again.`,
      buttons: ['Remove', 'Cancel'],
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

  const offline = s?.['privacy.offline'] ?? false
  return (
    <>
      <div className="mb-4 text-[12px] leading-[1.5] text-muted">
        All models run on this Mac (Core ML / CPU via ONNX Runtime). Only open-source models licensed for commercial use are offered. Downloads go through the
        network gateway and are listed in Privacy → Network activity.
      </div>
      <Group title="Models">
        {!models && <Field label="Loading…" />}
        {models?.map((m) => {
          const p = progress[m.id] ?? m.progress
          const busy = m.installing || (p !== null && p !== undefined && !m.installed)
          return (
            <div key={m.id} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{m.name}</span>
                <Badge tone="muted">{TASK_LABEL[m.task]}</Badge>
                <Badge tone={m.distribution === 'bundled' ? 'accent' : 'muted'}>{m.distribution === 'bundled' ? 'Bundled' : 'Download'}</Badge>
                {m.installed && <Badge tone="ok">Installed</Badge>}
                <span className="flex-1" />
                <span className="text-[12px] text-muted tabular">{fmtBytes(m.bytes)}</span>
                {!m.installed && !busy && (
                  <Button size="sm" variant="primary" onClick={() => void install(m)} disabled={offline} title={offline ? 'Offline mode is on' : undefined}>
                    <Download size={12} /> Install
                  </Button>
                )}
                {m.installed && m.distribution !== 'bundled' && (
                  <Button size="sm" variant="ghost" onClick={() => void remove(m)}>
                    <Trash2 size={12} /> Remove
                  </Button>
                )}
              </div>
              <div className="mt-1 text-[12px] leading-[1.45] text-muted">{m.description}</div>
              <div className="mt-1 text-[11px] text-faint">
                License: <ExternalLink href={m.licenseUrl}>{m.license}</ExternalLink>
              </div>
              {busy && (
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex-1">
                    <Progress value={p ?? 0} />
                  </div>
                  <span className="w-10 text-right text-[11px] text-muted tabular">{Math.round((p ?? 0) * 100)}%</span>
                </div>
              )}
            </div>
          )
        })}
      </Group>
    </>
  )
}

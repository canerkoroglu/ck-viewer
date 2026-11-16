import { useCallback, useEffect, useState } from 'react'
import { Download, FileUp, Trash2 } from 'lucide-react'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { VOCAB } from '@shared/ai-vocab'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Progress, Toggle } from '../../components/ui'
import { Badge, ExternalLink, Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'

/**
 * Settings › AI Models: on-device models (version, license, size), install by download or from a local file
 * (offline, SHA-256 verified), remove, and the active model per task where alternatives are installed.
 */

const TASK_LABEL: Record<ModelStatusDTO['task'], string> = {
  face_detect: 'Face detection',
  face_embed: 'Face recognition',
  image_text_embed: 'Semantic search'
}

export function ModelsPanel() {
  const s = useSettings()
  const [models, setModels] = useState<ModelStatusDTO[] | null>(null)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [copying, setCopying] = useState<string | null>(null)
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
  const installFromFile = async (m: ModelStatusDTO) => {
    // One file → pick the file itself; several → pick the folder holding them (any name / Hugging Face layout).
    const single = m.files.length === 1
    const tok = await native('dialog.openFile', {
      title: single ? `Choose ${m.files[0]} for ${m.name}` : `Choose the folder with ${m.files.join(', ')}`,
      directory: !single,
      filters: single ? [{ name: 'Model file', extensions: [m.files[0].split('.').pop() ?? 'onnx'] }] : undefined
    })
    if (!tok) return
    setCopying(m.id)
    try {
      const r = await rpc('ai.models.installFromFile', { id: m.id, pathToken: tok.token })
      useApp
        .getState()
        .toast(
          r.missing.length ? `${m.name}: verified ${r.installed.join(', ')}; still missing ${r.missing.join(', ')}` : `${m.name} installed and verified`,
          r.missing.length ? 'info' : 'success'
        )
    } catch (e) {
      toastError(e, 'ai.models.installFromFile')
    } finally {
      setCopying(null)
      load()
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
      <div className="mb-4 text-[12px] leading-[1.5] text-muted">
        All models run on this Mac (Core ML / CPU via ONNX Runtime). Only open-source models licensed for commercial use are offered. Downloads go through the
        network gateway and are listed in Privacy → Network activity. Without a connection, install a model from a copy of its files: every file is checked
        against the SHA-256 in the model catalog.
      </div>
      <Group title="Models">
        {!models && <Field label="Loading…" />}
        {models?.map((m) => {
          const p = progress[m.id] ?? m.progress
          const busy = m.installing || copying === m.id || (p !== null && p !== undefined && !m.installed)
          return (
            <div key={m.id} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{m.name}</span>
                <Badge tone="muted">{TASK_LABEL[m.task]}</Badge>
                <Badge tone={m.distribution === 'bundled' ? 'accent' : 'muted'}>{m.distribution === 'bundled' ? 'Bundled' : 'Download'}</Badge>
                {m.installed && <Badge tone="ok">Installed</Badge>}
                {m.active && <Badge tone="accent">Active</Badge>}
                <span className="flex-1" />
                <span className="text-[12px] text-muted tabular">{fmtBytes(m.bytes)}</span>
                {m.selectable && !m.active && (
                  <Button size="sm" variant="ghost" onClick={() => void activate(m)} title={`Use ${m.name} for ${TASK_LABEL[m.task].toLowerCase()}`}>
                    Use
                  </Button>
                )}
                {!m.installed && !busy && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => void installFromFile(m)} title="Install from a file on this Mac (works offline)">
                      <FileUp size={12} /> From file…
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => void install(m)} disabled={offline} title={offline ? 'Offline mode is on' : undefined}>
                      <Download size={12} /> Install
                    </Button>
                  </>
                )}
                {m.installed && m.distribution !== 'bundled' && (
                  <Button size="sm" variant="ghost" onClick={() => void remove(m)}>
                    <Trash2 size={12} /> Remove
                  </Button>
                )}
              </div>
              <div className="mt-1 text-[12px] leading-[1.45] text-muted">{m.description}</div>
              <div className="mt-1 text-[11px] text-faint">
                Version {m.version} · License: <ExternalLink href={m.licenseUrl}>{m.license}</ExternalLink>
                {!m.installed && m.distribution !== 'bundled' && <> · Files: {m.files.join(', ')}</>}
              </div>
              {busy && (
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex-1">
                    <Progress value={copying === m.id ? 0 : (p ?? 0)} />
                  </div>
                  <span className="w-16 text-right text-[11px] text-muted tabular">{copying === m.id ? 'Verifying…' : `${Math.round((p ?? 0) * 100)}%`}</span>
                </div>
              )}
            </div>
          )
        })}
      </Group>
      {s && (
        <Group title="Tag suggestions">
          <Field
            label="Suggest tags on this Mac"
            description={`While semantic search is on, each photo is matched against a curated list of ${VOCAB.length} scenes, objects, animals, foods, events and documents. Matches appear as dashed suggestions in the Tags panel, filed under the default categories; rejected ones are never suggested again.`}
          >
            <Toggle checked={s['ai.tagSuggestions']} onChange={(v) => void setSetting('ai.tagSuggestions', v)} label="Suggest tags on this Mac" />
          </Field>
          <Field label="“Accept all” threshold" description="Suggestions at or above this confidence are accepted by “Accept all” in the Tags panel.">
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.5}
                max={1}
                step={0.05}
                value={acceptMin}
                onChange={(e) => void setSetting('tags.acceptAllMin', Number(e.target.value))}
                aria-label="Accept all threshold"
                className="w-32"
              />
              <span className="w-10 tabular-nums">{Math.round(acceptMin * 100)}%</span>
            </div>
          </Field>
        </Group>
      )}
    </>
  )
}

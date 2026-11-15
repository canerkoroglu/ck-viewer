import { useEffect, useState } from 'react'
import { Cloud, HardDrive, Pencil, Plug, Radar, Trash2 } from 'lucide-react'
import type { LlmProviderDTO, LocalEndpointDTO } from '@shared/contract/llm'
import { native, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, IconButton, cx } from '../../components/ui'
import { EgressLog } from './EgressLog'
import { openProviderEditor } from './ProviderEditor'
import { localityLabel, refreshProviders, useProviders } from './providers'

/** Settings › AI Providers (LLM-01…06): registry, keys sealed by the OS keychain, connection test, egress log. */

export function ProvidersSettings() {
  const { list, defaultId } = useProviders()
  const [found, setFound] = useState<LocalEndpointDTO[] | null>(null)
  const [testing, setTesting] = useState<number | null>(null)
  const toast = useApp((s) => s.toast)
  useEffect(() => void refreshProviders().catch(logged('llm.providers')), [])

  const test = async (p: LlmProviderDTO) => {
    setTesting(p.id)
    try {
      const r = await rpc('llm.test', { id: p.id })
      toast(r.ok ? `${r.message} (${r.latencyMs} ms)` : r.message, r.ok ? 'success' : 'error')
    } catch (e) {
      toastError(e, 'llm.test')
    } finally {
      setTesting(null)
    }
  }
  const remove = async (p: LlmProviderDTO) => {
    const ok = await native('dialog.confirm', {
      message: `Remove ${p.name}?`,
      detail: 'Its saved API key is deleted. Past entries stay in the egress log.',
      buttons: ['Remove', 'Cancel'],
      destructive: true
    })
    if (ok !== 0) return
    try {
      await rpc('llm.deleteProvider', { id: p.id })
      await refreshProviders()
    } catch (e) {
      toastError(e, 'llm.deleteProvider')
    }
  }
  const detect = async () => {
    try {
      setFound(await rpc('llm.detectLocal', {}))
    } catch (e) {
      toastError(e, 'llm.detectLocal')
    }
  }
  const setDefault = (id: number | null) =>
    void rpc('settings.set', { key: 'llm.defaultProviderId', value: id })
      .then(() => refreshProviders())
      .catch((e: unknown) => toastError(e, 'llm.setDefault'))

  return (
    <div className="space-y-5">
      <div>
        <div className="mb-2 flex items-center gap-2">
          <h3 className="flex-1 text-[13px] font-semibold">Providers</h3>
          <Button size="sm" onClick={() => void detect()}>
            <Radar size={12} /> Detect Local Servers
          </Button>
          <Button size="sm" variant="primary" onClick={() => openProviderEditor(null)}>
            Add Provider…
          </Button>
        </div>
        <p className="mb-2 text-xs text-muted">
          Optional. CK Viewer works fully offline; providers add photo descriptions, tag suggestions and natural-language search. Local servers (Ollama, LM
          Studio, llama.cpp, vLLM) keep everything on your machine.
        </p>
        {found && (
          <div className="mb-2 rounded-md border border-line px-3 py-2 text-xs">
            {found.length === 0 && <span className="text-muted">No local servers found on the default ports. Start Ollama or LM Studio and try again.</span>}
            {found.map((f) => (
              <div key={f.baseUrl} className="flex items-center gap-2 py-0.5">
                <HardDrive size={12} className="text-muted" />
                <span className="flex-1">
                  {f.name} <span className="font-mono text-faint">{f.baseUrl}</span> · {f.models.length} models
                </span>
                <Button size="sm" onClick={() => openProviderEditor(null, { name: f.name, baseUrl: f.baseUrl, model: f.models[0] ?? '' })}>
                  Add
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="rounded-md border border-line">
          {list.length === 0 && <div className="px-3 py-2 text-xs text-faint">No providers configured.</div>}
          {list.map((p) => (
            <div key={p.id} className={cx('flex items-center gap-2 border-b border-line/50 px-3 py-1.5 last:border-b-0', !p.enabled && 'opacity-50')}>
              {p.locality === 'cloud' ? <Cloud size={14} className="text-warn" /> : <HardDrive size={14} className="text-ok" />}
              <div className="min-w-0 flex-1">
                <div className="text-[13px]">
                  {p.name} <span className="font-mono text-[11px] text-muted">{p.model}</span>
                  {p.id === defaultId && <span className="ml-1 rounded bg-elev px-1 text-[10px] text-muted">default</span>}
                </div>
                <div className="text-[11px] text-faint">
                  {localityLabel(p)} · {p.params.vision ? 'vision' : 'text only'}
                  {p.hasKey ? ' · key saved' : ''}
                </div>
              </div>
              {p.id !== defaultId && p.enabled && (
                <Button size="sm" variant="ghost" onClick={() => setDefault(p.id)}>
                  Make Default
                </Button>
              )}
              <Button size="sm" disabled={testing !== null} onClick={() => void test(p)}>
                <Plug size={12} /> {testing === p.id ? 'Testing…' : 'Test'}
              </Button>
              <IconButton label="Edit provider" onClick={() => openProviderEditor(p)}>
                <Pencil size={13} />
              </IconButton>
              <IconButton label="Remove provider" onClick={() => void remove(p)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      </div>
      <EgressLog />
    </div>
  )
}

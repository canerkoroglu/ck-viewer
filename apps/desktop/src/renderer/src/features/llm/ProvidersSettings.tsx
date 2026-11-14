import { useEffect, useState } from 'react'
import { Cloud, HardDrive, Pencil, Plug, Radar, Trash2 } from 'lucide-react'
import {
  PROVIDER_KINDS,
  ProviderParamsSchema,
  type EgressRowDTO,
  type HostScope,
  type LlmProviderDTO,
  type LocalEndpointDTO,
  type ProviderKind,
  type ProviderParams
} from '@shared/contract/llm'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, IconButton, Input, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow, fmtDate } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { localityLabel, refreshProviders, useProviders } from './providers'

/** Settings › AI Providers (LLM-01…06): registry, keys sealed by the OS keychain, connection test, egress log. */

const KIND_LABEL: Record<ProviderKind, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  openai_compatible: 'OpenAI-compatible (Ollama, LM Studio, vLLM, llama.cpp)',
  custom: 'Custom (OpenAI wire format)'
}

const PRESETS: { name: string; baseUrl: string; model: string }[] = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2-vision' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: '' },
  { name: 'llama.cpp server', baseUrl: 'http://localhost:8080/v1', model: '' },
  { name: 'vLLM', baseUrl: 'http://localhost:8000/v1', model: '' }
]

const DEFAULT_MODEL: Partial<Record<ProviderKind, string>> = { openai: 'gpt-4o-mini', anthropic: 'claude-3-5-haiku-latest', google: 'gemini-2.0-flash' }

interface Draft {
  id?: number
  kind: ProviderKind
  name: string
  baseUrl: string
  model: string
  params: ProviderParams
  enabled: boolean
  apiKey: string
  clearKey: boolean
  hasKey: boolean
}

const isKind = (v: string): v is ProviderKind => (PROVIDER_KINDS as readonly string[]).includes(v)

function draftOf(p: LlmProviderDTO | null, preset?: Partial<Draft>): Draft {
  if (p)
    return {
      id: p.id,
      kind: p.kind,
      name: p.name,
      baseUrl: p.baseUrl,
      model: p.model,
      params: p.params,
      enabled: p.enabled,
      apiKey: '',
      clearKey: false,
      hasKey: p.hasKey
    }
  return {
    kind: 'openai_compatible',
    name: 'Ollama',
    baseUrl: PRESETS[0].baseUrl,
    model: PRESETS[0].model,
    params: ProviderParamsSchema.parse({}),
    enabled: true,
    apiKey: '',
    clearKey: false,
    hasKey: false,
    ...preset
  }
}

const SCOPE_TEXT: Record<HostScope, string> = {
  loopback: 'Local — runs on this Mac. Text requests need no consent; images are confirmed once.',
  lan: 'Local network — you’ll be asked to confirm this endpoint is yours.',
  cloud: 'Cloud — every request shows a consent dialog listing exactly what is sent.'
}

function ProviderEditor({ initial, onClose }: { initial: Draft; onClose: () => void }) {
  const [d, setD] = useState<Draft>(initial)
  const [scope, setScope] = useState<{ scope: HostScope; host: string; error?: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const toast = useApp((s) => s.toast)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))
  const setParam = <K extends keyof ProviderParams>(k: K, v: ProviderParams[K]) => setD((x) => ({ ...x, params: { ...x.params, [k]: v } }))
  const needsUrl = d.kind === 'openai_compatible' || d.kind === 'custom'

  useEffect(() => {
    const t = setTimeout(() => void rpc('llm.classify', { kind: d.kind, baseUrl: d.baseUrl || null }).then(setScope), 250)
    return () => clearTimeout(t)
  }, [d.kind, d.baseUrl])

  const changeKind = (k: ProviderKind) =>
    setD((x) => ({
      ...x,
      kind: k,
      name: x.id ? x.name : k === 'openai_compatible' ? 'Ollama' : KIND_LABEL[k].split(' (')[0],
      baseUrl: k === 'openai_compatible' ? x.baseUrl || PRESETS[0].baseUrl : k === 'custom' ? x.baseUrl : '',
      model: x.id ? x.model : (DEFAULT_MODEL[k] ?? x.model)
    }))

  const save = async () => {
    if (scope?.error) return toast(scope.error, 'error')
    setSaving(true)
    try {
      let lanConfirmed: boolean | undefined
      if (scope?.scope === 'lan') {
        const r = await native('dialog.confirm', {
          message: `Is ${scope.host} your own computer or server?`,
          detail:
            'Endpoints on your local network are treated as Local: text requests are sent without asking. Choose “Treat as Cloud” if this address belongs to someone else (a shared office server, a hosted service).',
          buttons: ['Treat as Local', 'Treat as Cloud']
        })
        lanConfirmed = r === 0
      }
      let secret: string | null | undefined
      if (d.apiKey.trim()) secret = await native('secrets.seal', { plain: d.apiKey.trim() })
      else if (d.clearKey) secret = null
      await rpc('llm.saveProvider', {
        id: d.id,
        kind: d.kind,
        name: d.name,
        baseUrl: needsUrl ? d.baseUrl : d.baseUrl.trim() || null,
        model: d.model,
        params: d.params,
        enabled: d.enabled,
        secret,
        lanConfirmed
      })
      await refreshProviders()
      onClose()
    } catch (e) {
      toast(errMessage(e), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet
      title={d.id ? `Edit ${initial.name}` : 'Add AI Provider'}
      onClose={onClose}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={saving || !d.name.trim() || !d.model.trim() || !!scope?.error} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <Field label="Provider">
        <Select className="w-full" value={d.kind} onChange={(e) => isKind(e.target.value) && changeKind(e.target.value)}>
          {PROVIDER_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </Select>
      </Field>
      {d.kind === 'openai_compatible' && (
        <div className="-mt-1 mb-3 flex flex-wrap gap-1">
          {PRESETS.map((p) => (
            <button
              key={p.name}
              className={cx('rounded bg-elev px-2 py-0.5 text-[11px] hover:text-fg', d.baseUrl === p.baseUrl ? 'text-fg' : 'text-muted')}
              onClick={() => setD((x) => ({ ...x, name: x.id ? x.name : p.name, baseUrl: p.baseUrl, model: x.model || p.model }))}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <Input className="w-full" value={d.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Model">
          <Input className="w-full font-mono" value={d.model} onChange={(e) => set('model', e.target.value)} spellCheck={false} placeholder="model id" />
        </Field>
      </div>
      <Field
        label={needsUrl ? 'Endpoint URL' : 'Endpoint URL (optional)'}
        hint={scope ? <span className={scope.error ? 'text-err' : undefined}>{scope.error ?? SCOPE_TEXT[scope.scope]}</span> : undefined}
      >
        <Input
          className="w-full font-mono"
          value={d.baseUrl}
          onChange={(e) => set('baseUrl', e.target.value)}
          spellCheck={false}
          placeholder={needsUrl ? 'http://localhost:11434/v1' : 'default endpoint'}
        />
      </Field>
      <Field label="API key" hint="Encrypted with the macOS Keychain; never shown again, never logged or exported.">
        <div className="flex gap-2">
          <Input
            type="password"
            className="min-w-0 flex-1"
            value={d.apiKey}
            onChange={(e) => set('apiKey', e.target.value)}
            placeholder={d.hasKey && !d.clearKey ? '•••••••• (saved)' : needsUrl ? 'optional for local servers' : 'required'}
            autoComplete="off"
          />
          {d.hasKey && (
            <Button size="md" onClick={() => setD((x) => ({ ...x, apiKey: '', clearKey: !x.clearKey }))}>
              {d.clearKey ? 'Keep Key' : 'Remove Key'}
            </Button>
          )}
        </div>
      </Field>
      {d.kind === 'custom' && (
        <Field label="Key header" hint="“Authorization” sends “Bearer <key>”; any other header sends the key as is (e.g. api-key).">
          <Input
            className="w-full font-mono"
            value={d.params.authHeader}
            onChange={(e) => setParam('authHeader', e.target.value.replace(/[^A-Za-z0-9-]/g, ''))}
          />
        </Field>
      )}
      <div className="grid grid-cols-4 gap-3">
        <Field label="Temperature">
          <Input
            className="w-full"
            value={d.params.temperature ?? ''}
            placeholder="default"
            onChange={(e) => {
              const v = e.target.value.trim()
              setParam('temperature', v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.min(2, Number(v))))
            }}
          />
        </Field>
        <Field label="Max tokens">
          <Input
            type="number"
            className="w-full"
            value={d.params.maxTokens}
            onChange={(e) => setParam('maxTokens', Math.max(16, Math.min(65536, Math.floor(Number(e.target.value) || 16))))}
          />
        </Field>
        <Field label="Context length">
          <Input
            className="w-full"
            value={d.params.contextLength ?? ''}
            placeholder="default"
            onChange={(e) => {
              const n = Math.floor(Number(e.target.value))
              setParam('contextLength', e.target.value.trim() && Number.isFinite(n) && n >= 512 ? n : null)
            }}
          />
        </Field>
        <Field label="Timeout (s)">
          <Input
            type="number"
            className="w-full"
            value={d.params.timeoutSec}
            onChange={(e) => setParam('timeoutSec', Math.max(5, Math.min(600, Math.floor(Number(e.target.value) || 5))))}
          />
        </Field>
      </div>
      <ToggleRow
        label="Vision"
        hint="The model accepts images (needed for describing photos and suggesting tags)."
        checked={d.params.vision}
        onChange={(v) => setParam('vision', v)}
      />
      <ToggleRow label="Enabled" checked={d.enabled} onChange={(v) => set('enabled', v)} />
    </Sheet>
  )
}

export const openProviderEditor = (p: LlmProviderDTO | null, preset?: Partial<Draft>) =>
  openSheet((close) => <ProviderEditor initial={draftOf(p, preset)} onClose={close} />)

const PURPOSE: Record<string, string> = { describe: 'Describe', tags: 'Suggest tags', rewrite: 'Rewrite search', test: 'Test' }
const CONSENT: Record<string, string> = {
  per_request: 'Asked',
  session: 'Session',
  local_first_use: 'Local (confirmed)',
  not_required: 'Local',
  denied: 'Declined'
}

function EgressLog() {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<{ total: number; rows: EgressRowDTO[] }>({ total: 0, rows: [] })
  const toast = useApp((s) => s.toast)
  const PAGE = 50
  useEffect(() => {
    const load = () => void rpc('llm.egressLog', { limit: PAGE, offset: page * PAGE }).then(setData)
    load()
    return onEvent('llm.changed', load)
  }, [page])
  const exportLog = async () => {
    const t = await native('dialog.openFile', { title: 'Export the AI egress log to…', directory: true })
    if (!t) return
    try {
      const r = await rpc('llm.exportEgressLog', { destToken: t.token })
      toast(`Exported ${r.count} entries to ${r.path}`, 'success')
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold">Egress log</h3>
        <span className="text-xs text-muted">{data.total} requests</span>
        <Button size="sm" disabled={!data.total} onClick={() => void exportLog()}>
          Export…
        </Button>
      </div>
      <p className="mb-2 text-xs text-muted">
        Every request to an AI provider — what was sent, how much, and under which consent. Nothing is sent without appearing here.
      </p>
      <div className="max-h-80 overflow-auto rounded-md border border-line text-[11px]">
        {data.rows.length === 0 && <div className="px-3 py-2 text-faint">No requests yet.</div>}
        {data.rows.map((r) => (
          <div key={r.id} className="flex gap-2 border-b border-line/50 px-3 py-1 last:border-b-0">
            <span className="w-32 shrink-0 text-muted">{fmtDate(r.createdAt)}</span>
            <span className="w-28 shrink-0 truncate" title={r.providerName}>
              {r.providerName}
            </span>
            <span className="w-24 shrink-0">{PURPOSE[r.purpose] ?? r.purpose}</span>
            <span className="min-w-0 flex-1 truncate text-muted" title={r.fields.join(', ')}>
              {r.photoCount ? `${r.photoCount} photo · ` : ''}
              {r.fields.join(', ') || '—'}
            </span>
            <span className="w-14 shrink-0 text-right text-muted">{fmtBytes(r.bytesSent)}</span>
            <span className="w-20 shrink-0 text-muted">{CONSENT[r.consent] ?? r.consent}</span>
            <span
              className={cx('w-24 shrink-0 truncate', r.status === 'ok' ? 'text-ok' : r.status.startsWith('ok') ? 'text-muted' : 'text-err')}
              title={r.status}
            >
              {r.status}
            </span>
          </div>
        ))}
      </div>
      {data.total > PAGE && (
        <div className="mt-1 flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Newer
          </Button>
          <Button size="sm" variant="ghost" disabled={(page + 1) * PAGE >= data.total} onClick={() => setPage(page + 1)}>
            Older
          </Button>
        </div>
      )}
    </div>
  )
}

export function ProvidersSettings() {
  const { list, defaultId } = useProviders()
  const [found, setFound] = useState<LocalEndpointDTO[] | null>(null)
  const [testing, setTesting] = useState<number | null>(null)
  const toast = useApp((s) => s.toast)
  useEffect(() => void refreshProviders().catch(() => undefined), [])

  const test = async (p: LlmProviderDTO) => {
    setTesting(p.id)
    try {
      const r = await rpc('llm.test', { id: p.id })
      toast(r.ok ? `${r.message} (${r.latencyMs} ms)` : r.message, r.ok ? 'success' : 'error')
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
    await rpc('llm.deleteProvider', { id: p.id })
    await refreshProviders()
  }
  const detect = async () => {
    try {
      setFound(await rpc('llm.detectLocal', {}))
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }
  const setDefault = (id: number | null) => void rpc('settings.set', { key: 'llm.defaultProviderId', value: id }).then(() => refreshProviders())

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

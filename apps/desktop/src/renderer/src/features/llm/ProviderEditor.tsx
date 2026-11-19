import { useEffect, useState } from 'react'
import { PROVIDER_KINDS, type HostScope, type LlmProviderDTO, type ProviderParams } from '@shared/contract/llm'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { refreshProviders } from './providers'
import {
  KIND_LABEL,
  PRESETS,
  SCOPE_TEXT,
  draftOf,
  headerName,
  isKind,
  parseContextLength,
  parseMaxTokens,
  parseTemperature,
  parseTimeoutSec,
  withKind,
  withPreset,
  type Draft
} from './provider-draft'

/** Add / edit sheet for one AI provider (LLM-01…03): endpoint scope, key sealed by the OS keychain, parameters. */

function ProviderEditor({ initial, onClose }: { initial: Draft; onClose: () => void }) {
  const [d, setD] = useState<Draft>(initial)
  const [scope, setScope] = useState<{ scope: HostScope; host: string; error?: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const toast = useApp((s) => s.toast)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))
  const setParam = <K extends keyof ProviderParams>(k: K, v: ProviderParams[K]) => setD((x) => ({ ...x, params: { ...x.params, [k]: v } }))
  const needsUrl = d.kind === 'openai_compatible' || d.kind === 'custom'

  useEffect(() => {
    const timer = setTimeout(
      () =>
        void rpc('llm.classify', { kind: d.kind, baseUrl: d.baseUrl || null })
          .then(setScope)
          .catch(logged('llm.classify')),
      250
    )
    return () => clearTimeout(timer)
  }, [d.kind, d.baseUrl])

  const save = async () => {
    if (scope?.error) return toast(scope.error, 'error')
    setSaving(true)
    try {
      let lanConfirmed: boolean | undefined
      if (scope?.scope === 'lan') {
        const r = await native('dialog.confirm', {
          message: t('llm.editor.lanMessage', { host: scope.host }),
          detail: t('llm.editor.lanDetail'),
          buttons: [t('llm.editor.treatLocal'), t('llm.editor.treatCloud')]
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
      toastError(e, 'llm.saveProvider')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet
      title={d.id ? t('llm.editor.editTitle', { name: initial.name }) : t('llm.editor.addTitle')}
      onClose={onClose}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={saving || !d.name.trim() || !d.model.trim() || !!scope?.error} onClick={() => void save()}>
            {saving ? t('llm.editor.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <Field label={t('llm.editor.provider')}>
        <Select
          className="w-full"
          value={d.kind}
          onChange={(e) => {
            const k = e.target.value
            if (isKind(k)) setD((x) => withKind(x, k))
          }}
        >
          {PROVIDER_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(KIND_LABEL[k])}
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
              onClick={() => setD((x) => withPreset(x, p))}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('llm.editor.name')}>
          <Input className="w-full" value={d.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label={t('llm.editor.model')}>
          <Input
            className="w-full font-mono"
            value={d.model}
            onChange={(e) => set('model', e.target.value)}
            spellCheck={false}
            placeholder={t('llm.editor.modelPlaceholder')}
          />
        </Field>
      </div>
      <Field
        label={t(needsUrl ? 'llm.editor.endpoint' : 'llm.editor.endpointOptional')}
        hint={scope ? <span className={scope.error ? 'text-err' : undefined}>{scope.error ?? t(SCOPE_TEXT[scope.scope])}</span> : undefined}
      >
        <Input
          className="w-full font-mono"
          value={d.baseUrl}
          onChange={(e) => set('baseUrl', e.target.value)}
          spellCheck={false}
          placeholder={needsUrl ? 'http://localhost:11434/v1' : t('llm.editor.defaultEndpoint')}
        />
      </Field>
      <Field label={t('llm.editor.apiKey')} hint={t('llm.editor.apiKeyHint')}>
        <div className="flex gap-2">
          <Input
            type="password"
            className="min-w-0 flex-1"
            value={d.apiKey}
            onChange={(e) => set('apiKey', e.target.value)}
            placeholder={t(d.hasKey && !d.clearKey ? 'llm.editor.keySaved' : needsUrl ? 'llm.editor.keyOptional' : 'llm.editor.keyRequired')}
            autoComplete="off"
          />
          {d.hasKey && (
            <Button size="md" onClick={() => setD((x) => ({ ...x, apiKey: '', clearKey: !x.clearKey }))}>
              {t(d.clearKey ? 'llm.editor.keepKey' : 'llm.editor.removeKey')}
            </Button>
          )}
        </div>
      </Field>
      {d.kind === 'custom' && (
        <Field label={t('llm.editor.keyHeader')} hint={t('llm.editor.keyHeaderHint')}>
          <Input className="w-full font-mono" value={d.params.authHeader} onChange={(e) => setParam('authHeader', headerName(e.target.value))} />
        </Field>
      )}
      <div className="grid grid-cols-4 gap-3">
        <Field label={t('llm.editor.temperature')}>
          <Input
            className="w-full"
            value={d.params.temperature ?? ''}
            placeholder={t('llm.editor.default')}
            onChange={(e) => setParam('temperature', parseTemperature(e.target.value))}
          />
        </Field>
        <Field label={t('llm.editor.maxTokens')}>
          <Input type="number" className="w-full" value={d.params.maxTokens} onChange={(e) => setParam('maxTokens', parseMaxTokens(e.target.value))} />
        </Field>
        <Field label={t('llm.editor.contextLength')}>
          <Input
            className="w-full"
            value={d.params.contextLength ?? ''}
            placeholder={t('llm.editor.default')}
            onChange={(e) => setParam('contextLength', parseContextLength(e.target.value))}
          />
        </Field>
        <Field label={t('llm.editor.timeout')}>
          <Input type="number" className="w-full" value={d.params.timeoutSec} onChange={(e) => setParam('timeoutSec', parseTimeoutSec(e.target.value))} />
        </Field>
      </div>
      <ToggleRow label={t('llm.editor.vision')} hint={t('llm.editor.visionHint')} checked={d.params.vision} onChange={(v) => setParam('vision', v)} />
      <ToggleRow label={t('llm.editor.enabled')} checked={d.enabled} onChange={(v) => set('enabled', v)} />
    </Sheet>
  )
}

export const openProviderEditor = (p: LlmProviderDTO | null, preset?: Partial<Draft>) =>
  openSheet((close) => <ProviderEditor initial={draftOf(p, preset)} onClose={close} />)

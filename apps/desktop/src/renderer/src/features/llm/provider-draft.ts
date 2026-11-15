import { PROVIDER_KINDS, ProviderParamsSchema, type HostScope, type LlmProviderDTO, type ProviderKind, type ProviderParams } from '@shared/contract/llm'

/** Provider editor model (pure): draft shape, presets, kind switching and parameter input clamping. */

export const KIND_LABEL: Record<ProviderKind, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  openai_compatible: 'OpenAI-compatible (Ollama, LM Studio, vLLM, llama.cpp)',
  custom: 'Custom (OpenAI wire format)'
}

export interface Preset {
  name: string
  baseUrl: string
  model: string
}

export const PRESETS: Preset[] = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2-vision' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: '' },
  { name: 'llama.cpp server', baseUrl: 'http://localhost:8080/v1', model: '' },
  { name: 'vLLM', baseUrl: 'http://localhost:8000/v1', model: '' }
]

const DEFAULT_MODEL: Partial<Record<ProviderKind, string>> = { openai: 'gpt-4o-mini', anthropic: 'claude-3-5-haiku-latest', google: 'gemini-2.0-flash' }

export const SCOPE_TEXT: Record<HostScope, string> = {
  loopback: 'Local — runs on this Mac. Text requests need no consent; images are confirmed once.',
  lan: 'Local network — you’ll be asked to confirm this endpoint is yours.',
  cloud: 'Cloud — every request shows a consent dialog listing exactly what is sent.'
}

export interface Draft {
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

export const isKind = (v: string): v is ProviderKind => PROVIDER_KINDS.some((k) => k === v)

export function draftOf(p: LlmProviderDTO | null, preset?: Partial<Draft>): Draft {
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

/** Switch provider kind; a saved provider keeps its name and model, a new one takes the kind's defaults. */
export function withKind(x: Draft, k: ProviderKind): Draft {
  return {
    ...x,
    kind: k,
    name: x.id ? x.name : k === 'openai_compatible' ? 'Ollama' : KIND_LABEL[k].split(' (')[0],
    baseUrl: k === 'openai_compatible' ? x.baseUrl || PRESETS[0].baseUrl : k === 'custom' ? x.baseUrl : '',
    model: x.id ? x.model : (DEFAULT_MODEL[k] ?? x.model)
  }
}

/** Apply a local-server preset (keeps a saved provider's name and any model already typed). */
export function withPreset(x: Draft, p: Preset): Draft {
  return { ...x, name: x.id ? x.name : p.name, baseUrl: p.baseUrl, model: x.model || p.model }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Text inputs → parameter values (empty / invalid → provider default or the minimum). */
export const parseTemperature = (raw: string): number | null => {
  const v = raw.trim()
  return v === '' || !Number.isFinite(Number(v)) ? null : clamp(Number(v), 0, 2)
}
export const parseMaxTokens = (raw: string): number => clamp(Math.floor(Number(raw) || 16), 16, 65536)
export const parseContextLength = (raw: string): number | null => {
  const n = Math.floor(Number(raw))
  return raw.trim() && Number.isFinite(n) && n >= 512 ? n : null
}
export const parseTimeoutSec = (raw: string): number => clamp(Math.floor(Number(raw) || 5), 5, 600)
/** HTTP header names: letters, digits and dashes only. */
export const headerName = (raw: string): string => raw.replace(/[^A-Za-z0-9-]/g, '')

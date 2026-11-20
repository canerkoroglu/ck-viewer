import type { HostScope, Locality, ProviderKind } from '@shared/contract/llm'
import { t } from '@shared/i18n'

/**
 * Provider locality (AI_ARCHITECTURE §6.2): loopback = local; RFC 1918 / link-local / ULA / `.local` = LAN (local once
 * the user confirms the endpoint is theirs); anything else = cloud. Pure: shared by Core (registry) and main
 * (which re-derives the scope before every request instead of trusting the stored value).
 */

export const DEFAULT_BASE_URL: Record<ProviderKind, string | null> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openai_compatible: null,
  custom: null
}

/** Presets for OpenAI-compatible local runtimes (user installs them separately). */
export const LOCAL_PRESETS = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { name: 'llama.cpp server', baseUrl: 'http://localhost:8080/v1' },
  { name: 'vLLM', baseUrl: 'http://localhost:8000/v1' }
] as const

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const o = m.slice(1).map(Number)
  return o.every((n) => n <= 255) ? o : null
}

function scopeV4([a, b]: number[]): HostScope {
  if (a === 127 || a === 0) return 'loopback'
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan'
  return 'cloud'
}

/** Scope of a URL hostname (as produced by `new URL().hostname`). */
export function hostScope(hostname: string): HostScope {
  const h = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return 'loopback'
  const v4 = ipv4(h)
  if (v4) return scopeV4(v4)
  if (h.includes(':')) {
    if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '::') return 'loopback'
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
    if (mapped) {
      const hi = parseInt(mapped[1], 16)
      const lo = parseInt(mapped[2], 16)
      return scopeV4([hi >> 8, hi & 255, lo >> 8, lo & 255])
    }
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h)
    if (dotted && ipv4(dotted[1])) return scopeV4(ipv4(dotted[1])!)
    if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return 'lan'
    return 'cloud'
  }
  if (h.endsWith('.local')) return 'lan'
  return 'cloud'
}

export interface Classified {
  scope: HostScope
  host: string
  baseUrl: string
  error?: string
}

/** Resolves the effective base URL for a kind and classifies it. Cloud endpoints must use HTTPS. */
export function classifyEndpoint(kind: ProviderKind, baseUrl: string | null): Classified {
  const url = (baseUrl?.trim() || DEFAULT_BASE_URL[kind] || '').replace(/\/+$/, '')
  if (!url) return { scope: 'cloud', host: '', baseUrl: '', error: t('core.llm.endpoint.required') }
  let u: URL
  try {
    u = new URL(url)
  } catch {
    // User-entered URL: reported as a validation error.
    return { scope: 'cloud', host: '', baseUrl: url, error: t('core.llm.endpoint.invalidUrl') }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { scope: 'cloud', host: u.hostname, baseUrl: url, error: t('core.llm.endpoint.protocol') }
  if (u.username || u.password) return { scope: 'cloud', host: u.hostname, baseUrl: url, error: t('core.llm.endpoint.credentials') }
  const scope = hostScope(u.hostname)
  if (scope === 'cloud' && u.protocol !== 'https:') return { scope, host: u.hostname, baseUrl: url, error: t('core.llm.endpoint.https') }
  return { scope, host: u.hostname, baseUrl: url }
}

export function localityOf(scope: HostScope, lanConfirmed: boolean): Locality {
  return scope === 'loopback' || (scope === 'lan' && lanConfirmed) ? 'local' : 'cloud'
}

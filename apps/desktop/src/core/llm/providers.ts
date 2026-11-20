import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { PROVIDER_KINDS, ProviderParamsSchema, type LlmProviderDTO, type ProviderKind, type ProviderParams } from '@shared/contract/llm'
import { core } from '../ctx'
import { classifyEndpoint, localityOf } from './locality'

/** LLM provider registry (llm_providers): stored params, DTOs, CRUD, lookup for use cases. */

/** params_json = public params + consent bookkeeping (never exposed for editing). */
const StoredParams = ProviderParamsSchema.extend({
  lanConfirmed: z.boolean().default(false),
  localImagesConfirmed: z.boolean().default(false)
})
export type Stored = z.output<typeof StoredParams>

export interface ProviderRow {
  id: number
  kind: string
  name: string
  base_url: string | null
  model: string
  locality: 'local' | 'cloud'
  params_json: string
  secret_blob: Buffer | null
  enabled: number
  created_at: number
  updated_at: number
}

export interface Provider {
  row: ProviderRow
  kind: ProviderKind
  baseUrl: string
  params: Stored
}

const isKind = (k: string): k is ProviderKind => (PROVIDER_KINDS as readonly string[]).includes(k)

function storedParams(json: string): Stored {
  let raw: unknown = {}
  try {
    raw = JSON.parse(json)
  } catch {
    // Corrupt params_json: fall back to defaults (the user can re-save the provider).
    raw = {}
  }
  const r = StoredParams.safeParse(raw)
  return r.success ? r.data : StoredParams.parse({})
}

export function load(row: ProviderRow): Provider {
  const kind: ProviderKind = isKind(row.kind) ? row.kind : 'openai_compatible'
  return { row, kind, baseUrl: classifyEndpoint(kind, row.base_url).baseUrl, params: storedParams(row.params_json) }
}

function toDto(p: Provider): LlmProviderDTO {
  const c = classifyEndpoint(p.kind, p.baseUrl)
  const { lanConfirmed: _lan, localImagesConfirmed, ...params } = p.params
  return {
    id: p.row.id,
    kind: p.kind,
    name: p.row.name,
    baseUrl: c.baseUrl,
    model: p.row.model,
    locality: p.row.locality,
    scope: c.scope,
    host: c.host,
    params,
    hasKey: !!p.row.secret_blob?.length,
    enabled: !!p.row.enabled,
    localImagesConfirmed,
    createdAt: p.row.created_at,
    updatedAt: p.row.updated_at
  }
}

export const rowById = (id: number): ProviderRow | undefined => core.sql.get<ProviderRow>('SELECT * FROM llm_providers WHERE id = ?', id)

/** Row of a provider that must exist (just written, or re-read during a running request). */
export function requireRow(id: number): ProviderRow {
  const row = rowById(id)
  if (!row) throw new RpcError('NOT_FOUND', t('core.llm.errors.providerNotFound'))
  return row
}

export function listProviders(): LlmProviderDTO[] {
  return core.sql.all<ProviderRow>('SELECT * FROM llm_providers ORDER BY name COLLATE NOCASE').map((r) => toDto(load(r)))
}

export interface SaveProvider {
  id?: number
  kind: ProviderKind
  name: string
  baseUrl: string | null
  model: string
  params: ProviderParams
  enabled: boolean
  secret?: string | null
  lanConfirmed?: boolean
}

export function saveProvider(p: SaveProvider): LlmProviderDTO {
  const c = classifyEndpoint(p.kind, p.baseUrl)
  if (c.error) throw new RpcError('VALIDATION', c.error)
  const prev = p.id ? rowById(p.id) : undefined
  if (p.id && !prev) throw new RpcError('NOT_FOUND', t('core.llm.errors.providerMissing'))
  const old = prev ? load(prev) : null
  const sameHost = !!old && classifyEndpoint(old.kind, old.baseUrl).host === c.host
  const lanConfirmed = p.lanConfirmed ?? (sameHost ? old!.params.lanConfirmed : false)
  const stored: Stored = { ...p.params, lanConfirmed, localImagesConfirmed: sameHost ? old!.params.localImagesConfirmed : false }
  let secret: Buffer | null = prev?.secret_blob ?? null
  if (p.secret === null) secret = null
  else if (typeof p.secret === 'string') {
    secret = Buffer.from(p.secret, 'base64')
    if (!secret.length) throw new RpcError('VALIDATION', t('core.llm.errors.invalidSealedKey'))
  }
  // A key sealed for one endpoint is never silently reused for another host.
  if (old && !sameHost && p.secret === undefined) secret = null
  const locality = localityOf(c.scope, lanConfirmed)
  const now = Date.now()
  let id = p.id
  if (id) {
    core.sql
      .q(
        `UPDATE llm_providers SET kind = ?, name = ?, base_url = ?, model = ?, locality = ?, params_json = ?, secret_blob = ?, enabled = ?, updated_at = ? WHERE id = ?`
      )
      .run(p.kind, p.name.trim(), c.baseUrl, p.model.trim(), locality, JSON.stringify(stored), secret, p.enabled ? 1 : 0, now, id)
  } else {
    id = Number(
      core.sql
        .q(
          `INSERT INTO llm_providers(kind, name, base_url, model, locality, params_json, secret_blob, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`
        )
        .run(p.kind, p.name.trim(), c.baseUrl, p.model.trim(), locality, JSON.stringify(stored), secret, p.enabled ? 1 : 0, now, now).lastInsertRowid
    )
  }
  core.emit('llm.changed', {})
  return toDto(load(requireRow(id)))
}

export function deleteProvider(id: number): void {
  core.sql.q('DELETE FROM llm_providers WHERE id = ?').run(id)
  core.emit('llm.changed', {})
}

/** Persists the one-time "images may go to this local endpoint" confirmation. */
export function confirmLocalImages(p: Provider): void {
  const stored: Stored = { ...p.params, localImagesConfirmed: true }
  core.sql.q('UPDATE llm_providers SET params_json = ? WHERE id = ?').run(JSON.stringify(stored), p.row.id)
  p.params = stored
}

/** An enabled provider with a valid endpoint, ready for a use case. */
export function provider(id: number): Provider {
  const row = rowById(id)
  if (!row) throw new RpcError('NOT_FOUND', t('core.llm.errors.providerNotFound'))
  if (!row.enabled) throw new RpcError('VALIDATION', t('core.llm.errors.disabled', { name: row.name }))
  const p = load(row)
  const c = classifyEndpoint(p.kind, p.baseUrl)
  if (c.error) throw new RpcError('VALIDATION', c.error)
  return p
}

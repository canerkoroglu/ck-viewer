import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'
import type { MutationResult } from './photo'

/** LLM providers (LLM-01…07, AI_ARCHITECTURE §6): registry, consent-gated use cases, egress log. */

export const PROVIDER_KINDS = ['openai', 'anthropic', 'google', 'openai_compatible', 'custom'] as const
export const ProviderKindSchema = z.enum(PROVIDER_KINDS)
export type ProviderKind = z.output<typeof ProviderKindSchema>

export const ProviderParamsSchema = z
  .object({
    /** null = provider default (some reasoning models reject explicit temperatures). */
    temperature: z.number().min(0).max(2).nullable().default(null),
    maxTokens: z.number().int().min(16).max(65536).default(1024),
    contextLength: z.number().int().min(512).max(10_000_000).nullable().default(null),
    timeoutSec: z.number().int().min(5).max(600).default(60),
    vision: z.boolean().default(true),
    /** custom kind: header carrying the key ("Authorization" sends "Bearer <key>"). */
    authHeader: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,64}$/)
      .default('Authorization')
  })
  .strict()
export type ProviderParams = z.output<typeof ProviderParamsSchema>

/** Metadata fields that may accompany a request (LLM-07 defaults: GPS, people, file names off). */
export const PayloadFieldsSchema = z
  .object({
    date: z.boolean().default(true),
    camera: z.boolean().default(true),
    tags: z.boolean().default(true),
    text: z.boolean().default(true),
    place: z.boolean().default(false),
    gps: z.boolean().default(false),
    people: z.boolean().default(false),
    filename: z.boolean().default(false)
  })
  .strict()
export type PayloadFields = z.output<typeof PayloadFieldsSchema>

export type Locality = 'local' | 'cloud'
export type HostScope = 'loopback' | 'lan' | 'cloud'

export interface LlmProviderDTO {
  id: number
  kind: ProviderKind
  name: string
  baseUrl: string
  model: string
  locality: Locality
  scope: HostScope
  host: string
  params: ProviderParams
  hasKey: boolean
  enabled: boolean
  localImagesConfirmed: boolean
  createdAt: number
  updatedAt: number
}

export interface LlmRunResultDTO {
  done: number
  failed: number
  skipped: number
  /** User declined consent (nothing was sent). */
  denied: boolean
  cancelled: boolean
  message: string
  errors: { photoId: number; error: string }[]
}

export interface AiDescriptionDTO {
  id: number
  photoId: number
  kind: 'caption' | 'detailed' | 'ocr_text' | 'summary'
  text: string
  lang: string | null
  origin: 'local' | 'cloud'
  modelId: string
  providerId: number | null
  providerName: string | null
  status: 'suggested' | 'accepted' | 'rejected'
  createdAt: number
}

export interface EgressRowDTO {
  id: number
  providerId: number | null
  providerName: string
  purpose: string
  photoCount: number
  fields: string[]
  bytesSent: number
  consent: string
  status: string
  createdAt: number
}

export interface LocalEndpointDTO {
  name: string
  baseUrl: string
  models: string[]
}

const BaseUrl = z.string().url().max(500)

export const llmMethods = {
  'llm.providers': def<LlmProviderDTO[]>()(z.object({}).strict()),
  'llm.saveProvider': def<LlmProviderDTO>()(
    z
      .object({
        id: Id.optional(),
        kind: ProviderKindSchema,
        name: z.string().min(1).max(80),
        baseUrl: BaseUrl.nullable(),
        model: z.string().min(1).max(200),
        params: ProviderParamsSchema,
        enabled: z.boolean().default(true),
        /** Base64 ciphertext from native('secrets.seal'); null clears the key; omitted keeps it. */
        secret: z.string().max(16384).nullable().optional(),
        /** User confirmed a LAN endpoint is theirs (→ local). */
        lanConfirmed: z.boolean().optional()
      })
      .strict()
  ),
  'llm.deleteProvider': def<void>()(z.object({ id: Id }).strict()),
  'llm.classify': def<{ scope: HostScope; host: string; baseUrl: string; error?: string }>()(
    z.object({ kind: ProviderKindSchema, baseUrl: z.string().max(500).nullable() }).strict()
  ),
  'llm.test': def<{ ok: boolean; message: string; latencyMs: number }>()(z.object({ id: Id }).strict()),
  'llm.detectLocal': def<LocalEndpointDTO[]>()(z.object({}).strict()),
  'llm.describe': def<LlmRunResultDTO>()(
    z
      .object({
        sel: SelectionSchema,
        providerId: Id,
        kind: z.enum(['caption', 'detailed']).default('caption'),
        fields: PayloadFieldsSchema,
        lang: z.string().max(40).optional()
      })
      .strict()
  ),
  'llm.suggestTags': def<LlmRunResultDTO>()(
    z.object({ sel: SelectionSchema, providerId: Id, fields: PayloadFieldsSchema, max: z.number().int().min(1).max(25).default(8) }).strict()
  ),
  'llm.rewriteSearch': def<{ query: string; explanation: string | null }>()(
    z.object({ providerId: Id, text: z.string().min(1).max(500), includePeople: z.boolean().default(false) }).strict()
  ),
  'llm.cancel': def<void>()(z.object({}).strict()),
  'llm.descriptions': def<AiDescriptionDTO[]>()(z.object({ photoId: Id }).strict()),
  'llm.useDescription': def<MutationResult>()(z.object({ id: Id }).strict()),
  'llm.rejectDescription': def<void>()(z.object({ id: Id }).strict()),
  'llm.egressLog': def<{ total: number; rows: EgressRowDTO[] }>()(
    z.object({ limit: z.number().int().min(1).max(1000).default(200), offset: z.number().int().min(0).default(0) }).strict()
  ),
  'llm.exportEgressLog': def<{ path: string; count: number }>()(z.object({ destToken: z.string().min(1).max(64) }).strict())
}

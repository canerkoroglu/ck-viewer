import type { Locality, ProviderKind, ProviderParams } from '@shared/contract/llm'
import type { ChatRequest, ToolCall } from './adapters'

/** Core ↔ main messages for LLM requests (`main.llm.*`). Main shows consent and performs the HTTP call. */

export type LlmPurpose = 'describe' | 'tags' | 'rewrite' | 'test' | 'ask' | 'summary' | 'analyze'

export interface ConsentRequest {
  providerId: number
  providerName: string
  kind: ProviderKind
  baseUrl: string
  /** Locality stored in the catalog; main re-derives it from the URL and only trusts "local" for LAN hosts. */
  locality: Locality
  purpose: LlmPurpose
  purposeLabel: string
  /** Number of HTTP requests this consent covers. */
  requests: number
  photoCount: number
  /** Images per request (each at most `maxEdge` px), or null for text-only requests. */
  image: { maxEdge: number; perRequest: number } | null
  /** Human labels of metadata fields that may be included. */
  fields: string[]
  /** Other content (query text, vocabularies) as human labels. */
  extra: string[]
  localImagesConfirmed: boolean
}

export type ConsentMode = 'per_request' | 'session' | 'local_first_use' | 'not_required' | 'denied'

export interface ConsentResult {
  granted: boolean
  token: string | null
  mode: ConsentMode
  /** User confirmed sending images to this local provider (persist it). */
  confirmedLocalImages: boolean
}

export interface LlmCall {
  token: string
  purpose: LlmPurpose
  provider: {
    id: number
    kind: ProviderKind
    baseUrl: string
    model: string
    params: ProviderParams
    locality: Locality
    /** Keychain ciphertext from llm_providers.secret_blob; decrypted only in main. */
    secret: Uint8Array | null
  }
  chat: ChatRequest
}

export interface LlmCallResult {
  text: string
  /** Functions the model asked to call (tool-calling requests only). */
  toolCalls: ToolCall[]
  /** Model (version) the provider reported, when it does. */
  model?: string | null
  bytesSent: number
  latencyMs: number
}

export interface ProbeResult {
  name: string
  baseUrl: string
  models: string[]
}

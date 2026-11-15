import { z } from 'zod'
import type { ProviderKind, ProviderParams } from '@shared/contract/llm'

/**
 * Provider wire formats (ADR-015: thin adapters, no SDKs): OpenAI Chat Completions (+ OpenAI-compatible servers:
 * Ollama, LM Studio, vLLM, llama.cpp, custom), Anthropic Messages, Google Gemini generateContent.
 * Pure request builders / response parsers; the HTTP call itself happens in main (src/main/llm.ts).
 */

export interface ChatImage {
  /** JPEG bytes, metadata stripped. */
  data: Uint8Array
  w: number
  h: number
}

export interface ChatRequest {
  system: string
  text: string
  images: ChatImage[]
  /** Ask for a JSON object answer (enforced where the API supports it; always also requested in the prompt). */
  json: boolean
}

export interface ProviderConfig {
  kind: ProviderKind
  baseUrl: string
  model: string
  params: ProviderParams
}

export interface HttpRequest {
  url: string
  headers: Record<string, string>
  body: string
}

const b64 = (d: Uint8Array) => Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString('base64')

function openaiBody(cfg: ProviderConfig, chat: ChatRequest): Record<string, unknown> {
  const content =
    chat.images.length === 0
      ? chat.text
      : [{ type: 'text', text: chat.text }, ...chat.images.map((i) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64(i.data)}` } }))]
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: 'system', content: chat.system },
      { role: 'user', content }
    ],
    stream: false
  }
  // OpenAI's current models take max_completion_tokens; compatible servers still expect max_tokens.
  body[cfg.kind === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = cfg.params.maxTokens
  if (cfg.params.temperature !== null) body.temperature = cfg.params.temperature
  if (chat.json && cfg.kind === 'openai') body.response_format = { type: 'json_object' }
  return body
}

export function buildRequest(cfg: ProviderConfig, chat: ChatRequest, apiKey: string | null): HttpRequest {
  const base = cfg.baseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  switch (cfg.kind) {
    case 'anthropic': {
      if (apiKey) headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
      const content = [
        ...chat.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(i.data) } })),
        { type: 'text', text: chat.text }
      ]
      const body: Record<string, unknown> = {
        model: cfg.model,
        max_tokens: cfg.params.maxTokens,
        system: chat.system,
        messages: [{ role: 'user', content }]
      }
      if (cfg.params.temperature !== null) body.temperature = Math.min(1, cfg.params.temperature)
      return { url: `${base}/messages`, headers, body: JSON.stringify(body) }
    }
    case 'google': {
      if (apiKey) headers['x-goog-api-key'] = apiKey
      const generationConfig: Record<string, unknown> = { maxOutputTokens: cfg.params.maxTokens }
      if (cfg.params.temperature !== null) generationConfig.temperature = cfg.params.temperature
      if (chat.json) generationConfig.responseMimeType = 'application/json'
      const body = {
        systemInstruction: { parts: [{ text: chat.system }] },
        contents: [
          { role: 'user', parts: [{ text: chat.text }, ...chat.images.map((i) => ({ inline_data: { mime_type: 'image/jpeg', data: b64(i.data) } }))] }
        ],
        generationConfig
      }
      const model = encodeURIComponent(cfg.model.replace(/^models\//, ''))
      return { url: `${base}/models/${model}:generateContent`, headers, body: JSON.stringify(body) }
    }
    case 'custom': {
      if (apiKey) {
        const h = cfg.params.authHeader
        headers[h] = h.toLowerCase() === 'authorization' ? `Bearer ${apiKey}` : apiKey
      }
      return { url: `${base}/chat/completions`, headers, body: JSON.stringify(openaiBody(cfg, chat)) }
    }
    case 'openai':
    case 'openai_compatible':
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      return { url: `${base}/chat/completions`, headers, body: JSON.stringify(openaiBody(cfg, chat)) }
  }
}

const TextPart = z.object({ type: z.string().optional(), text: z.string().optional() }).loose()
const OpenAiResponse = z.object({
  choices: z
    .array(
      z
        .object({
          message: z.object({ content: z.union([z.string(), z.array(TextPart), z.null()]).optional(), refusal: z.string().nullable().optional() }).loose()
        })
        .loose()
    )
    .min(1)
})
const AnthropicResponse = z.object({ content: z.array(TextPart), stop_reason: z.string().nullable().optional() })
const GeminiResponse = z.object({
  candidates: z
    .array(
      z
        .object({
          content: z
            .object({ parts: z.array(TextPart).optional() })
            .loose()
            .optional(),
          finishReason: z.string().optional()
        })
        .loose()
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).loose().optional()
})

export class ProviderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderError'
  }
}

const joinParts = (parts: z.output<typeof TextPart>[]) =>
  parts
    .filter((p) => !p.type || p.type === 'text' || p.type === 'output_text')
    .map((p) => p.text ?? '')
    .join('')

/** Extracts the answer text from a successful response body. */
export function parseResponse(kind: ProviderKind, json: unknown): string {
  let text: string
  if (kind === 'anthropic') {
    const r = AnthropicResponse.safeParse(json)
    if (!r.success) throw new ProviderError('Unexpected response from Anthropic')
    text = joinParts(r.data.content)
  } else if (kind === 'google') {
    const r = GeminiResponse.safeParse(json)
    if (!r.success) throw new ProviderError('Unexpected response from Gemini')
    if (r.data.promptFeedback?.blockReason) throw new ProviderError(`Request blocked by provider (${r.data.promptFeedback.blockReason})`)
    text = joinParts(r.data.candidates?.[0]?.content?.parts ?? [])
  } else {
    const r = OpenAiResponse.safeParse(json)
    if (!r.success) throw new ProviderError('Unexpected response from provider')
    const msg = r.data.choices[0].message
    if (msg.refusal) throw new ProviderError(`Provider refused: ${msg.refusal}`)
    text = typeof msg.content === 'string' ? msg.content : joinParts(msg.content ?? [])
  }
  text = text.trim()
  if (!text) throw new ProviderError('Provider returned an empty answer')
  return text
}

const ErrorBody = z.object({
  error: z.union([z.string(), z.object({ message: z.string().optional(), type: z.string().optional(), status: z.string().optional() }).loose()]).optional(),
  message: z.string().optional()
})

/** Human message for an HTTP error response (never includes request headers). */
export function parseError(status: number, json: unknown): string {
  const r = ErrorBody.safeParse(json)
  const detail = r.success ? (typeof r.data.error === 'string' ? r.data.error : (r.data.error?.message ?? r.data.message)) : undefined
  const hint =
    status === 401 || status === 403 ? 'check the API key' : status === 404 ? 'check the endpoint URL and model name' : status === 429 ? 'rate limited' : null
  return [`HTTP ${status}`, detail, hint].filter(Boolean).join(' — ').slice(0, 500)
}

/** OpenAI-compatible model listing (`GET <base>/models`), used to detect local runtimes. */
const ModelList = z.object({ data: z.array(z.object({ id: z.string() }).loose()) })
export function parseModels(json: unknown): string[] {
  const r = ModelList.safeParse(json)
  return r.success ? r.data.data.map((m) => m.id).slice(0, 200) : []
}

/** Pulls the first JSON object out of a model answer (tolerates code fences and prose around it). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const src = fenced ? fenced[1] : text
  const start = src.indexOf('{')
  const end = src.lastIndexOf('}')
  if (start < 0 || end <= start) throw new ProviderError('Answer did not contain JSON')
  try {
    return JSON.parse(src.slice(start, end + 1)) as unknown
  } catch {
    // Malformed model answer → typed provider error for the caller.
    throw new ProviderError('Answer contained malformed JSON')
  }
}

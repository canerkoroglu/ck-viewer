import { z } from 'zod'
import type { ProviderKind, ProviderParams } from '@shared/contract/llm'
import { t } from '@shared/i18n'

/**
 * Provider wire formats (ADR-015: thin adapters, no SDKs): OpenAI Chat Completions (+ OpenAI-compatible servers:
 * Ollama, LM Studio, vLLM, llama.cpp, custom), Anthropic Messages, Google Gemini generateContent — including
 * function/tool calling. Pure request builders / response parsers; the HTTP call itself happens in main
 * (src/main/llm.ts).
 */

export interface ChatImage {
  /** JPEG bytes, metadata stripped. */
  data: Uint8Array
  w: number
  h: number
}

/** JSON-Schema subset every provider accepts (Gemini rejects `additionalProperties`, `$ref`, …). */
export interface ToolSchema {
  type: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array'
  description?: string
  properties?: Record<string, ToolSchema>
  required?: string[]
  items?: ToolSchema
  enum?: string[]
}

export interface ToolSpec {
  name: string
  description: string
  parameters: ToolSchema & { type: 'object' }
}

export interface ToolCall {
  /** Provider call id (generated for Gemini, which has none on older models). */
  id: string
  name: string
  args: Record<string, unknown>
  /** The provider's arguments were not valid JSON (`args` is then `{}`): the tool must not run. */
  invalidArgs?: true
  /** Gemini thought signature: must be echoed back with the call on the next turn. */
  signature?: string
}

export interface ToolResult {
  id: string
  name: string
  /** JSON text handed back to the model. */
  content: string
}

/** Conversation turns after the first user message (`ChatRequest.text`). */
export type ChatTurn = { role: 'user'; text: string } | { role: 'assistant'; text: string; toolCalls: ToolCall[] } | { role: 'tool'; results: ToolResult[] }

export interface ChatRequest {
  system: string
  /** First user message (images are attached to it). */
  text: string
  images: ChatImage[]
  /** Ask for a JSON object answer (enforced where the API supports it; always also requested in the prompt). */
  json: boolean
  /** Functions the model may call. */
  tools?: ToolSpec[]
  /** 'none' forces a plain answer even though tools are declared (last round of a tool loop). */
  toolChoice?: 'auto' | 'none'
  /** Later turns: earlier answers, tool calls and their results, follow-up questions. */
  turns?: ChatTurn[]
}

export interface ChatReply {
  text: string
  toolCalls: ToolCall[]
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

function openaiMessages(chat: ChatRequest): unknown[] {
  const content =
    chat.images.length === 0
      ? chat.text
      : [{ type: 'text', text: chat.text }, ...chat.images.map((i) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64(i.data)}` } }))]
  const out: unknown[] = [
    { role: 'system', content: chat.system },
    { role: 'user', content }
  ]
  for (const turn of chat.turns ?? []) {
    if (turn.role === 'user') out.push({ role: 'user', content: turn.text })
    else if (turn.role === 'assistant')
      out.push({
        role: 'assistant',
        content: turn.text || null,
        ...(turn.toolCalls.length
          ? { tool_calls: turn.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
          : {})
      })
    else for (const r of turn.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content })
  }
  return out
}

function openaiBody(cfg: ProviderConfig, chat: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { model: cfg.model, messages: openaiMessages(chat), stream: false }
  // OpenAI's current models take max_completion_tokens; compatible servers still expect max_tokens.
  body[cfg.kind === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = cfg.params.maxTokens
  if (cfg.params.temperature !== null) body.temperature = cfg.params.temperature
  if (chat.json && cfg.kind === 'openai') body.response_format = { type: 'json_object' }
  if (chat.tools?.length) {
    body.tools = chat.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))
    // Compatible servers often reject an explicit "auto"; only the forcing value is sent.
    if (chat.toolChoice === 'none') body.tool_choice = 'none'
  }
  return body
}

function anthropicMessages(chat: ChatRequest): unknown[] {
  const out: unknown[] = [
    {
      role: 'user',
      content: [
        ...chat.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(i.data) } })),
        { type: 'text', text: chat.text }
      ]
    }
  ]
  for (const turn of chat.turns ?? []) {
    if (turn.role === 'user') out.push({ role: 'user', content: [{ type: 'text', text: turn.text }] })
    else if (turn.role === 'assistant')
      out.push({
        role: 'assistant',
        content: [
          ...(turn.text ? [{ type: 'text', text: turn.text }] : []),
          ...turn.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args }))
        ]
      })
    else out.push({ role: 'user', content: turn.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) })
  }
  return out
}

function geminiContents(chat: ChatRequest): unknown[] {
  const out: unknown[] = [
    { role: 'user', parts: [{ text: chat.text }, ...chat.images.map((i) => ({ inline_data: { mime_type: 'image/jpeg', data: b64(i.data) } }))] }
  ]
  for (const turn of chat.turns ?? []) {
    if (turn.role === 'user') out.push({ role: 'user', parts: [{ text: turn.text }] })
    else if (turn.role === 'assistant')
      out.push({
        role: 'model',
        parts: [
          ...(turn.text ? [{ text: turn.text }] : []),
          ...turn.toolCalls.map((c) => ({ functionCall: { name: c.name, args: c.args }, ...(c.signature ? { thoughtSignature: c.signature } : {}) }))
        ]
      })
    else out.push({ role: 'user', parts: turn.results.map((r) => ({ functionResponse: { name: r.name, response: geminiResponse(r.content) } })) })
  }
  return out
}

/** Gemini wants the function response as an object (Struct), not a JSON string. */
function geminiResponse(content: string): Record<string, unknown> {
  try {
    const v = JSON.parse(content) as unknown
    const obj = JsonObject.safeParse(v)
    return obj.success ? obj.data : { result: v }
  } catch {
    // Plain-text tool output.
    return { result: content }
  }
}

export function buildRequest(cfg: ProviderConfig, chat: ChatRequest, apiKey: string | null): HttpRequest {
  const base = cfg.baseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  switch (cfg.kind) {
    case 'anthropic': {
      if (apiKey) headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
      const body: Record<string, unknown> = {
        model: cfg.model,
        max_tokens: cfg.params.maxTokens,
        system: chat.system,
        messages: anthropicMessages(chat)
      }
      if (cfg.params.temperature !== null) body.temperature = Math.min(1, cfg.params.temperature)
      if (chat.tools?.length) {
        body.tools = chat.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }))
        if (chat.toolChoice === 'none') body.tool_choice = { type: 'none' }
      }
      return { url: `${base}/messages`, headers, body: JSON.stringify(body) }
    }
    case 'google': {
      if (apiKey) headers['x-goog-api-key'] = apiKey
      const generationConfig: Record<string, unknown> = { maxOutputTokens: cfg.params.maxTokens }
      if (cfg.params.temperature !== null) generationConfig.temperature = cfg.params.temperature
      if (chat.json) generationConfig.responseMimeType = 'application/json'
      const body: Record<string, unknown> = {
        systemInstruction: { parts: [{ text: chat.system }] },
        contents: geminiContents(chat),
        generationConfig
      }
      if (chat.tools?.length) {
        body.tools = [{ functionDeclarations: chat.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }]
        body.toolConfig = { functionCallingConfig: { mode: chat.toolChoice === 'none' ? 'NONE' : 'AUTO' } }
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
const JsonObject = z.record(z.string(), z.unknown())
const Args = z.union([z.string(), JsonObject, z.null()]).optional()
const OpenAiToolCall = z.object({ id: z.string().optional(), function: z.object({ name: z.string(), arguments: Args }).loose() }).loose()
const OpenAiResponse = z.object({
  choices: z
    .array(
      z
        .object({
          message: z
            .object({
              content: z.union([z.string(), z.array(TextPart), z.null()]).optional(),
              refusal: z.string().nullable().optional(),
              tool_calls: z.array(OpenAiToolCall).nullable().optional()
            })
            .loose()
        })
        .loose()
    )
    .min(1),
  model: z.string().optional()
})
const AnthropicBlock = z
  .object({ type: z.string().optional(), text: z.string().optional(), id: z.string().optional(), name: z.string().optional(), input: z.unknown().optional() })
  .loose()
const AnthropicResponse = z.object({ content: z.array(AnthropicBlock), stop_reason: z.string().nullable().optional(), model: z.string().optional() })
const GeminiPart = z
  .object({
    text: z.string().optional(),
    thought: z.boolean().optional(),
    thoughtSignature: z.string().optional(),
    functionCall: z
      .object({ id: z.string().optional(), name: z.string(), args: z.record(z.string(), z.unknown()).optional() })
      .loose()
      .optional()
  })
  .loose()
const GeminiResponse = z.object({
  candidates: z
    .array(
      z
        .object({
          content: z
            .object({ parts: z.array(GeminiPart).optional() })
            .loose()
            .optional(),
          finishReason: z.string().optional()
        })
        .loose()
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).loose().optional(),
  modelVersion: z.string().optional()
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

/**
 * Tool arguments arrive as a JSON string (OpenAI) or an object (Anthropic, Gemini, some local servers). Malformed
 * arguments (e.g. a call cut off by max_tokens) are flagged so the tool reports an error instead of running unfiltered.
 */
function parseArgs(a: unknown): Pick<ToolCall, 'args' | 'invalidArgs'> {
  if (a == null || a === '') return { args: {} }
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a) as unknown
    } catch {
      return { args: {}, invalidArgs: true }
    }
  }
  const r = JsonObject.safeParse(a)
  return r.success ? { args: r.data } : { args: {}, invalidArgs: true }
}

/** Extracts the answer text and any tool calls from a successful response body. */
export function parseReply(kind: ProviderKind, json: unknown): ChatReply {
  let text: string
  const toolCalls: ToolCall[] = []
  if (kind === 'anthropic') {
    const r = AnthropicResponse.safeParse(json)
    if (!r.success) throw new ProviderError(t('core.llm.provider.unexpectedAnthropic'))
    text = joinParts(r.data.content)
    for (const b of r.data.content)
      if (b.type === 'tool_use' && b.name) toolCalls.push({ id: b.id ?? `call_${toolCalls.length}`, name: b.name, ...parseArgs(b.input) })
  } else if (kind === 'google') {
    const r = GeminiResponse.safeParse(json)
    if (!r.success) throw new ProviderError(t('core.llm.provider.unexpectedGemini'))
    if (r.data.promptFeedback?.blockReason) throw new ProviderError(t('core.llm.provider.blocked', { reason: r.data.promptFeedback.blockReason }))
    const parts = r.data.candidates?.[0]?.content?.parts ?? []
    text = parts
      .filter((p) => !p.thought && !p.functionCall)
      .map((p) => p.text ?? '')
      .join('')
    for (const p of parts)
      if (p.functionCall)
        toolCalls.push({
          id: p.functionCall.id ?? `call_${toolCalls.length}`,
          name: p.functionCall.name,
          args: p.functionCall.args ?? {},
          ...(p.thoughtSignature ? { signature: p.thoughtSignature } : {})
        })
  } else {
    const r = OpenAiResponse.safeParse(json)
    if (!r.success) throw new ProviderError(t('core.llm.provider.unexpected'))
    const msg = r.data.choices[0].message
    if (msg.refusal) throw new ProviderError(t('core.llm.provider.refused', { reason: msg.refusal }))
    text = typeof msg.content === 'string' ? msg.content : joinParts(msg.content ?? [])
    for (const c of msg.tool_calls ?? []) toolCalls.push({ id: c.id ?? `call_${toolCalls.length}`, name: c.function.name, ...parseArgs(c.function.arguments) })
  }
  text = text.trim()
  if (!text && !toolCalls.length) throw new ProviderError(t('core.llm.provider.empty'))
  return { text, toolCalls }
}

const ModelField = z.object({ model: z.string().optional(), modelVersion: z.string().optional() }).loose()

/** Model (version) the provider reports having used, when it does. */
export function responseModel(kind: ProviderKind, json: unknown): string | null {
  const r = ModelField.safeParse(json)
  const v = r.success ? (kind === 'google' ? r.data.modelVersion : r.data.model)?.trim() : undefined
  return v ? v.slice(0, 200) : null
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
    status === 401 || status === 403
      ? t('core.llm.provider.hintKey')
      : status === 404
        ? t('core.llm.provider.hintEndpoint')
        : status === 429
          ? t('core.llm.provider.hintRateLimit')
          : null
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
  if (start < 0 || end <= start) throw new ProviderError(t('core.llm.provider.noJson'))
  try {
    return JSON.parse(src.slice(start, end + 1)) as unknown
  } catch {
    // Malformed model answer → typed provider error for the caller.
    throw new ProviderError(t('core.llm.provider.badJson'))
  }
}

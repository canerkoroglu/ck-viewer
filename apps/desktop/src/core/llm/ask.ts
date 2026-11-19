import { RpcError } from '@shared/rpc'
import type { AskMessage, AskNavDTO, AskResultDTO, PayloadFields } from '@shared/contract/llm'
import { core } from '../ctx'
import type { ChatRequest, ChatTurn, ToolResult } from './adapters'
import { egress } from './egress'
import { LIBRARY_TOOLS, runTool, semanticAvailable, type ToolContext } from './library-tools'
import { askSystemPrompt } from './prompts'
import { provider } from './providers'
import { allPersonNames } from './queries'
import { enabledFields } from './redact'
import { askConsent, call, ensureOnline, errText } from './transport'
import type { LlmCallResult } from './wire'

/**
 * "Ask about your library" (LLM-05): a tool-calling loop. The model sees the conversation and asks for library
 * lookups (library-tools.ts); each round is one consented HTTP request, logged in the egress log with what it carried.
 */

/** Requests per question: tool rounds plus the final answer (the last round forbids further tool calls). */
const MAX_ROUNDS = 6
const MAX_CALLS_PER_ROUND = 8

/** The running question's Stop switch (one Ask sheet; aborting also cancels its in-flight provider request). */
let current: AbortController | null = null
export function cancelAsk(): void {
  current?.abort()
}

/** Drops leading assistant messages and merges consecutive same-role messages (providers need user/assistant turns). */
export function normalizeConversation(messages: AskMessage[]): AskMessage[] {
  const out: AskMessage[] = []
  for (const m of messages) {
    if (!out.length && m.role !== 'user') continue
    const last = out.at(-1)
    if (last?.role === m.role) out[out.length - 1] = { role: m.role, text: `${last.text}\n\n${m.text}` }
    else out.push({ ...m })
  }
  return out
}

export async function ask(providerId: number, messages: AskMessage[], fields: PayloadFields, signal: AbortSignal): Promise<AskResultDTO> {
  const p = provider(providerId)
  const conv = normalizeConversation(messages)
  if (conv.at(-1)?.role !== 'user') throw new RpcError('VALIDATION', 'Ask a question first')
  await ensureOnline()
  const fieldKeys = enabledFields(fields)
  const extra = [
    'Your question and the earlier messages of this chat',
    'Answers to the model’s library lookups: photo counts, photo ids, and only the fields listed here',
    'Names of albums and events it looks up (masked like captions)'
  ]
  const consent = await askConsent(p, 'ask', 'Ask about your library', { requests: MAX_ROUNDS, photos: 0, images: 0 }, fieldKeys, extra)
  if (!consent.granted || !consent.token) return { answer: '', denied: true, steps: [], open: null }

  current?.abort()
  const stop = new AbortController()
  current = stop
  signal = AbortSignal.any([signal, stop.signal])
  const sem = semanticAvailable()
  const ctx: ToolContext = { fields, names: fields.people ? [] : allPersonNames(), semanticAvailable: sem, signal }
  const [first, ...rest] = conv
  const turns = rest.map<ChatTurn>((m) => (m.role === 'user' ? { role: 'user', text: m.text } : { role: 'assistant', text: m.text, toolCalls: [] }))
  const system = askSystemPrompt(new Date().toISOString().slice(0, 10), sem)
  const sent = new Set<string>(['question'])
  const steps: AskResultDTO['steps'] = []
  let open: AskNavDTO | null = null
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (signal.aborted) throw new RpcError('CANCELLED', 'Stopped')
      const last = round === MAX_ROUNDS - 1
      const chat: ChatRequest = { system, text: first.text, images: [], json: false, tools: LIBRARY_TOOLS, toolChoice: last ? 'none' : 'auto', turns }
      let res: LlmCallResult
      try {
        res = await call(p, consent.token, 'ask', chat, signal)
        egress(p, 'ask', 0, [...sent], res.bytesSent, consent.mode, 'ok')
      } catch (e) {
        if (signal.aborted) {
          egress(p, 'ask', 0, [...sent], 0, consent.mode, 'cancelled')
          throw new RpcError('CANCELLED', 'Stopped')
        }
        // Logged, then surfaced to the chat.
        egress(p, 'ask', 0, [...sent], 0, consent.mode, `error: ${errText(e)}`)
        throw new RpcError('INTERNAL', errText(e))
      }
      // An answer that arrives after Stop is discarded.
      if (signal.aborted) throw new RpcError('CANCELLED', 'Stopped')
      if (!res.toolCalls.length || last) {
        const answer = res.text || 'I could not finish looking this up within the allowed number of steps. Try a more specific question.'
        return { answer, denied: false, steps, open }
      }
      const calls = res.toolCalls.slice(0, MAX_CALLS_PER_ROUND)
      turns.push({ role: 'assistant', text: res.text, toolCalls: calls })
      const results: ToolResult[] = []
      for (const c of calls) {
        const r = await runTool(c.name, c.invalidArgs ? null : c.args, ctx)
        results.push({ id: c.id, name: c.name, content: r.content })
        steps.push({ tool: c.name, summary: r.summary })
        for (const f of r.sent) sent.add(f)
        if (r.open) open = r.open
      }
      turns.push({ role: 'tool', results })
    }
    throw new RpcError('INTERNAL', 'No answer')
  } finally {
    if (current === stop) current = null
    core.emit('llm.changed', {})
  }
}

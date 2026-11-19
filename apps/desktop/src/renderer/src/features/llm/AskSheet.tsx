import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Images, MessageSquarePlus, Sparkles } from 'lucide-react'
import { create } from 'zustand'
import { PayloadFieldsSchema, type AskNavDTO, type AskResultDTO, type PayloadFields } from '@shared/contract/llm'
import { t, type MessageKey } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Sheet, cx } from '../../components/ui'
import { openSheet } from '../fileops/host'
import { usable, useProviders } from './providers'
import { PayloadToggles, ProviderPicker } from './payload'
import { NoProvider } from './RunSheet'

/**
 * "Ask about your library" (LLM-05): chat with the configured provider, which looks things up through tool calls over
 * the local query engine. Only the metadata toggled below leaves the Mac; the conversation lives until "New chat".
 */

interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  steps?: AskResultDTO['steps']
  open?: AskNavDTO | null
}

interface ChatState {
  messages: ChatMessage[]
  fields: PayloadFields
  providerId: number | null
}

const useChat = create<ChatState>(() => ({ messages: [], fields: PayloadFieldsSchema.parse({}), providerId: null }))

/** Shows assistant results in the grid (source + optional scope rules + search-box text). */
export function openAskResults(nav: AskNavDTO): void {
  const st = useApp.getState()
  st.go({ view: 'browse', source: nav.source, label: nav.label })
  if (nav.rules) {
    st.setFilters(nav.rules)
    useApp.setState({ filterBar: true })
  }
  if (nav.search) st.setSearch(nav.search)
}

const EXAMPLES: MessageKey[] = ['llm.ask.example1', 'llm.ask.example2', 'llm.ask.example3']

function AskSheet({ initial, onClose }: { initial: string; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const list = usable(all, defaultId, false)
  const { messages, fields, providerId: picked } = useChat()
  const providerId = list.some((p) => p.id === picked) ? picked : (list[0]?.id ?? null)
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [showFields, setShowFields] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(
    () => endRef.current?.scrollIntoView({ block: 'end' }),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new message or the "Looking it up…" line: keep the end in view
    [messages.length, busy]
  )

  const send = async (text: string) => {
    const q = text.trim()
    if (!q || providerId === null || busy) return
    const before = useChat.getState().messages
    const next: ChatMessage[] = [...before, { role: 'user', text: q }]
    useChat.setState({ messages: next })
    setDraft('')
    setBusy(true)
    try {
      const r = await rpc('llm.ask', { providerId, fields, messages: next.slice(-40).map((m) => ({ role: m.role, text: m.text.slice(0, 8000) })) })
      if (r.denied) {
        useChat.setState({ messages: before })
        setDraft(q)
        useApp.getState().toast(t('llm.nothingSent'), 'info')
      } else useChat.setState({ messages: [...next, { role: 'assistant', text: r.answer, steps: r.steps, open: r.open }] })
    } catch (e) {
      // The question stays in the box so it can be retried.
      useChat.setState({ messages: before })
      setDraft(q)
      toastError(e, 'llm.ask')
    } finally {
      setBusy(false)
    }
  }

  const show = (nav: AskNavDTO) => {
    openAskResults(nav)
    onClose()
  }

  return (
    <Sheet
      title={t('llm.ask.title')}
      onClose={() => !busy && onClose()}
      width={620}
      footer={
        list.length > 0 && (
          <div className="flex w-full items-end gap-2">
            <textarea
              autoFocus
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send(draft)
                }
              }}
              placeholder={t('llm.ask.placeholder')}
              className="min-h-[44px] flex-1 resize-none rounded-md border border-line bg-bg px-2 py-1.5 text-[13px] text-fg outline-none placeholder:text-faint focus:border-accent"
            />
            {busy ? (
              <Button onClick={() => void rpc('llm.askCancel', {})}>{t('llm.ask.stop')}</Button>
            ) : (
              <Button variant="primary" disabled={!draft.trim() || providerId === null} onClick={() => void send(draft)}>
                <Sparkles size={13} /> {t('llm.ask.ask')}
              </Button>
            )}
          </div>
        )
      }
    >
      {list.length === 0 ? (
        <NoProvider vision={false} />
      ) : (
        <>
          <div className="mb-3 flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <ProviderPicker list={list} value={providerId} onChange={(id) => useChat.setState({ providerId: id })} />
            </div>
            {messages.length > 0 && (
              <Button size="sm" variant="ghost" className="mt-5" disabled={busy} onClick={() => useChat.setState({ messages: [] })}>
                <MessageSquarePlus size={12} /> {t('llm.ask.newChat')}
              </Button>
            )}
          </div>
          <button className="mb-2 flex items-center gap-1 text-[11px] text-muted hover:text-fg" onClick={() => setShowFields((v) => !v)}>
            <ChevronRight size={11} className={cx('transition-transform', showFields && 'rotate-90')} />
            {t('llm.ask.maySee', { count: (Object.keys(fields) as (keyof PayloadFields)[]).filter((k) => fields[k]).length })}
          </button>
          {showFields && (
            <div className="mb-3">
              <PayloadToggles title={t('llm.ask.fieldsTitle')} fields={fields} onChange={(f) => useChat.setState({ fields: f })} />
            </div>
          )}
          {messages.length === 0 && !busy && (
            <div className="space-y-1">
              <div className="text-[11px] text-faint">{t('llm.ask.try')}</div>
              {EXAMPLES.map((k) => (
                <button key={k} className="block text-left text-[12px] text-accent hover:underline" onClick={() => void send(t(k))}>
                  {t(k)}
                </button>
              ))}
            </div>
          )}
          <div className="space-y-3">
            {messages.map((m, i) => (
              <div key={i} className={cx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cx(
                    'max-w-[85%] rounded-lg px-3 py-2 text-[13px] leading-snug',
                    m.role === 'user' ? 'bg-accent/15 text-fg' : 'border border-dashed border-accent/60 bg-elev'
                  )}
                >
                  {m.role === 'assistant' && (
                    <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
                      <Sparkles size={11} className="text-accent" /> {t('llm.aiAnswer')}
                    </div>
                  )}
                  <p className="whitespace-pre-wrap">{m.text}</p>
                  {!!m.steps?.length && (
                    <ul className="mt-1.5 space-y-0.5 text-[11px] text-faint">
                      {m.steps.map((s, j) => (
                        <li key={j}>· {s.summary}</li>
                      ))}
                    </ul>
                  )}
                  {m.open && (
                    <Button size="sm" className="mt-2" onClick={() => show(m.open!)}>
                      <Images size={12} /> {t('llm.ask.show', { count: m.open.count })}
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {busy && <div className="text-[12px] text-muted">{t('llm.ask.lookingUp')}</div>}
            <div ref={endRef} />
          </div>
        </>
      )}
    </Sheet>
  )
}

export function openAskSheet(initial = ''): void {
  openSheet((close) => <AskSheet initial={initial} onClose={close} />)
}

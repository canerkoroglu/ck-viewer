import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { parseSearch } from '@shared/search-syntax'
import { t } from '@shared/i18n'
import { useApp } from '../stores/app'
import { logged } from '../lib/report'
import { cx } from './ui'

/**
 * Toolbar search (UI_UX §4.8): structured tokens (`rating:>=4 person:"Alice" year:2025`) render as chips;
 * the remainder is full-text. Feature modules can add suggestion providers via `registerSearchSuggest`.
 */

export interface Suggestion {
  label: string
  hint?: string
  /** Replaces the current token with this text. */
  insert?: string
  /** Or performs an action (e.g. semantic search). */
  run?: () => void
}
type Provider = (text: string) => Promise<Suggestion[]>
const providers: Provider[] = []
export function registerSearchSuggest(p: Provider): void {
  providers.push(p)
}

export function SearchBox() {
  const search = useApp((s) => s.search)
  const setSearch = useApp((s) => s.setSearch)
  const [draft, setDraft] = useState(search)
  const [sugs, setSugs] = useState<Suggestion[]>([])
  const [hi, setHi] = useState(0)
  const [focus, setFocus] = useState(false)
  const ref = useRef<HTMLInputElement>(null)

  // The applied search changed elsewhere (navigation, saved search): show it.
  const [shownSearch, setShownSearch] = useState(search)
  if (shownSearch !== search) {
    setShownSearch(search)
    setDraft(search)
  }
  // Suggestions only while focused with text; leaving that state drops them.
  const suggesting = focus && !!draft.trim()
  const [wasSuggesting, setWasSuggesting] = useState(suggesting)
  if (wasSuggesting !== suggesting) {
    setWasSuggesting(suggesting)
    if (!suggesting) setSugs([])
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (draft !== useApp.getState().search) setSearch(draft)
    }, 250)
    return () => clearTimeout(timer)
  }, [draft, setSearch])
  useEffect(() => {
    if (!suggesting) return
    let alive = true
    void Promise.all(providers.map((p) => p(draft).catch(logged('search.suggest', [])))).then((r) => {
      if (!alive) return
      setSugs(r.flat().slice(0, 10))
      setHi(0)
    })
    return () => {
      alive = false
    }
  }, [draft, suggesting])
  useEffect(() => {
    const onFocus = () => ref.current?.focus()
    window.addEventListener('ck:focus-search', onFocus)
    return () => window.removeEventListener('ck:focus-search', onFocus)
  }, [])

  const chips = parseSearch(search).chips
  const apply = (s: Suggestion) => {
    if (s.run) {
      s.run()
      setSugs([])
      return
    }
    if (s.insert) {
      const parts = draft.split(/\s+/)
      parts[parts.length - 1] = s.insert
      const next = parts.join(' ') + ' '
      setDraft(next)
      setSearch(next)
    }
  }

  return (
    <div className="no-drag relative w-[340px]">
      <div className={cx('flex h-7 items-center gap-1.5 rounded-md border bg-bg px-2', focus ? 'border-accent' : 'border-line')}>
        <Search size={13} className="shrink-0 text-faint" />
        <input
          ref={ref}
          id="ck-search"
          value={draft}
          placeholder={t('shell.search.placeholder')}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setTimeout(() => setFocus(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setDraft('')
              setSearch('')
              ref.current?.blur()
            } else if (e.key === 'ArrowDown' && sugs.length) {
              e.preventDefault()
              setHi((hi + 1) % sugs.length)
            } else if (e.key === 'ArrowUp' && sugs.length) {
              e.preventDefault()
              setHi((hi - 1 + sugs.length) % sugs.length)
            } else if (e.key === 'Enter') {
              if (sugs[hi] && focus) apply(sugs[hi])
              else setSearch(draft)
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
          aria-label={t('shell.search.label')}
        />
        {draft && (
          <button aria-label={t('shell.search.clear')} onClick={() => (setDraft(''), setSearch(''))} className="text-faint hover:text-fg">
            <X size={13} />
          </button>
        )}
      </div>
      {chips.length > 0 && !focus && (
        <div className="absolute left-0 top-8 z-20 flex max-w-full flex-wrap gap-1">
          {chips.map((c) => (
            <span key={c.token} className={cx('rounded bg-elev px-1.5 py-0.5 text-[11px]', c.negated && 'line-through text-muted')}>
              {c.label}
            </span>
          ))}
        </div>
      )}
      {focus && sugs.length > 0 && (
        <div className="absolute left-0 right-0 top-8 z-30 overflow-hidden rounded-md border border-line bg-panel shadow-xl" role="listbox">
          {sugs.map((s, i) => (
            <button
              key={i}
              role="option"
              aria-selected={i === hi}
              onMouseDown={(e) => {
                e.preventDefault()
                apply(s)
              }}
              className={cx('flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px]', i === hi ? 'bg-accent/30' : 'hover:bg-elev')}
            >
              <span className="flex-1 truncate">{s.label}</span>
              {s.hint && <span className="text-[11px] text-faint">{s.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

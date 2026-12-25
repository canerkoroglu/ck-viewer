import { useEffect, useRef, type KeyboardEvent } from 'react'
import { t } from '@shared/i18n'
import { sidebarSections } from '../features'
import { treeKey, typeahead, type TreeItem } from '../features/goto/logic'
import { isTypingTarget } from '../lib/dom'
import { TREE_FOLLOW_EVENT } from './SidebarItem'
import { FoldersSection, LibrarySection } from './SidebarLibrary'

/** Left sidebar (UI_UX §2–3): every node is a source for the grid. Public facade for feature sidebar sections. */
export { SidebarAction, SidebarItem, SidebarSection, sameSource, type Tint } from './SidebarItem'

const FOLLOW_DELAY_MS = 180
const TYPEAHEAD_RESET_MS = 700

function treeItems(nav: HTMLElement): HTMLElement[] {
  return Array.from(nav.querySelectorAll<HTMLElement>('[role="treeitem"]'))
}

/** Focus the active sidebar item (or the first one) — used by zone navigation (Tab, Mod+Alt+←/→). */
export function focusSidebar(): boolean {
  const nav = document.getElementById('ck-sidebar')
  if (!nav) return false
  const items = treeItems(nav)
  const el = items.find((i) => i.getAttribute('aria-selected') === 'true') ?? items[0]
  el?.focus()
  return !!el
}

/**
 * Sidebar as a keyboard tree (WAI-ARIA): ↑/↓ move between visible items, →/← expand/enter and collapse/parent,
 * Home/End, Enter/Space activate, type-ahead by label. Grid sources follow focus after a short debounce; the first
 * follow of a keyboard session adds a history entry, later ones replace it so Back returns to where browsing began.
 */
export function Sidebar() {
  const sections = sidebarSections()
  const follow = useRef<{ timer: number | undefined; pushed: boolean }>({ timer: undefined, pushed: false })
  const typed = useRef<{ buf: string; at: number }>({ buf: '', at: 0 })
  useEffect(() => () => window.clearTimeout(follow.current.timer), [])

  const focusItem = (el: HTMLElement) => {
    el.focus()
    window.clearTimeout(follow.current.timer)
    if (el.dataset.browse !== '1' || el.getAttribute('aria-selected') === 'true') return
    follow.current.timer = window.setTimeout(() => {
      el.dispatchEvent(new CustomEvent(TREE_FOLLOW_EVENT, { detail: { push: !follow.current.pushed } }))
      follow.current.pushed = true
    }, FOLLOW_DELAY_MS)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return
    const nav = e.currentTarget
    const els = treeItems(nav)
    const index = els.findIndex((el) => el === document.activeElement)
    const now = performance.now()
    const typing = now - typed.current.at < TYPEAHEAD_RESET_MS && typed.current.buf !== ''
    if (/^[\p{L}\p{N}]$/u.test(e.key) || (e.key === ' ' && typing)) {
      typed.current = { buf: (typing ? typed.current.buf : '') + e.key, at: now }
      const hit = typeahead(
        els.map((el) => el.dataset.label ?? ''),
        index,
        typed.current.buf
      )
      if (hit >= 0) focusItem(els[hit])
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if ((e.key === 'Enter' || e.key === ' ') && index < 0) return
    const items: TreeItem[] = els.map((el) => {
      const exp = el.getAttribute('aria-expanded')
      return { level: Number(el.getAttribute('aria-level') ?? 1), expanded: exp === null ? null : exp === 'true', label: el.dataset.label ?? '' }
    })
    const action = treeKey(items, index, e.key)
    if (action.type === 'none') {
      if (e.key.startsWith('Arrow')) {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const el = els[action.index]
    if (action.type === 'focus') focusItem(el)
    else if (action.type === 'expand' || action.type === 'collapse') el.querySelector<HTMLElement>('[data-expander]')?.click()
    else {
      window.clearTimeout(follow.current.timer)
      follow.current.pushed = false
      el.click()
    }
  }

  return (
    // role="tree" replaces the nav landmark role anyway; a plain container keeps the same semantics.
    // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- roving tabindex: focus lives on the treeitems (WAI-ARIA tree pattern)
    <div
      id="ck-sidebar"
      aria-label={t('shell.sidebar.label')}
      className="ck-sidebar flex h-full flex-col overflow-y-auto pb-6"
      role="tree"
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) follow.current.pushed = false
      }}
    >
      {sections
        .filter((s) => s.order < 0)
        .map((s, i) => (
          <s.Component key={`p${i}`} />
        ))}
      <LibrarySection />
      {sections
        .filter((s) => s.order >= 0 && s.order < 100)
        .map((s, i) => (
          <s.Component key={`a${i}`} />
        ))}
      <FoldersSection />
      {sections
        .filter((s) => s.order >= 100)
        .map((s, i) => (
          <s.Component key={`b${i}`} />
        ))}
    </div>
  )
}

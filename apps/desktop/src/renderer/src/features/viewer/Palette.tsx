import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { MenuCommand } from '@shared/native'
import type { RootDTO } from '@shared/types'
import type { Source } from '@shared/query'
import { isMac, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp, type View } from '../../stores/app'
import { features, runCommand, settingsSections, viewFor } from '../index'
import { cx } from '../../components/ui'
import { fuzzyFilter, type FuzzyMatch } from './logic'
import { parseRecent, pushRecent } from './prefs'
import { keyLabel } from './shortcuts'

/**
 * Command palette (Mod+Shift+P): every menu command, navigation target and feature command with fuzzy filter.
 * Built-in menu commands are dispatched as a `ck:command` window event so the shell's own command handler
 * (App.tsx) runs them exactly as the native menu would.
 */

export const COMMAND_EVENT = 'ck:command'

export function dispatchCommand(cmd: string): void {
  if (runCommand(cmd)) return
  window.dispatchEvent(new CustomEvent<string>(COMMAND_EVENT, { detail: cmd }))
}

const MENU: { cmd: MenuCommand; label: string; keys?: string }[] = [
  { cmd: 'add-folder', label: 'Add Folder…', keys: 'Mod+O' },
  { cmd: 'find', label: 'Focus Search', keys: 'Mod+K' },
  { cmd: 'settings', label: 'Open Settings', keys: 'Mod+,' },
  { cmd: 'select-all', label: 'Select All', keys: 'Mod+A' },
  { cmd: 'select-none', label: 'Select None', keys: 'Mod+D' },
  { cmd: 'undo', label: 'Undo', keys: 'Mod+Z' },
  { cmd: 'redo', label: 'Redo', keys: 'Mod+Shift+Z' },
  { cmd: 'view-grid', label: 'View as Grid', keys: 'Mod+1' },
  { cmd: 'view-list', label: 'View as List', keys: 'Mod+2' },
  { cmd: 'view-timeline', label: 'View as Timeline', keys: 'Mod+3' },
  { cmd: 'view-map', label: 'Show Map', keys: 'Mod+4' },
  { cmd: 'toggle-sidebar', label: 'Toggle Sidebar', keys: 'Mod+Alt+1' },
  { cmd: 'toggle-inspector', label: 'Toggle Inspector', keys: 'Mod+Alt+2' },
  { cmd: 'job-center', label: 'Job Center', keys: 'Mod+J' },
  { cmd: 'slideshow', label: 'Start Slideshow', keys: 'Mod+Shift+S' },
  { cmd: 'zoom-in', label: 'Larger Thumbnails / Zoom In', keys: 'Mod+=' },
  { cmd: 'zoom-out', label: 'Smaller Thumbnails / Zoom Out', keys: 'Mod+-' },
  { cmd: 'find-duplicates', label: 'Find Duplicates…' },
  { cmd: 'import-lightroom', label: 'Import from Lightroom Catalog (.lrcat)…' },
  { cmd: 'import-digikam', label: 'Import from digiKam Database…' },
  { cmd: 'shortcuts', label: 'Keyboard Shortcuts', keys: '?' },
  { cmd: 'go-to', label: 'Go to Folder, Album, Person, Place…', keys: 'Mod+G' },
  { cmd: 'next-folder', label: 'Next Folder', keys: 'Alt+↓' },
  { cmd: 'prev-folder', label: 'Previous Folder', keys: 'Alt+↑' },
  { cmd: 'parent-folder', label: 'Enclosing Folder', keys: 'Alt+←' },
  { cmd: 'quick-look', label: 'Quick Look', keys: 'Space' },
  { cmd: 'tile-style', label: 'Cycle Tile Style (Square / Fit / Justified / Masonry)', keys: 'Shift+J' },
  { cmd: 'preview-pane', label: 'Cycle Preview Pane (Right / Bottom / Filmstrip / Off)', keys: 'Mod+Alt+P' },
  { cmd: 'step-all', label: 'Viewer: Step Through Selection / All', keys: 'Mod+Shift+A' }
]
const MENU_IDS = new Set<string>([...MENU.map((m) => m.cmd), 'command-palette'])

/** Labels for feature commands that are not menu items (others are derived from the command id). */
const FEATURE_LABELS: Record<string, string> = {
  compare: 'Compare Selected Photos',
  'toggle-fullscreen': 'Toggle Full Screen',
  'open-viewer': 'Open Viewer'
}

const BUILTINS: { key: Extract<Source, { kind: 'builtin' }>['key']; label: string }[] = [
  { key: 'all', label: 'All Photos' },
  { key: 'favorites', label: 'Favorites' },
  { key: 'recent_imported', label: 'Recently Added' },
  { key: 'recent_viewed', label: 'Recently Viewed' },
  { key: 'picks', label: 'Picks' },
  { key: 'unrated', label: 'Unrated' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'videos', label: 'Videos' },
  { key: 'raw', label: 'RAW' },
  { key: 'has_gps', label: 'With Location' },
  { key: 'no_gps', label: 'Without Location' },
  { key: 'hidden', label: 'Hidden' },
  { key: 'missing', label: 'Missing Files' }
]

const VIEWS: { view: View; label: string }[] = [
  { view: 'people', label: 'People' },
  { view: 'review', label: 'Review Faces' },
  { view: 'events', label: 'Events & Trips' },
  { view: 'map', label: 'Map' },
  { view: 'duplicates', label: 'Duplicates' },
  { view: 'tags', label: 'Tags' },
  { view: 'culling', label: 'Culling' },
  { view: 'import', label: 'Import' }
]

interface Item {
  id: string
  group: string
  label: string
  keys?: string
  run(): void
}

const prettify = (cmd: string) => cmd.replace(/[-_.]/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
const RECENT_KEY = 'ck.palette.recent'

function buildItems(roots: RootDTO[]): Item[] {
  const st = useApp.getState()
  const items: Item[] = MENU.map((m) => ({ id: `cmd:${m.cmd}`, group: 'Commands', label: m.label, keys: m.keys, run: () => dispatchCommand(m.cmd) }))
  for (const f of features)
    for (const cmd of Object.keys(f.commands ?? {}))
      if (!MENU_IDS.has(cmd)) items.push({ id: `cmd:${cmd}`, group: 'Commands', label: FEATURE_LABELS[cmd] ?? prettify(cmd), run: () => dispatchCommand(cmd) })
  for (const b of BUILTINS)
    items.push({
      id: `go:${b.key}`,
      group: 'Go to',
      label: b.label,
      run: () => st.go({ view: 'browse', source: { kind: 'builtin', key: b.key }, label: b.label })
    })
  for (const v of VIEWS)
    if (viewFor(v.view)) items.push({ id: `view:${v.view}`, group: 'Go to', label: v.label, run: () => st.go({ view: v.view, label: v.label }) })
  for (const r of roots)
    items.push({ id: `root:${r.id}`, group: 'Folders', label: r.name, run: () => st.go({ view: 'browse', source: { kind: 'root', id: r.id }, label: r.name }) })
  for (const s of settingsSections())
    items.push({
      id: `settings:${s.title}`,
      group: 'Settings',
      label: `Settings: ${s.title}`,
      run: () => st.go({ view: 'settings', label: 'Settings', params: { section: s.title } })
    })
  return items
}

export function CommandPalette() {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [roots, setRoots] = useState<RootDTO[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const prev = document.activeElement
    inputRef.current?.focus()
    // Without the folder list the palette still offers every command and view.
    void rpc('library.listRoots', {})
      .then((r) => setRoots(r.filter((x) => x.status !== 'removed')))
      .catch(logged('palette.roots'))
    return () => {
      if (prev instanceof HTMLElement) prev.focus()
    }
  }, [])

  const items = useMemo(() => buildItems(roots), [roots])
  const results = useMemo((): { item: Item; match: FuzzyMatch }[] => {
    if (q.trim()) return fuzzyFilter(items, q, (i) => `${i.label} ${i.group}`, 80)
    const recent = parseRecent(localStorage.getItem(RECENT_KEY))
    const rank = (id: string) => {
      const i = recent.indexOf(id)
      return i < 0 ? 1e6 : i
    }
    return [...items]
      .sort((a, b) => rank(a.id) - rank(b.id))
      .slice(0, 80)
      .map((item) => ({ item, match: { score: 0, positions: [] } }))
  }, [items, q])

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => useApp.getState().set('palette', false)
  const choose = (it: Item) => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(pushRecent(parseRecent(localStorage.getItem(RECENT_KEY)), it.id)))
    close()
    // Run after the palette unmounts so focus returns to the app first.
    setTimeout(() => it.run(), 0)
  }

  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center bg-black/40 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-label="Command palette" className="w-[580px] overflow-hidden rounded-xl border border-line bg-panel text-fg shadow-2xl">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <Search size={15} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setActive(0)
            }}
            placeholder="Type a command or place…"
            role="combobox"
            aria-expanded
            aria-controls="ck-palette-list"
            aria-activedescendant={results[active] ? `ck-palette-${active}` : undefined}
            aria-autocomplete="list"
            className="h-full flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            onKeyDown={(e) => {
              if (e.key === 'Escape') return void (e.preventDefault(), close())
              if (e.key === 'ArrowDown') return void (e.preventDefault(), setActive((a) => Math.min(results.length - 1, a + 1)))
              if (e.key === 'ArrowUp') return void (e.preventDefault(), setActive((a) => Math.max(0, a - 1)))
              if (e.key === 'Enter') {
                e.preventDefault()
                const r = results[active]
                if (r) choose(r.item)
              }
            }}
          />
        </div>
        <div ref={listRef} id="ck-palette-list" role="listbox" aria-label="Commands" className="max-h-[50vh] overflow-y-auto py-1">
          {!results.length && <div className="px-4 py-6 text-center text-muted">No matching commands</div>}
          {results.map(({ item, match }, i) => (
            // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- combobox pattern: focus stays in the input, options are referenced by aria-activedescendant
            <div
              key={item.id}
              id={`ck-palette-${i}`}
              data-i={i}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => setActive(i)}
              onClick={() => choose(item)}
              className={cx('flex h-8 cursor-default items-center gap-3 px-3 text-[13px]', i === active ? 'bg-accent text-white' : '')}
            >
              <span className="min-w-0 flex-1 truncate">{highlight(item.label, match.positions)}</span>
              <span className={cx('text-[11px]', i === active ? 'text-white/80' : 'text-faint')}>{item.group}</span>
              {item.keys && <kbd className={cx('font-mono text-[11px]', i === active ? 'text-white/90' : 'text-muted')}>{keyLabel(item.keys, isMac)}</kbd>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function highlight(label: string, positions: number[]): ReactNode {
  const set = new Set(positions.filter((p) => p < label.length))
  if (!set.size) return label
  return Array.from(label, (ch, i) =>
    set.has(i) ? (
      <b key={i} className="font-semibold underline decoration-1 underline-offset-2">
        {ch}
      </b>
    ) : (
      ch
    )
  )
}

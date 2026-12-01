import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { MenuCommand } from '@shared/native'
import type { RootDTO } from '@shared/types'
import type { Source } from '@shared/query'
import { t, type MessageKey } from '@shared/i18n'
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

const MENU: { cmd: MenuCommand; label: MessageKey; keys?: string }[] = [
  { cmd: 'add-folder', label: 'viewer.palette.menu.addFolder', keys: 'Mod+O' },
  { cmd: 'find', label: 'viewer.palette.menu.find', keys: 'Mod+K' },
  { cmd: 'settings', label: 'viewer.palette.menu.settings', keys: 'Mod+,' },
  { cmd: 'select-all', label: 'viewer.palette.menu.selectAll', keys: 'Mod+A' },
  { cmd: 'select-none', label: 'viewer.palette.menu.selectNone', keys: 'Mod+D' },
  { cmd: 'undo', label: 'viewer.palette.menu.undo', keys: 'Mod+Z' },
  { cmd: 'redo', label: 'viewer.palette.menu.redo', keys: 'Mod+Shift+Z' },
  { cmd: 'view-grid', label: 'viewer.palette.menu.viewGrid', keys: 'Mod+1' },
  { cmd: 'view-list', label: 'viewer.palette.menu.viewList', keys: 'Mod+2' },
  { cmd: 'view-timeline', label: 'viewer.palette.menu.viewTimeline', keys: 'Mod+3' },
  { cmd: 'view-map', label: 'viewer.palette.menu.viewMap', keys: 'Mod+4' },
  { cmd: 'toggle-sidebar', label: 'viewer.palette.menu.toggleSidebar', keys: 'Mod+Alt+1' },
  { cmd: 'toggle-inspector', label: 'viewer.palette.menu.toggleInspector', keys: 'Mod+Alt+2' },
  { cmd: 'job-center', label: 'viewer.palette.menu.jobCenter', keys: 'Mod+J' },
  { cmd: 'slideshow', label: 'viewer.palette.menu.slideshow', keys: 'Mod+Shift+S' },
  { cmd: 'zoom-in', label: 'viewer.palette.menu.zoomIn', keys: 'Mod+=' },
  { cmd: 'zoom-out', label: 'viewer.palette.menu.zoomOut', keys: 'Mod+-' },
  { cmd: 'find-duplicates', label: 'viewer.palette.menu.findDuplicates' },
  { cmd: 'import-lightroom', label: 'viewer.palette.menu.importLightroom' },
  { cmd: 'import-card', label: 'viewer.palette.menu.importCard', keys: 'Mod+Shift+I' },
  { cmd: 'import-digikam', label: 'viewer.palette.menu.importDigikam' },
  { cmd: 'import-applephotos', label: 'viewer.palette.menu.importApplePhotos' },
  { cmd: 'shortcuts', label: 'viewer.palette.menu.shortcuts', keys: '?' },
  { cmd: 'go-to', label: 'viewer.palette.menu.goTo', keys: 'Mod+G' },
  { cmd: 'next-folder', label: 'viewer.palette.menu.nextFolder', keys: 'Alt+↓' },
  { cmd: 'prev-folder', label: 'viewer.palette.menu.prevFolder', keys: 'Alt+↑' },
  { cmd: 'parent-folder', label: 'viewer.palette.menu.parentFolder', keys: 'Alt+←' },
  { cmd: 'quick-look', label: 'viewer.palette.menu.quickLook', keys: 'Space' },
  { cmd: 'tile-style', label: 'viewer.palette.menu.tileStyle', keys: 'Shift+J' },
  { cmd: 'preview-pane', label: 'viewer.palette.menu.previewPane', keys: 'Mod+Alt+P' },
  { cmd: 'step-all', label: 'viewer.palette.menu.stepAll', keys: 'Mod+Shift+A' },
  { cmd: 'rotate-right', label: 'viewer.palette.menu.rotateRight', keys: 'Mod+R' },
  { cmd: 'rotate-left', label: 'viewer.palette.menu.rotateLeft', keys: 'Mod+Alt+R' }
]
const MENU_IDS = new Set<string>([...MENU.map((m) => m.cmd), 'command-palette'])

/** Labels for feature commands that are not menu items (others are derived from the command id). */
const FEATURE_LABELS: Record<string, MessageKey> = {
  compare: 'viewer.palette.feature.compare',
  'toggle-fullscreen': 'viewer.palette.feature.toggleFullscreen',
  'open-viewer': 'viewer.palette.feature.openViewer'
}

const BUILTINS: { key: Extract<Source, { kind: 'builtin' }>['key']; label: MessageKey }[] = [
  { key: 'all', label: 'viewer.palette.builtins.all' },
  { key: 'favorites', label: 'viewer.palette.builtins.favorites' },
  { key: 'recent_imported', label: 'viewer.palette.builtins.recentImported' },
  { key: 'recent_viewed', label: 'viewer.palette.builtins.recentViewed' },
  { key: 'picks', label: 'viewer.palette.builtins.picks' },
  { key: 'unrated', label: 'viewer.palette.builtins.unrated' },
  { key: 'rejected', label: 'viewer.palette.builtins.rejected' },
  { key: 'videos', label: 'viewer.palette.builtins.videos' },
  { key: 'raw', label: 'viewer.palette.builtins.raw' },
  { key: 'has_gps', label: 'viewer.palette.builtins.hasGps' },
  { key: 'no_gps', label: 'viewer.palette.builtins.noGps' },
  { key: 'hidden', label: 'viewer.palette.builtins.hidden' },
  { key: 'missing', label: 'viewer.palette.builtins.missing' }
]

const VIEWS: { view: View; label: MessageKey }[] = [
  { view: 'people', label: 'viewer.palette.views.people' },
  { view: 'review', label: 'viewer.palette.views.review' },
  { view: 'events', label: 'viewer.palette.views.events' },
  { view: 'map', label: 'viewer.palette.views.map' },
  { view: 'duplicates', label: 'viewer.palette.views.duplicates' },
  { view: 'tags', label: 'viewer.palette.views.tags' },
  { view: 'culling', label: 'viewer.palette.views.culling' },
  { view: 'import', label: 'viewer.palette.views.import' }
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
  const commands = t('viewer.palette.groups.commands')
  const goTo = t('viewer.palette.groups.goTo')
  const items: Item[] = MENU.map((m) => ({ id: `cmd:${m.cmd}`, group: commands, label: t(m.label), keys: m.keys, run: () => dispatchCommand(m.cmd) }))
  for (const f of features)
    for (const cmd of Object.keys(f.commands ?? {}))
      if (!MENU_IDS.has(cmd)) {
        const key = FEATURE_LABELS[cmd]
        items.push({ id: `cmd:${cmd}`, group: commands, label: key ? t(key) : prettify(cmd), run: () => dispatchCommand(cmd) })
      }
  for (const b of BUILTINS) {
    const label = t(b.label)
    items.push({
      id: `go:${b.key}`,
      group: goTo,
      label,
      run: () => st.go({ view: 'browse', source: { kind: 'builtin', key: b.key }, label })
    })
  }
  for (const v of VIEWS) {
    const label = t(v.label)
    if (viewFor(v.view)) items.push({ id: `view:${v.view}`, group: goTo, label, run: () => st.go({ view: v.view, label }) })
  }
  for (const r of roots)
    items.push({
      id: `root:${r.id}`,
      group: t('viewer.palette.groups.folders'),
      label: r.name,
      run: () => st.go({ view: 'browse', source: { kind: 'root', id: r.id }, label: r.name })
    })
  for (const s of settingsSections())
    items.push({
      id: `settings:${s.title}`,
      group: t('viewer.palette.groups.settings'),
      label: t('viewer.palette.settingsItem', { section: s.title }),
      run: () => st.go({ view: 'settings', label: t('viewer.palette.settings'), params: { section: s.title } })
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
      <div
        role="dialog"
        aria-label={t('viewer.palette.dialog')}
        className="w-[580px] overflow-hidden rounded-xl border border-line bg-panel text-fg shadow-2xl"
      >
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <Search size={15} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setActive(0)
            }}
            placeholder={t('viewer.palette.placeholder')}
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
        <div ref={listRef} id="ck-palette-list" role="listbox" aria-label={t('viewer.palette.list')} className="max-h-[50vh] overflow-y-auto py-1">
          {!results.length && <div className="px-4 py-6 text-center text-muted">{t('viewer.palette.empty')}</div>}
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

import { ArrowDownUp, ChevronLeft, ChevronRight, Filter, Globe, LayoutGrid, List, Navigation, PanelLeft, PanelRight, Rows3, Settings, X } from 'lucide-react'
import type { RuleNode, SortKey } from '@shared/query'
import { native } from '../lib/rpc'
import { isMac } from '../lib/rpc'
import { useApp } from '../stores/app'
import { SearchBox } from './SearchBox'
import { COLOR_LABELS, IconButton, LABEL_COLORS, cx } from './ui'
import { Breadcrumb } from '../features/goto/Breadcrumb'
import { PreviewPaneButton, TileStyleButton } from '../features/viewer/BrowseControls'
import { startsAscending } from '../features/viewer/listColumns'
import { DateRangePicker, ListPicker, cameraOptions, personOptions, placeOptions, tagOptions } from './FilterPickers'

/** Toolbar (UI_UX §2): navigation, Go to, breadcrumb, search, filter/sort, layouts + tile style + preview pane, panels. */

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'taken', label: 'Date Taken' },
  { key: 'imported', label: 'Date Added' },
  { key: 'modified', label: 'Date Modified' },
  { key: 'name', label: 'File Name' },
  { key: 'folder', label: 'Folder' },
  { key: 'rating', label: 'Rating' },
  { key: 'label', label: 'Color Label' },
  { key: 'flag', label: 'Pick / Reject' },
  { key: 'size', label: 'File Size' },
  { key: 'pixels', label: 'Dimensions' },
  { key: 'type', label: 'File Type' },
  { key: 'camera', label: 'Camera' },
  { key: 'lens', label: 'Lens' },
  { key: 'iso', label: 'ISO' },
  { key: 'aperture', label: 'Aperture' },
  { key: 'shutter', label: 'Shutter Speed' },
  { key: 'focal', label: 'Focal Length' },
  { key: 'manual', label: 'Album Order' },
  { key: 'random', label: 'Shuffle' }
]

async function sortMenu() {
  const st = useApp.getState()
  const cur = st.sort
  const r = await native('menu.popup', {
    items: [
      { id: 'default', label: 'Default', type: 'checkbox', checked: !cur },
      { type: 'separator' },
      ...SORTS.map((s) => ({ id: s.key, label: s.label, type: 'checkbox' as const, checked: cur?.key === s.key })),
      { type: 'separator' },
      { id: 'asc', label: 'Ascending', type: 'checkbox', checked: cur?.dir === 'asc' },
      { id: 'desc', label: 'Descending', type: 'checkbox', checked: !cur || cur.dir === 'desc' }
    ]
  })
  if (!r) return
  if (r === 'default') st.setSort(null)
  else if (r === 'asc' || r === 'desc') st.setSort({ key: cur?.key ?? 'taken', dir: r })
  else {
    const key = SORTS.find((s) => s.key === r)?.key
    if (key) st.setSort({ key, dir: cur?.dir ?? (startsAscending(key) ? 'asc' : 'desc') })
  }
}

export function Toolbar() {
  const s = useApp()
  const browse = s.nav.view === 'browse'
  return (
    <header className={cx('drag flex h-10 shrink-0 items-center gap-1 border-b border-line bg-panel px-2', isMac && 'pl-[78px]')}>
      <IconButton label="Toggle sidebar" active={s.sidebar} onClick={() => s.set('sidebar', !s.sidebar)}>
        <PanelLeft size={16} />
      </IconButton>
      <IconButton label="Back" onClick={s.goBack} disabled={!s.back.length}>
        <ChevronLeft size={16} />
      </IconButton>
      <IconButton label="Forward" onClick={s.goForward} disabled={!s.forward.length}>
        <ChevronRight size={16} />
      </IconButton>
      <IconButton label="Go to (⌘G)" active={s.goto} onClick={() => s.set('goto', !s.goto)}>
        <Navigation size={15} />
      </IconButton>
      <Breadcrumb />
      <SearchBox />
      <IconButton label="Filter (⌘F)" active={s.filterBar || !!s.filters} onClick={() => s.set('filterBar', !s.filterBar)}>
        <Filter size={15} />
      </IconButton>
      <IconButton label="Sort" active={!!s.sort} onClick={() => void sortMenu()}>
        <ArrowDownUp size={15} />
      </IconButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <IconButton label="Grid (⌘1)" active={browse && s.layout === 'grid'} onClick={() => s.setLayout('grid')}>
        <LayoutGrid size={15} />
      </IconButton>
      <IconButton label="List (⌘2)" active={browse && s.layout === 'list'} onClick={() => s.setLayout('list')}>
        <List size={15} />
      </IconButton>
      <IconButton label="Timeline (⌘3)" active={browse && s.layout === 'timeline'} onClick={() => s.setLayout('timeline')}>
        <Rows3 size={15} />
      </IconButton>
      <TileStyleButton />
      <PreviewPaneButton />
      <IconButton label="Map (⌘4)" active={s.nav.view === 'map'} onClick={() => s.go({ view: 'map', label: 'Map' })}>
        <Globe size={15} />
      </IconButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <IconButton label="Settings (⌘,)" active={s.nav.view === 'settings'} onClick={() => s.go({ view: 'settings', label: 'Settings' })}>
        <Settings size={15} />
      </IconButton>
      <IconButton label="Toggle inspector" active={s.inspector} onClick={() => s.set('inspector', !s.inspector)}>
        <PanelRight size={16} />
      </IconButton>
    </header>
  )
}

type Leaf = Extract<RuleNode, { field: string }>

function leaves(n: RuleNode | null): Leaf[] {
  if (!n) return []
  if ('field' in n) return [n]
  if (n.op === 'and') return n.rules.flatMap(leaves)
  return []
}

const PLACE_FIELDS = ['country', 'admin1', 'city']

/** Filter bar (BRW-10): quick refinements combined with AND (wraps onto a second row when narrow). */
export function FilterBar() {
  const filters = useApp((s) => s.filters)
  const setFilters = useApp((s) => s.setFilters)
  const ls = leaves(filters)
  const get = (field: string) => ls.find((l) => l.field === field)
  /** Replace every leaf on `fields` by `next`. */
  const putAll = (fields: string[], next: Leaf[]) => {
    const all = [...ls.filter((l) => !fields.includes(l.field)), ...next]
    setFilters(all.length ? { op: 'and', rules: all } : null)
  }
  const put = (field: string, leaf: Leaf | null) => putAll([field], leaf ? [leaf] : [])
  const rating = get('rating')
  const label = get('label')
  const flag = get('flag')
  const type = get('media_type')
  const camera = get('camera')
  const tag = get('tag')
  const person = get('person')
  const country = get('country')
  const city = get('city')
  const first = (l: Leaf | undefined) => (l ? (Array.isArray(l.value) ? l.value[0] : l.value) : undefined)
  const tagId = first(tag)
  const personId = first(person)
  const chip = (on: boolean) => cx('h-6 rounded-md px-2 text-xs', on ? 'bg-accent/30 text-fg' : 'text-muted hover:bg-elev hover:text-fg')
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-3 py-1.5 text-xs">
      <DateRangePicker leaf={get('taken')} onChange={(l) => put('taken', l)} />
      <ListPicker
        title="Camera"
        activeKey={camera ? `cam:${String(camera.value).toLowerCase()}` : null}
        fallback={camera ? String(camera.value) : null}
        load={cameraOptions}
        onPick={(o) => putAll(['camera'], o?.leaves ?? [])}
        empty="No camera metadata yet"
      />
      <ListPicker
        title="Tag"
        activeKey={tagId === undefined ? null : `tag:${tagId}`}
        fallback={typeof tagId === 'string' ? tagId : null}
        load={tagOptions}
        onPick={(o) => putAll(['tag'], o?.leaves ?? [])}
        empty="No tags yet"
      />
      <ListPicker
        title="Person"
        activeKey={personId === undefined ? null : `person:${personId}`}
        fallback={typeof personId === 'string' ? personId : null}
        load={personOptions}
        onPick={(o) => putAll(['person'], o?.leaves ?? [])}
        empty="No named people yet"
      />
      <ListPicker
        title="Place"
        activeKey={country || city ? (city ? `city:${String(country?.value ?? '')}:${String(city.value)}` : `cc:${String(country?.value)}`) : null}
        fallback={city ? String(city.value) : country ? String(country.value) : null}
        load={placeOptions}
        onPick={(o) => putAll(PLACE_FIELDS, o?.leaves ?? [])}
        empty="No places yet"
      />
      {get('bbox') && (
        <button className={cx(chip(true), 'flex items-center gap-1')} title="Photos inside the area selected on the map" onClick={() => put('bbox', null)}>
          Map area <X size={11} />
        </button>
      )}
      <div className="mx-2 h-4 w-px bg-line" />
      <span className="mr-1 text-faint">Rating ≥</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          className={chip(rating?.value === n)}
          onClick={() => put('rating', rating?.value === n ? null : { field: 'rating', cmp: '>=', value: n })}
        >
          {n}★
        </button>
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      {COLOR_LABELS.map((l) => (
        <button
          key={l}
          aria-label={`${l} label`}
          onClick={() => put('label', label?.value === l ? null : { field: 'label', cmp: '=', value: l })}
          className={cx('h-4 w-4 rounded-full border-2', label?.value === l ? 'border-fg' : 'border-transparent')}
          style={{ background: LABEL_COLORS[l] }}
        />
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      <button className={chip(flag?.value === 'pick')} onClick={() => put('flag', flag?.value === 'pick' ? null : { field: 'flag', cmp: '=', value: 'pick' })}>
        Picks
      </button>
      <button className={chip(flag?.cmp === '!=')} onClick={() => put('flag', flag?.cmp === '!=' ? null : { field: 'flag', cmp: '!=', value: 'reject' })}>
        Hide rejects
      </button>
      <div className="mx-2 h-4 w-px bg-line" />
      {(['image', 'raw', 'video'] as const).map((t) => (
        <button
          key={t}
          className={chip(type?.value === t)}
          onClick={() => put('media_type', type?.value === t ? null : { field: 'media_type', cmp: '=', value: t })}
        >
          {t === 'image' ? 'Photos' : t === 'raw' ? 'RAW' : 'Videos'}
        </button>
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      <button className={chip(!!get('has_gps'))} onClick={() => put('has_gps', get('has_gps') ? null : { field: 'has_gps', cmp: '=', value: true })}>
        Has location
      </button>
      <button className={chip(!!get('has_faces'))} onClick={() => put('has_faces', get('has_faces') ? null : { field: 'has_faces', cmp: '=', value: true })}>
        Has faces
      </button>
      <button className={chip(!!get('favorite'))} onClick={() => put('favorite', get('favorite') ? null : { field: 'favorite', cmp: '=', value: true })}>
        Favorites
      </button>
      <div className="flex-1" />
      {filters && (
        <button className="text-accent hover:underline" onClick={() => setFilters(null)}>
          Clear filters
        </button>
      )}
    </div>
  )
}

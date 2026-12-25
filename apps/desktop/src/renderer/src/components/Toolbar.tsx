import { useShallow } from 'zustand/react/shallow'
import { ArrowDownUp, ChevronLeft, ChevronRight, Filter, Globe, LayoutGrid, List, Navigation, PanelLeft, PanelRight, Rows3, Settings, X } from 'lucide-react'
import type { RuleNode, SortKey } from '@shared/query'
import { t } from '@shared/i18n'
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

// Literal tuple (not SortKey[]): `shell.sort.${key}` must type-check against the catalog; `score` is internal (ranked results).
const SORTS = [
  'taken',
  'imported',
  'modified',
  'name',
  'folder',
  'rating',
  'label',
  'flag',
  'size',
  'pixels',
  'type',
  'camera',
  'lens',
  'iso',
  'aperture',
  'shutter',
  'focal',
  'manual',
  'random'
] as const satisfies readonly SortKey[]

async function sortMenu() {
  const st = useApp.getState()
  const cur = st.sort
  const r = await native('menu.popup', {
    items: [
      { id: 'default', label: t('shell.sort.default'), type: 'checkbox', checked: !cur },
      { type: 'separator' },
      ...SORTS.map((key) => ({ id: key, label: t(`shell.sort.${key}`), type: 'checkbox' as const, checked: cur?.key === key })),
      { type: 'separator' },
      { id: 'asc', label: t('shell.sort.ascending'), type: 'checkbox', checked: cur?.dir === 'asc' },
      { id: 'desc', label: t('shell.sort.descending'), type: 'checkbox', checked: !cur || cur.dir === 'desc' }
    ]
  })
  if (!r) return
  if (r === 'default') st.setSort(null)
  else if (r === 'asc' || r === 'desc') st.setSort({ key: cur?.key ?? 'taken', dir: r })
  else {
    const key = SORTS.find((k) => k === r)
    if (key) st.setSort({ key, dir: cur?.dir ?? (startsAscending(key) ? 'asc' : 'desc') })
  }
}

export function Toolbar() {
  const s = useApp(
    useShallow((a) => ({
      view: a.nav.view,
      layout: a.layout,
      canGoBack: a.back.length > 0,
      canGoForward: a.forward.length > 0,
      sidebar: a.sidebar,
      inspector: a.inspector,
      goto: a.goto,
      filterBar: a.filterBar,
      filtered: !!a.filters,
      sorted: !!a.sort,
      set: a.set,
      go: a.go,
      goBack: a.goBack,
      goForward: a.goForward,
      setLayout: a.setLayout
    }))
  )
  const browse = s.view === 'browse'
  return (
    <header className={cx('drag flex h-10 shrink-0 items-center gap-1 border-b border-line bg-panel px-2', isMac && 'pl-[78px]')}>
      <IconButton label={t('shell.toolbar.toggleSidebar')} active={s.sidebar} onClick={() => s.set('sidebar', !s.sidebar)}>
        <PanelLeft size={16} />
      </IconButton>
      <IconButton label={t('common.back')} onClick={s.goBack} disabled={!s.canGoBack}>
        <ChevronLeft size={16} />
      </IconButton>
      <IconButton label={t('shell.toolbar.forward')} onClick={s.goForward} disabled={!s.canGoForward}>
        <ChevronRight size={16} />
      </IconButton>
      <IconButton label={t('shell.toolbar.goto')} active={s.goto} onClick={() => s.set('goto', !s.goto)}>
        <Navigation size={15} />
      </IconButton>
      <Breadcrumb />
      <SearchBox />
      <IconButton label={t('shell.toolbar.filter')} active={s.filterBar || s.filtered} onClick={() => s.set('filterBar', !s.filterBar)}>
        <Filter size={15} />
      </IconButton>
      <IconButton label={t('shell.toolbar.sort')} active={s.sorted} onClick={() => void sortMenu()}>
        <ArrowDownUp size={15} />
      </IconButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <IconButton label={t('shell.toolbar.grid')} active={browse && s.layout === 'grid'} onClick={() => s.setLayout('grid')}>
        <LayoutGrid size={15} />
      </IconButton>
      <IconButton label={t('shell.toolbar.list')} active={browse && s.layout === 'list'} onClick={() => s.setLayout('list')}>
        <List size={15} />
      </IconButton>
      <IconButton label={t('shell.toolbar.timeline')} active={browse && s.layout === 'timeline'} onClick={() => s.setLayout('timeline')}>
        <Rows3 size={15} />
      </IconButton>
      <TileStyleButton />
      <PreviewPaneButton />
      <IconButton label={t('shell.toolbar.map')} active={s.view === 'map'} onClick={() => s.go({ view: 'map', label: t('shell.nav.map') })}>
        <Globe size={15} />
      </IconButton>
      <div className="mx-1 h-5 w-px bg-line" />
      <IconButton label={t('shell.toolbar.settings')} active={s.view === 'settings'} onClick={() => s.go({ view: 'settings', label: t('shell.nav.settings') })}>
        <Settings size={15} />
      </IconButton>
      <IconButton label={t('shell.toolbar.toggleInspector')} active={s.inspector} onClick={() => s.set('inspector', !s.inspector)}>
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
  const admin1 = get('admin1')
  const city = get('city')
  const first = (l: Leaf | undefined) => (l ? (Array.isArray(l.value) ? l.value[0] : l.value) : undefined)
  const tagId = first(tag)
  const personId = first(person)
  const chip = (on: boolean) => cx('h-6 rounded-md px-2 text-xs', on ? 'bg-accent/30 text-fg' : 'text-muted hover:bg-elev hover:text-fg')
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-3 py-1.5 text-xs">
      <DateRangePicker leaf={get('taken')} onChange={(l) => put('taken', l)} />
      <ListPicker
        title={t('shell.filter.camera')}
        activeKey={camera ? `cam:${String(camera.value).toLowerCase()}` : null}
        fallback={camera ? String(camera.value) : null}
        load={cameraOptions}
        onPick={(o) => putAll(['camera'], o?.leaves ?? [])}
        empty={t('shell.filter.noCameras')}
      />
      <ListPicker
        title={t('shell.filter.tag')}
        activeKey={tagId === undefined ? null : `tag:${tagId}`}
        fallback={typeof tagId === 'string' ? tagId : null}
        load={tagOptions}
        onPick={(o) => putAll(['tag'], o?.leaves ?? [])}
        empty={t('shell.filter.noTags')}
      />
      <ListPicker
        title={t('shell.filter.person')}
        activeKey={personId === undefined ? null : `person:${personId}`}
        fallback={typeof personId === 'string' ? personId : null}
        load={personOptions}
        onPick={(o) => putAll(['person'], o?.leaves ?? [])}
        empty={t('shell.filter.noPeople')}
      />
      <ListPicker
        title={t('shell.filter.place')}
        activeKey={
          country || city
            ? city
              ? `city:${String(country?.value ?? '')}:${admin1 ? String(admin1.value) : ''}:${String(city.value)}`
              : `cc:${String(country?.value)}`
            : null
        }
        fallback={city ? String(city.value) : country ? String(country.value) : null}
        load={placeOptions}
        onPick={(o) => putAll(PLACE_FIELDS, o?.leaves ?? [])}
        empty={t('shell.filter.noPlaces')}
      />
      {get('bbox') && (
        <button className={cx(chip(true), 'flex items-center gap-1')} title={t('shell.filter.mapAreaTitle')} onClick={() => put('bbox', null)}>
          {t('shell.filter.mapArea')} <X size={11} />
        </button>
      )}
      <div className="mx-2 h-4 w-px bg-line" />
      <span className="mr-1 text-faint">{t('shell.filter.ratingAtLeast')}</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          className={chip(rating?.value === n)}
          onClick={() => put('rating', rating?.value === n ? null : { field: 'rating', cmp: '>=', value: n })}
        >
          {t('shell.filter.stars', { n })}
        </button>
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      {COLOR_LABELS.map((l) => (
        <button
          key={l}
          aria-label={t('shell.filter.colorLabel', { color: l })}
          onClick={() => put('label', label?.value === l ? null : { field: 'label', cmp: '=', value: l })}
          className={cx('h-4 w-4 rounded-full border-2', label?.value === l ? 'border-fg' : 'border-transparent')}
          style={{ background: LABEL_COLORS[l] }}
        />
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      <button className={chip(flag?.value === 'pick')} onClick={() => put('flag', flag?.value === 'pick' ? null : { field: 'flag', cmp: '=', value: 'pick' })}>
        {t('shell.filter.picks')}
      </button>
      <button className={chip(flag?.cmp === '!=')} onClick={() => put('flag', flag?.cmp === '!=' ? null : { field: 'flag', cmp: '!=', value: 'reject' })}>
        {t('shell.filter.hideRejects')}
      </button>
      <div className="mx-2 h-4 w-px bg-line" />
      {(['image', 'raw', 'video'] as const).map((mt) => (
        <button
          key={mt}
          className={chip(type?.value === mt)}
          onClick={() => put('media_type', type?.value === mt ? null : { field: 'media_type', cmp: '=', value: mt })}
        >
          {mt === 'image' ? t('shell.filter.photos') : mt === 'raw' ? t('shell.filter.raw') : t('shell.filter.videos')}
        </button>
      ))}
      <div className="mx-2 h-4 w-px bg-line" />
      <button className={chip(!!get('has_gps'))} onClick={() => put('has_gps', get('has_gps') ? null : { field: 'has_gps', cmp: '=', value: true })}>
        {t('shell.filter.hasLocation')}
      </button>
      <button className={chip(!!get('has_faces'))} onClick={() => put('has_faces', get('has_faces') ? null : { field: 'has_faces', cmp: '=', value: true })}>
        {t('shell.filter.hasFaces')}
      </button>
      <button className={chip(!!get('favorite'))} onClick={() => put('favorite', get('favorite') ? null : { field: 'favorite', cmp: '=', value: true })}>
        {t('shell.filter.favorites')}
      </button>
      <div className="flex-1" />
      {filters && (
        <button className="text-accent hover:underline" onClick={() => setFilters(null)}>
          {t('shell.filter.clear')}
        </button>
      )}
    </div>
  )
}

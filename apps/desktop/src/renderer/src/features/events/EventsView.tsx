import { useMemo, useState } from 'react'
import { Calendar, CalendarDays, Globe, MapPin, Pencil, Plane, RefreshCw, Sparkles } from 'lucide-react'
import type { EventDTO } from '@shared/contract/events'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { thumbUrl } from '../../lib/thumb'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { Button, Empty, IconButton, Input, Tabs, cx } from '../../components/ui'
import { openEvent, renameEvent, useEvents } from './data'
import { eventDates, eventsByYear } from './format'

/** Events & trips (after-task #5): sidebar section with recent ones and the Events view of cards. */

export function EventsSection() {
  const { data } = useEvents('all', 8)
  if (!data?.total) return null
  const menu = async (e: EventDTO) => {
    const r = await native('menu.popup', {
      items: [{ id: 'rename', label: t('events.menuRename') }, ...(e.center ? [{ id: 'map', label: t('events.menuShowOnMap') }] : [])]
    })
    if (r === 'rename') useApp.getState().go({ view: 'events', label: t('events.section'), params: { rename: e.id } })
    if (r === 'map') useApp.getState().go({ view: 'map', source: { kind: 'event', id: e.id }, label: e.title })
  }
  return (
    <SidebarSection title={t('events.section')}>
      {data.items.map((e) => (
        <SidebarItem
          key={e.id}
          icon={e.kind === 'trip' ? <Plane size={14} /> : <Calendar size={14} />}
          tint="orange"
          label={e.title}
          count={e.photoCount}
          source={{ kind: 'event', id: e.id }}
          onContextMenu={() => void menu(e)}
        />
      ))}
      <SidebarItem
        icon={<CalendarDays size={14} />}
        tint="orange"
        label={data.total > data.items.length ? t('events.allEventsCount', { count: data.total }) : t('events.allEvents')}
        view="events"
      />
    </SidebarSection>
  )
}

function Title({ e, editing, setEditing }: { e: EventDTO; editing: boolean; setEditing: (v: boolean) => void }) {
  const [draft, setDraft] = useState(e.title)
  // A new title (rename elsewhere, recompute) replaces the draft.
  const [title, setTitle] = useState(e.title)
  if (title !== e.title) {
    setTitle(e.title)
    setDraft(e.title)
  }
  if (editing)
    return (
      <Input
        autoFocus
        onFocus={(ev) => ev.currentTarget.select()}
        value={draft}
        onClick={(ev) => ev.stopPropagation()}
        onChange={(ev) => setDraft(ev.target.value)}
        onKeyDown={(ev) => {
          ev.stopPropagation()
          if (ev.key === 'Enter') {
            setEditing(false)
            if (draft.trim() !== e.title) void renameEvent(e.id, draft)
          } else if (ev.key === 'Escape') {
            setEditing(false)
            setDraft(e.title)
          }
        }}
        onBlur={() => {
          setEditing(false)
          if (draft.trim() !== e.title) void renameEvent(e.id, draft)
        }}
        placeholder={e.autoTitle ?? t('events.titlePlaceholder')}
        className="h-6 w-full text-[13px] font-medium"
      />
    )
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="truncate text-[13px] font-medium" title={e.userTitle && e.autoTitle ? t('events.renamedFrom', { title: e.autoTitle }) : e.title}>
        {e.title}
      </span>
      <IconButton
        label={t('events.rename')}
        className="h-5 w-5 shrink-0 opacity-0 group-hover:opacity-100"
        onClick={(ev) => {
          ev.stopPropagation()
          setEditing(true)
        }}
      >
        <Pencil size={11} />
      </IconButton>
    </div>
  )
}

function Card({ e, renaming, setRenaming }: { e: EventDTO; renaming: boolean; setRenaming: (v: boolean) => void }) {
  const trip = e.kind === 'trip'
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => openEvent(e)}
      onKeyDown={(ev) => ev.key === 'Enter' && !renaming && openEvent(e)}
      onDoubleClick={(ev) => {
        ev.stopPropagation()
        setRenaming(true)
      }}
      className={cx(
        'group flex cursor-default flex-col overflow-hidden rounded-lg border bg-panel text-left transition-colors hover:bg-elev/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        trip ? 'border-accent/60 shadow-[0_0_0_1px_rgba(10,132,255,0.25)]' : 'border-line'
      )}
    >
      <div className="relative aspect-[3/2] bg-panel-2">
        {e.coverPhotoId !== null && (
          <img src={thumbUrl(e.coverPhotoId, 320, e.coverTv)} alt="" loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        )}
        {trip && (
          <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow">
            <Plane size={11} /> {t('events.tripBadge', { days: e.dayCount })}
          </span>
        )}
        <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 text-[11px] text-white tabular">{fmtCount(e.photoCount)}</span>
        {!e.userTitle && (
          <span
            className="absolute right-2 top-2 rounded-full border border-dashed border-white/60 bg-black/40 p-1 text-white/90"
            title={t('events.autoTitle')}
          >
            <Sparkles size={10} />
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
        <Title e={e} editing={renaming} setEditing={setRenaming} />
        <div className="truncate text-[12px] text-muted">{eventDates(e)}</div>
        {(e.placeName || e.country) && (
          <div className="flex min-w-0 items-center gap-1 text-[12px] text-faint">
            <MapPin size={11} className="shrink-0" />
            <span className="truncate">{[e.placeName, e.placeName === e.country ? null : e.country].filter(Boolean).join(' · ')}</span>
            {trip && e.distanceKm !== null && <span className="shrink-0">{t('events.kmFromHome', { km: e.distanceKm })}</span>}
          </div>
        )}
      </div>
    </div>
  )
}

export function EventsView() {
  const [kind, setKind] = useState<'all' | 'trip' | 'event'>('all')
  const { data, reload } = useEvents(kind, 2000)
  const params = useApp((s) => s.nav.params)
  const [renaming, setRenaming] = useState<number | null>(typeof params?.rename === 'number' ? params.rename : null)
  const [busy, setBusy] = useState(false)
  // A "Rename…" request from the sidebar navigates here with params.rename.
  const [seenParams, setSeenParams] = useState(params)
  if (seenParams !== params) {
    setSeenParams(params)
    if (typeof params?.rename === 'number') setRenaming(params.rename)
  }
  const years = useMemo(() => eventsByYear(data?.items ?? []), [data])
  const recompute = async () => {
    setBusy(true)
    try {
      const r = await rpc('events.recompute', {})
      useApp.getState().toast(t('events.recomputed', { trips: r.trips, events: r.events }), 'success')
      reload()
    } catch (e) {
      toastError(e, 'events.recompute')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-4">
        <CalendarDays size={15} className="text-muted" />
        <h1 className="text-[13px] font-semibold">{t('events.heading')}</h1>
        <Tabs
          value={kind}
          onChange={setKind}
          tabs={[
            { id: 'all', label: t('events.tabAll') },
            { id: 'trip', label: t('events.tabTrips') },
            { id: 'event', label: t('events.tabEvents') }
          ]}
        />
        <span className="text-[12px] text-faint tabular">{data ? fmtCount(data.total) : ''}</span>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => useApp.getState().go({ view: 'settings', label: t('events.navSettings') })}>
          {t('events.settings')}
        </Button>
        <Button size="sm" onClick={() => void recompute()} disabled={busy}>
          <RefreshCw size={12} className={cx(busy && 'animate-spin')} /> {t('events.recompute')}
        </Button>
      </div>
      {data && !data.items.length ? (
        <Empty
          title={kind === 'trip' ? t('events.noTrips') : t('events.noEvents')}
          action={
            <Button onClick={() => void recompute()} disabled={busy}>
              {t('events.findNow')}
            </Button>
          }
        >
          {t('events.emptyBody')}
        </Empty>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {years.map(([y, items]) => (
            <section key={y}>
              <h2 className="sticky top-0 z-10 flex items-center gap-2 bg-bg/95 py-2 text-[15px] font-semibold backdrop-blur">
                {y}
                <span className="text-[12px] font-normal text-faint">
                  {items.filter((e) => e.kind === 'trip').length ? t('events.yearTrips', { count: items.filter((e) => e.kind === 'trip').length }) : ''}
                  {t('events.yearPhotos', { count: items.reduce((s, e) => s + e.photoCount, 0) })}
                </span>
                {items.some((e) => e.center) && (
                  <IconButton
                    label={t('events.showYearOnMap', { year: String(y) })}
                    className="h-6 w-6"
                    onClick={() => useApp.getState().go({ view: 'map', source: { kind: 'year', year: y }, label: String(y) })}
                  >
                    <Globe size={13} />
                  </IconButton>
                )}
              </h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                {items.map((e) => (
                  <Card key={e.id} e={e} renaming={renaming === e.id} setRenaming={(v) => setRenaming(v ? e.id : null)} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

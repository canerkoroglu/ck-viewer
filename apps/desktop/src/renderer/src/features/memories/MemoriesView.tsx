import { useState, type ReactNode } from 'react'
import { CalendarHeart, Images, Plane, RotateCw, Trophy, User } from 'lucide-react'
import type { MemoryCardDTO } from '@shared/contract/memories'
import { faceUrl, thumbUrl } from '../../lib/thumb'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, IconButton, cx } from '../../components/ui'
import { eventDates } from '../events/format'
import { openCard, useMemories } from './data'
import { dayDate, localToday } from './day'

/** "For You" start screen: On this day, recent trips & events, this month in past years, people, best of. */

const DAY = 86_400_000
const DAY_FMT = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const TODAY_FMT = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const MONTH_ONLY = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' })
const RANGE_FMT = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

const photos = (n: number) => `${fmtCount(n)} ${n === 1 ? 'item' : 'items'}`

function subtitle(c: MemoryCardDTO): string {
  switch (c.kind) {
    case 'on_this_day':
      // Window is the anniversary ± 1 day; the middle day is the anniversary.
      return c.key === 'otd:all' ? `${photos(c.count)} across the years` : DAY_FMT.format(new Date(c.start + DAY))
    case 'month':
      return c.yearsAgo === 1 ? '1 year ago' : `${c.yearsAgo ?? 0} years ago`
    case 'event':
      return c.event ? eventDates(c.event) : RANGE_FMT.formatRange(new Date(c.start), new Date(c.end - 1))
    case 'person':
    case 'best':
      return RANGE_FMT.formatRange(new Date(c.start), new Date(c.end - 1))
  }
}

/** 1–4 thumbnails: full, halves, one large + two stacked, or 2×2. */
function Collage({ covers, big }: { covers: MemoryCardDTO['covers']; big?: boolean }) {
  const tier = big ? 640 : 320
  const img = (i: number, cls: string) => {
    const c = covers[i]
    return c ? (
      <img
        key={c.id}
        src={thumbUrl(c.id, i === 0 ? tier : 320, c.tv)}
        alt=""
        loading="lazy"
        draggable={false}
        className={cx('h-full w-full object-cover', cls)}
      />
    ) : null
  }
  const n = covers.length
  if (n <= 1) return <div className="absolute inset-0">{img(0, '')}</div>
  if (n === 2) return <div className="absolute inset-0 grid grid-cols-2 gap-0.5">{[img(0, ''), img(1, '')]}</div>
  if (n === 3)
    return (
      <div className="absolute inset-0 grid grid-cols-[2fr_1fr] grid-rows-2 gap-0.5">
        {img(0, 'row-span-2')}
        {img(1, '')}
        {img(2, '')}
      </div>
    )
  return <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-0.5">{[0, 1, 2, 3].map((i) => img(i, ''))}</div>
}

function Card({ c, big, badge }: { c: MemoryCardDTO; big?: boolean; badge?: ReactNode }) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${c.title}, ${subtitle(c)}, ${photos(c.count)}`}
      onClick={() => openCard(c)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          openCard(c)
        }
      }}
      className={cx(
        'group flex cursor-default flex-col overflow-hidden rounded-lg border bg-panel text-left transition-colors hover:bg-elev/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        c.event?.kind === 'trip' ? 'border-accent/60' : 'border-line'
      )}
    >
      <div className={cx('relative bg-panel-2', big ? 'aspect-[16/7]' : 'aspect-[3/2]')}>
        <Collage covers={c.covers} big={big} />
        {badge && (
          <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white shadow">
            {badge}
          </span>
        )}
        <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 text-[11px] text-white tabular">{fmtCount(c.count)}</span>
        {c.kind === 'person' && c.faceId !== null && c.faceId !== undefined && (
          <img
            src={faceUrl(c.faceId, 96)}
            alt=""
            draggable={false}
            className="absolute bottom-2 left-2 h-10 w-10 rounded-full border-2 border-panel object-cover shadow"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
        <div className={cx('truncate font-semibold', big ? 'text-[15px]' : 'text-[13px]')}>{c.title}</div>
        <div className="truncate text-[12px] text-muted">{subtitle(c)}</div>
      </div>
    </div>
  )
}

function Shelf({ title, icon, right, children }: { title: string; icon: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h2 className="mb-2 flex items-center gap-2 text-[15px] font-semibold">
        <span className="text-muted">{icon}</span>
        {title}
        <div className="flex-1" />
        {right}
      </h2>
      {children}
    </section>
  )
}

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3'

export function MemoriesView() {
  const { data, error, reload } = useMemories()
  const go = useApp((s) => s.go)
  // The day the cards are for (Core echoes the requested day); the mount day until they arrive.
  const [mountDay] = useState(localToday)
  const header = (
    <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-4">
      <CalendarHeart size={15} className="text-muted" />
      <h1 className="text-[13px] font-semibold">For You</h1>
      <span className="text-[12px] text-faint">{TODAY_FMT.format(dayDate(data?.today ?? mountDay))}</span>
      <div className="flex-1" />
      <IconButton label="Refresh" onClick={reload}>
        <RotateCw size={13} />
      </IconButton>
    </div>
  )
  if (error && !data)
    return (
      <div className="flex h-full flex-col">
        {header}
        <Empty title="Memories are not available" action={<Button onClick={reload}>Try again</Button>}>
          {error}
        </Empty>
      </div>
    )
  if (!data) return <div className="flex h-full flex-col">{header}</div>
  const nothing = !data.onThisDay.length && !data.trips.length && !data.months.length && !data.people.length && !data.bestOf
  const otdAll = data.onThisDayAll
  return (
    <div className="flex h-full flex-col">
      {header}
      {nothing ? (
        data.libraryCount ? (
          <Empty
            title="Nothing to look back on yet"
            action={<Button onClick={() => go({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: 'All Photos' })}>Browse all photos</Button>}
          >
            Memories appear once photos have capture dates from earlier years, events, named people or ratings.
          </Empty>
        ) : (
          <Empty title="No photos yet">Add a folder to the library to see On this day, trips and highlights here.</Empty>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
          {data.onThisDay.length > 0 && (
            <Shelf
              title="On this day"
              icon={<CalendarHeart size={15} />}
              right={
                otdAll &&
                data.onThisDay.length > 1 && (
                  <Button size="sm" variant="ghost" onClick={() => openCard(otdAll)}>
                    Show all {fmtCount(otdAll.count)}
                  </Button>
                )
              }
            >
              <div className={GRID}>
                {data.onThisDay.map((c, i) => (
                  <Card key={c.key} c={c} big={i === 0 && data.onThisDay.length === 1} />
                ))}
              </div>
            </Shelf>
          )}
          {data.trips.length > 0 && (
            <Shelf
              title="Recent trips & events"
              icon={<Plane size={15} />}
              right={
                <Button size="sm" variant="ghost" onClick={() => go({ view: 'events', label: 'Events & Trips' })}>
                  All events
                </Button>
              }
            >
              <div className={GRID}>
                {data.trips.map((c) => (
                  <Card
                    key={c.key}
                    c={c}
                    badge={
                      c.event?.kind === 'trip' ? (
                        <>
                          <Plane size={11} /> Trip · {c.event.dayCount} {c.event.dayCount === 1 ? 'day' : 'days'}
                        </>
                      ) : undefined
                    }
                  />
                ))}
              </div>
            </Shelf>
          )}
          {data.months.length > 0 && (
            <Shelf title={`${MONTH_ONLY.format(new Date(data.months[0].start))} in past years`} icon={<Images size={15} />}>
              <div className={GRID}>
                {data.months.map((c) => (
                  <Card key={c.key} c={c} />
                ))}
              </div>
            </Shelf>
          )}
          {data.people.length > 0 && (
            <Shelf title="People" icon={<User size={15} />}>
              <div className={GRID}>
                {data.people.map((c) => (
                  <Card key={c.key} c={c} />
                ))}
              </div>
            </Shelf>
          )}
          {data.bestOf && (
            <Shelf title={data.bestOf.title} icon={<Trophy size={15} />}>
              <Card c={data.bestOf} big badge={<>★ 4+ and picks</>} />
            </Shelf>
          )}
        </div>
      )}
    </div>
  )
}

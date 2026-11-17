import { useState, type ReactNode } from 'react'
import { CalendarHeart, Images, Plane, RotateCw, Trophy, User } from 'lucide-react'
import type { MemoryCardDTO } from '@shared/contract/memories'
import { getLocale, t } from '@shared/i18n'
import { faceUrl, thumbUrl } from '../../lib/thumb'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, IconButton, cx } from '../../components/ui'
import { eventDates } from '../events/format'
import { openCard, useMemories } from './data'
import { dayDate, localToday } from './day'

/** "For You" start screen: On this day, recent trips & events, this month in past years, people, best of. */

const DAY = 86_400_000

interface Formats {
  locale: string
  day: Intl.DateTimeFormat
  today: Intl.DateTimeFormat
  month: Intl.DateTimeFormat
  range: Intl.DateTimeFormat
}
let formats: Formats | null = null
/** Date formats of the active locale (built on first use: the locale is set at startup). */
function fmt(): Formats {
  const locale = getLocale()
  if (formats?.locale !== locale)
    formats = {
      locale,
      day: new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      today: new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      month: new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }),
      range: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    }
  return formats
}

const photos = (n: number) => t('memories.items', { count: fmtCount(n), n })

function subtitle(c: MemoryCardDTO): string {
  switch (c.kind) {
    case 'on_this_day':
      // Window is the anniversary ± 1 day; the middle day is the anniversary.
      return c.key === 'otd:all' ? t('memories.acrossYears', { items: photos(c.count) }) : fmt().day.format(new Date(c.start + DAY))
    case 'month':
      return t('memories.yearsAgo', { years: c.yearsAgo ?? 0 })
    case 'event':
      return c.event ? eventDates(c.event) : fmt().range.formatRange(new Date(c.start), new Date(c.end - 1))
    case 'person':
    case 'best':
      return fmt().range.formatRange(new Date(c.start), new Date(c.end - 1))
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
      aria-label={t('memories.cardLabel', { title: c.title, subtitle: subtitle(c), items: photos(c.count) })}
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
      <h1 className="text-[13px] font-semibold">{t('memories.forYou')}</h1>
      <span className="text-[12px] text-faint">{fmt().today.format(dayDate(data?.today ?? mountDay))}</span>
      <div className="flex-1" />
      <IconButton label={t('memories.refresh')} onClick={reload}>
        <RotateCw size={13} />
      </IconButton>
    </div>
  )
  if (error && !data)
    return (
      <div className="flex h-full flex-col">
        {header}
        <Empty title={t('memories.unavailable')} action={<Button onClick={reload}>{t('memories.tryAgain')}</Button>}>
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
            title={t('memories.nothingTitle')}
            action={
              <Button onClick={() => go({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: t('memories.allPhotos') })}>
                {t('memories.browseAll')}
              </Button>
            }
          >
            {t('memories.nothingBody')}
          </Empty>
        ) : (
          <Empty title={t('memories.noPhotosTitle')}>{t('memories.noPhotosBody')}</Empty>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
          {data.onThisDay.length > 0 && (
            <Shelf
              title={t('memories.onThisDay')}
              icon={<CalendarHeart size={15} />}
              right={
                otdAll &&
                data.onThisDay.length > 1 && (
                  <Button size="sm" variant="ghost" onClick={() => openCard(otdAll)}>
                    {t('memories.showAll', { count: fmtCount(otdAll.count) })}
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
              title={t('memories.trips')}
              icon={<Plane size={15} />}
              right={
                <Button size="sm" variant="ghost" onClick={() => go({ view: 'events', label: t('memories.eventsTrips') })}>
                  {t('memories.allEvents')}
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
                          <Plane size={11} /> {t('memories.tripBadge', { days: c.event.dayCount })}
                        </>
                      ) : undefined
                    }
                  />
                ))}
              </div>
            </Shelf>
          )}
          {data.months.length > 0 && (
            <Shelf title={t('memories.monthPastYears', { month: fmt().month.format(new Date(data.months[0].start)) })} icon={<Images size={15} />}>
              <div className={GRID}>
                {data.months.map((c) => (
                  <Card key={c.key} c={c} />
                ))}
              </div>
            </Shelf>
          )}
          {data.people.length > 0 && (
            <Shelf title={t('memories.people')} icon={<User size={15} />}>
              <div className={GRID}>
                {data.people.map((c) => (
                  <Card key={c.key} c={c} />
                ))}
              </div>
            </Shelf>
          )}
          {data.bestOf && (
            <Shelf title={data.bestOf.title} icon={<Trophy size={15} />}>
              <Card c={data.bestOf} big badge={<>{t('memories.bestBadge')}</>} />
            </Shelf>
          )}
        </div>
      )}
    </div>
  )
}

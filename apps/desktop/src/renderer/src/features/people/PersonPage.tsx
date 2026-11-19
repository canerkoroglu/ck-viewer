import { useState } from 'react'
import { Images, UserRoundSearch } from 'lucide-react'
import type { FaceItemDTO, PersonDTO } from '@shared/contract/people'
import { rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Input, Tabs } from '../../components/ui'
import { act, personPhotos, useLive, useMergeSuggestions, useSummary } from './data'
import { FaceThumb, MergeSuggestions } from './parts'
import { FaceGrid } from './FaceGrid'
import { personMenu } from './PeopleHome'
import { ageText, localNow, pct } from './logic'
import { t } from '@shared/i18n'

/** Person page (UI_UX §4.6): header (key face, name, birthday + age) + merge suggestions + Photos | Faces | Suggestions. */

const PAGE = 400

export function PersonPage() {
  const id = useApp((s) => (typeof s.nav.params?.id === 'number' ? s.nav.params.id : null))
  const go = useApp((s) => s.go)
  const [tab, setTab] = useState<'photos' | 'faces' | 'suggestions'>('faces')
  // "Show more" pages per person: another person starts at one page again.
  const [more, setMore] = useState({ id, limit: PAGE })
  const limit = more.id === id ? more.limit : PAGE
  const { data: p } = useLive<PersonDTO | null>(() => (id ? rpc('people.get', { id }) : Promise.resolve(null)), ['people.changed'], null, [id])
  const { data: faces } = useLive<{ total: number; items: FaceItemDTO[] }>(
    () => (id ? rpc('people.faces', { personId: id, limit }) : Promise.resolve({ total: 0, items: [] })),
    ['people.changed'],
    { total: 0, items: [] },
    [id, limit]
  )
  const { data: sugg } = useLive<{ total: number; items: FaceItemDTO[] }>(
    () => (id ? rpc('people.suggestions', { personId: id, limit: 500 }) : Promise.resolve({ total: 0, items: [] })),
    ['people.changed'],
    { total: 0, items: [] },
    [id]
  )
  const { data: summary } = useSummary()
  const { data: mergeHints } = useMergeSuggestions(!!summary?.enabled && id !== null, id ?? undefined)
  const [name, setName] = useState('')
  const [birth, setBirth] = useState('')
  // The edit fields follow the stored values when those change (state adjusted during render instead of an effect).
  const [stored, setStored] = useState<{ name?: string; birth?: string | null }>({})
  if (stored.name !== p?.name || stored.birth !== p?.birthDate) {
    setStored({ name: p?.name, birth: p?.birthDate })
    setName(p?.name ?? '')
    setBirth(p?.birthDate ?? '')
  }
  if (!id) return <Empty title={t('people.person.noneSelected')} />
  if (!p) return null
  const age = ageText(p.birthDate, localNow())
  const saveName = () => {
    const n = name.trim()
    if (n && n !== p.name) void act(() => rpc('people.update', { id: p.id, name: n }), t('people.toast.renamed', { name: n }))
    else setName(p.name)
  }
  const saveBirth = () => {
    const v = birth.trim()
    if (v === (p.birthDate ?? '')) return
    if (v && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(v)) return setBirth(p.birthDate ?? '')
    void act(() => rpc('people.update', { id: p.id, birthDate: v || null }), t('people.toast.birthdaySaved'))
  }
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-4 border-b border-line px-5 py-4">
        <FaceThumb faceId={p.coverFaceId} size={72} title={t('people.person.keyFaceTitle')} />
        <div className="min-w-0 flex-1">
          <input
            value={name}
            id="person-name"
            aria-label={t('people.person.name')}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') setName(p.name)
            }}
            className="w-full bg-transparent text-[18px] font-semibold outline-none focus:underline"
          />
          <div className="mt-1 flex items-center gap-3 text-[12px] text-muted">
            <span className="tabular">{t('people.person.counts', { photos: fmtCount(p.photoCount), faces: fmtCount(p.faceCount) })}</span>
            <label className="flex items-center gap-1.5">
              {t('people.person.born')}
              <Input
                value={birth}
                placeholder={t('people.person.birthPlaceholder')}
                onChange={(e) => setBirth(e.target.value)}
                onBlur={saveBirth}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="h-6 w-28 text-[12px]"
              />
            </label>
            {age && <span className="tabular">{t('people.person.age', { age })}</span>}
            {p.hidden && <span className="text-warn">{t('people.person.hidden')}</span>}
          </div>
        </div>
        <Button onClick={() => personPhotos(p)}>
          <Images size={13} /> {t('people.person.photos')}
        </Button>
        {p.suggestions > 0 && (
          <Button variant="primary" onClick={() => go({ view: 'review', label: t('people.nav.reviewSuggestions'), params: { personId: p.id } })}>
            <UserRoundSearch size={13} /> {t('people.person.review', { count: p.suggestions })}
          </Button>
        )}
        <Button variant="ghost" onClick={() => void personMenu(p, () => document.querySelector<HTMLInputElement>('#person-name')?.focus())}>
          •••
        </Button>
      </header>
      {mergeHints.length > 0 && <MergeSuggestions items={mergeHints} className="border-b border-line px-5 py-3" />}
      <div className="flex items-center gap-3 px-5 py-2">
        <Tabs
          value={tab}
          onChange={(next) => (next === 'photos' ? personPhotos(p) : setTab(next))}
          tabs={[
            { id: 'photos', label: t('people.person.tabPhotos', { count: fmtCount(p.photoCount) }) },
            { id: 'faces', label: t('people.person.tabFaces', { count: fmtCount(faces.total) }) },
            { id: 'suggestions', label: t('people.person.tabSuggestions', { count: fmtCount(sugg.total) }) }
          ]}
        />
        <div className="flex-1" />
        {tab === 'suggestions' && sugg.total > 0 && summary && (
          <Button
            size="sm"
            onClick={() =>
              void act(
                () => rpc('people.acceptAbove', { personId: p.id, minConfidence: summary.acceptThreshold }),
                (n) => t('people.toast.acceptedSuggestions', { count: n }),
                // Nothing above the threshold: core pushed no undo entry.
                (n) => n > 0
              )
            }
          >
            {t('people.person.acceptAll', { pct: pct(summary.acceptThreshold) })}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {tab === 'faces' ? (
          <>
            <FaceGrid
              faces={faces.items}
              personId={p.id}
              renderExtra={(selected, clear) =>
                selected.length === 1 &&
                selected[0] !== p.coverFaceId && (
                  <Button
                    size="sm"
                    onClick={() => {
                      clear()
                      void act(() => rpc('people.update', { id: p.id, coverFaceId: selected[0] }), t('people.toast.keyFaceChanged'))
                    }}
                  >
                    {t('people.person.useAsKeyFace')}
                  </Button>
                )
              }
            />
            {faces.total > faces.items.length && (
              <div className="mt-4 flex justify-center">
                <Button onClick={() => setMore({ id, limit: limit + PAGE })}>
                  {t('people.person.showMore', { count: fmtCount(faces.total - faces.items.length) })}
                </Button>
              </div>
            )}
          </>
        ) : sugg.items.length ? (
          <FaceGrid faces={sugg.items} personId={p.id} actions={['confirm', 'reject', 'move', 'ignore']} />
        ) : (
          <Empty title={t('people.person.noSuggestions')}>{t('people.person.noSuggestionsBody', { name: p.name })}</Empty>
        )}
      </div>
    </div>
  )
}

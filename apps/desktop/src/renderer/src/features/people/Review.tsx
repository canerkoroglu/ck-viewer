import { useCallback, useEffect, useState } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { Check, SkipForward, X } from 'lucide-react'
import type { FaceItemDTO, ReviewItemDTO } from '@shared/contract/people'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Kbd, cx } from '../../components/ui'
import { act, useSummary } from './data'
import { pct, pickPerson, reviewKey, reviewStep } from './logic'
import { AiChip, FaceThumb } from './parts'
import { openFacePhoto } from './FaceGrid'
import { t } from '@shared/i18n'

const NO_FACES: readonly FaceItemDTO[] = []

/**
 * Review suggestions (UI_UX §4.6), one person at a time: Y accept, N reject (not this person), S skip,
 * Shift+Y accept all ≥ threshold. The queue is loaded per person and not reshuffled while reviewing.
 */
export function ReviewView() {
  const wanted = useApp((s) => (typeof s.nav.params?.personId === 'number' ? s.nav.params.personId : null))
  const { data: summary } = useSummary()
  const [queue, setQueue] = useState<ReviewItemDTO[] | null>(null)
  const [personId, setPersonId] = useState<number | null>(wanted)
  // Suggestions tagged with the person they were loaded for: never shown (or acted on) under another person.
  const [loaded, setLoaded] = useState<{ personId: number; faces: readonly FaceItemDTO[] } | null>(null)
  const [idx, setIdx] = useState(0)
  const [busy, setBusy] = useState(false)
  const ready = personId !== null && loaded?.personId === personId
  const faces = ready ? loaded.faces : NO_FACES

  useEffect(() => {
    let alive = true
    void rpc('people.reviewQueue', {}).then(
      (q) => {
        if (!alive) return
        setQueue(q)
        setPersonId(pickPerson(q, wanted))
      },
      (e) => {
        toastError(e, 'people.reviewQueue')
        if (alive) setQueue([])
      }
    )
    return () => {
      alive = false
    }
  }, [wanted])
  useEffect(() => {
    if (personId === null) return
    let alive = true
    void rpc('people.suggestions', { personId, limit: 300 }).then(
      (r) => {
        if (!alive) return
        setLoaded({ personId, faces: r.items })
        setIdx(0)
      },
      (e) => toastError(e, 'people.suggestions')
    )
    return () => {
      alive = false
    }
  }, [personId])

  const current = faces[idx]
  const person = queue?.find((q) => q.personId === personId)
  const nextPerson = useCallback(() => {
    if (!queue) return
    const rest = queue.filter((q) => q.personId !== personId)
    setQueue(rest)
    void rpc('people.reviewQueue', {}).then(
      (q) => {
        setQueue(q)
        setPersonId(pickPerson(q, rest[0]?.personId ?? null))
      },
      (e) => toastError(e, 'people.reviewQueue')
    )
  }, [queue, personId])

  const advance = useCallback(
    (removed: boolean) => {
      if (personId === null) return
      const step = reviewStep(faces, idx, removed)
      if (step.faces !== faces) setLoaded({ personId, faces: step.faces })
      if (step.done) nextPerson()
      else setIdx(step.idx)
    },
    [faces, idx, personId, nextPerson]
  )

  const decide = useCallback(
    async (kind: 'accept' | 'reject' | 'skip') => {
      if (!current || busy || personId === null) return
      if (kind === 'skip') return advance(false)
      setBusy(true)
      try {
        if (kind === 'accept') await rpc('people.confirmFaces', { faceIds: [current.id] })
        else await rpc('people.rejectFaces', { faceIds: [current.id], personId })
        advance(true)
      } catch (e) {
        toastError(e, 'people.review')
      } finally {
        setBusy(false)
      }
    },
    [current, busy, personId, advance]
  )

  const acceptAll = useCallback(async () => {
    if (personId === null || !summary) return
    const n = await act(
      () => rpc('people.acceptAbove', { personId, minConfidence: summary.acceptThreshold }),
      (k) => t('people.toast.acceptedSuggestions', { count: k }),
      // Nothing above the threshold: core pushed no undo entry.
      (k) => k > 0
    )
    if (n === null) return
    const left = faces.filter((f) => (f.confidence ?? 0) < summary.acceptThreshold)
    setLoaded({ personId, faces: left })
    setIdx(0)
    if (!left.length) nextPerson()
  }, [personId, summary, faces, nextPerson])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      const k = reviewKey(e)
      if (!k) return
      e.preventDefault()
      if (k === 'acceptAll') void acceptAll()
      else if (k === 'next') setIdx((i) => Math.min(faces.length - 1, i + 1))
      else if (k === 'prev') setIdx((i) => Math.max(0, i - 1))
      else void decide(k)
    }
    // Capture phase: these keys mean review actions here, not the global rating/flag shortcuts.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [decide, acceptAll, faces.length])

  if (queue === null) return null
  if (!queue.length || personId === null) return <Empty title={t('people.review.emptyTitle')}>{t('people.review.emptyBody')}</Empty>
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-3">
        <FaceThumb faceId={person?.coverFaceId ?? null} size={44} />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">{t('people.review.isThis', { name: person?.name })}</div>
          <div className="text-[12px] text-muted tabular">
            {t('people.review.queue', {
              position: faces.length ? t('people.review.position', { index: idx + 1, total: faces.length }) : t('people.review.done'),
              count: queue.length
            })}
          </div>
        </div>
        {summary && (
          <Button size="sm" onClick={() => void acceptAll()}>
            {t('people.review.acceptAll', { pct: pct(summary.acceptThreshold) })} <Kbd>⇧Y</Kbd>
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={nextPerson}>
          {t('people.review.nextPerson')}
        </Button>
      </header>
      {current ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-1 items-center justify-center gap-8 p-6">
            <div className="flex flex-col items-center gap-3">
              <FaceThumb faceId={current.id} size={240} round={false} className="outline-dashed outline-2 outline-accent/50" />
              <AiChip confidence={current.confidence}>{person?.name}</AiChip>
            </div>
            <button
              onClick={() => openFacePhoto(current)}
              className="overflow-hidden rounded-lg ring-1 ring-line hover:ring-accent"
              title={t('people.review.openPhoto')}
            >
              <img src={thumbUrl(current.photoId, 320, 0)} alt="" className="max-h-[240px] max-w-[320px] object-contain" />
              <div className="bg-panel px-2 py-1 text-left text-[11px] text-muted">{fmtTaken(current.taken)}</div>
            </button>
          </div>
          <div className="flex justify-center gap-2 pb-4">
            <Button variant="primary" disabled={busy} onClick={() => void decide('accept')}>
              <Check size={14} /> {t('people.review.yes')} <Kbd>Y</Kbd>
            </Button>
            <Button disabled={busy} onClick={() => void decide('reject')}>
              <X size={14} /> {t('people.review.no')} <Kbd>N</Kbd>
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void decide('skip')}>
              <SkipForward size={14} /> {t('people.review.skip')} <Kbd>S</Kbd>
            </Button>
          </div>
          <div className="flex gap-1.5 overflow-x-auto border-t border-line px-4 py-2">
            {faces.map((f, i) => (
              <button
                key={f.id}
                onClick={() => setIdx(i)}
                className={cx('shrink-0 rounded-md p-0.5', i === idx ? 'ring-2 ring-accent' : 'opacity-70 hover:opacity-100')}
              >
                <FaceThumb faceId={f.id} size={56} round={false} />
                <div className="text-center text-[10px] text-muted tabular">{pct(f.confidence)}</div>
              </button>
            ))}
          </div>
        </div>
      ) : ready ? (
        <Empty
          title={t('people.review.allReviewed', { name: person?.name ?? t('people.review.thisPerson') })}
          action={<Button onClick={nextPerson}>{t('people.review.nextPerson')}</Button>}
        />
      ) : null}
    </div>
  )
}

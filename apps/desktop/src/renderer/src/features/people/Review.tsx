import { useCallback, useEffect, useState } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { Check, SkipForward, X } from 'lucide-react'
import type { FaceItemDTO, ReviewItemDTO } from '@shared/contract/people'
import { errMessage, rpc } from '../../lib/rpc'
import { thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Kbd, cx } from '../../components/ui'
import { act, pct, useSummary } from './data'
import { AiChip, FaceThumb } from './parts'
import { openFacePhoto } from './FaceGrid'

/**
 * Review suggestions (UI_UX §4.6), one person at a time: Y accept, N reject (not this person), S skip,
 * Shift+Y accept all ≥ threshold. The queue is loaded per person and not reshuffled while reviewing.
 */
export function ReviewView() {
  const wanted = useApp((s) => (typeof s.nav.params?.personId === 'number' ? s.nav.params.personId : null))
  const { data: summary } = useSummary()
  const [queue, setQueue] = useState<ReviewItemDTO[] | null>(null)
  const [personId, setPersonId] = useState<number | null>(wanted)
  const [faces, setFaces] = useState<FaceItemDTO[]>([])
  const [idx, setIdx] = useState(0)
  const [busy, setBusy] = useState(false)

  const loadQueue = useCallback(async (prefer: number | null) => {
    const q = await rpc('people.reviewQueue', {})
    setQueue(q)
    const next = q.find((x) => x.personId === prefer) ?? q[0] ?? null
    setPersonId(next?.personId ?? null)
  }, [])
  useEffect(() => void loadQueue(wanted).catch(() => setQueue([])), [loadQueue, wanted])
  useEffect(() => {
    if (personId === null) return setFaces([])
    let alive = true
    void rpc('people.suggestions', { personId, limit: 300 }).then((r) => {
      if (!alive) return
      setFaces(r.items)
      setIdx(0)
    })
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
    void loadQueue(rest[0]?.personId ?? null)
  }, [queue, personId, loadQueue])

  const advance = useCallback(
    (removed: boolean) => {
      if (removed) {
        const rest = faces.filter((_, i) => i !== idx)
        setFaces(rest)
        if (!rest.length) return nextPerson()
        setIdx(Math.min(idx, rest.length - 1))
      } else if (idx + 1 < faces.length) setIdx(idx + 1)
      else nextPerson()
    },
    [faces, idx, nextPerson]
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
        useApp.getState().toast(errMessage(e), 'error')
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
      (k) => `Accepted ${k} suggestions`
    )
    if (n === null) return
    const left = faces.filter((f) => (f.confidence ?? 0) < summary.acceptThreshold)
    setFaces(left)
    setIdx(0)
    if (!left.length) nextPerson()
  }, [personId, summary, faces, nextPerson])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'y' && e.shiftKey) (e.preventDefault(), void acceptAll())
      else if (k === 'y') (e.preventDefault(), void decide('accept'))
      else if (k === 'n') (e.preventDefault(), void decide('reject'))
      else if (k === 's') (e.preventDefault(), void decide('skip'))
      else if (e.key === 'ArrowRight') (e.preventDefault(), setIdx((i) => Math.min(faces.length - 1, i + 1)))
      else if (e.key === 'ArrowLeft') (e.preventDefault(), setIdx((i) => Math.max(0, i - 1)))
    }
    // Capture phase: these keys mean review actions here, not the global rating/flag shortcuts.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [decide, acceptAll, faces.length])

  if (queue === null) return null
  if (!queue.length || personId === null) return <Empty title="Nothing to review">Suggestions appear when faces look like someone you have named.</Empty>
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-3">
        <FaceThumb faceId={person?.coverFaceId ?? null} size={44} />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">Is this {person?.name}?</div>
          <div className="text-[12px] text-muted tabular">
            {faces.length ? `${idx + 1} of ${faces.length}` : 'Done'} · {queue.length} {queue.length === 1 ? 'person' : 'people'} with suggestions
          </div>
        </div>
        {summary && (
          <Button size="sm" onClick={() => void acceptAll()}>
            Accept all ≥ {pct(summary.acceptThreshold)} <Kbd>⇧Y</Kbd>
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={nextPerson}>
          Next person
        </Button>
      </header>
      {current ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-1 items-center justify-center gap-8 p-6">
            <div className="flex flex-col items-center gap-3">
              <FaceThumb faceId={current.id} size={240} round={false} className="outline-dashed outline-2 outline-accent/50" />
              <AiChip confidence={current.confidence}>{person?.name}</AiChip>
            </div>
            <button onClick={() => openFacePhoto(current)} className="overflow-hidden rounded-lg ring-1 ring-line hover:ring-accent" title="Open photo">
              <img src={thumbUrl(current.photoId, 320, 0)} alt="" className="max-h-[240px] max-w-[320px] object-contain" />
              <div className="bg-panel px-2 py-1 text-left text-[11px] text-muted">{fmtTaken(current.taken)}</div>
            </button>
          </div>
          <div className="flex justify-center gap-2 pb-4">
            <Button variant="primary" disabled={busy} onClick={() => void decide('accept')}>
              <Check size={14} /> Yes <Kbd>Y</Kbd>
            </Button>
            <Button disabled={busy} onClick={() => void decide('reject')}>
              <X size={14} /> No <Kbd>N</Kbd>
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void decide('skip')}>
              <SkipForward size={14} /> Skip <Kbd>S</Kbd>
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
      ) : (
        <Empty title={`All suggestions for ${person?.name ?? 'this person'} reviewed`} action={<Button onClick={nextPerson}>Next person</Button>} />
      )}
    </div>
  )
}

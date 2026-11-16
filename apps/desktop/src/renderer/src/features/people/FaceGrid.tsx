import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { Check, EyeOff, UserMinus, UserPlus, X } from 'lucide-react'
import type { FaceItemDTO } from '@shared/contract/people'
import { rpc } from '../../lib/rpc'
import { fmtTaken } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, cx } from '../../components/ui'
import { act } from './data'
import { AiChip, FaceThumb, NamePicker } from './parts'
import { clickSelect, pruneSelection } from './logic'

/** Face crop grid with multi-selection and the split / move / reject / ignore actions (UI_UX §4.6). */

export function openFacePhoto(f: Pick<FaceItemDTO, 'photoId'>): void {
  const st = useApp.getState()
  st.go({ view: 'browse', source: { kind: 'ids', ids: [f.photoId], label: 'Photo' }, label: 'Photo' })
  useApp.getState().set('viewerOpen', true)
}

export function FaceGrid({
  faces,
  personId,
  size = 104,
  actions = ['move', 'new', 'reject', 'ignore'],
  renderExtra,
  onSelection
}: {
  faces: FaceItemDTO[]
  /** Person whose faces these are ("Not this person" target). */
  personId?: number
  size?: number
  actions?: ('move' | 'new' | 'reject' | 'ignore' | 'confirm')[]
  /** Extra toolbar content for the current selection. */
  renderExtra?: (selected: number[], clear: () => void) => ReactNode
  onSelection?: (ids: number[]) => void
}) {
  const [sel, setSel] = useState<ReadonlySet<number>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  // Drop selections of faces that left the list (state adjusted during render when `faces` changes).
  const [listed, setListed] = useState(faces)
  if (listed !== faces) {
    setListed(faces)
    setSel(
      pruneSelection(
        sel,
        faces.map((f) => f.id)
      )
    )
  }
  const notify = useEffectEvent((ids: number[]) => onSelection?.(ids))
  useEffect(() => notify([...sel]), [sel])
  const ids = [...sel]
  const clear = () => setSel(new Set())
  const click = (i: number, e: { shiftKey: boolean }) => {
    const r = clickSelect(
      sel,
      anchor,
      faces.map((f) => f.id),
      i,
      e.shiftKey
    )
    setSel(r.sel)
    setAnchor(r.anchor)
  }
  return (
    <div>
      <div className="sticky top-0 z-10 mb-3 flex min-h-9 flex-wrap items-center gap-2 bg-bg/95 py-1 backdrop-blur">
        {ids.length ? (
          <>
            <span className="text-[12px] text-muted tabular">{ids.length} selected</span>
            {actions.includes('confirm') && (
              <Button
                size="sm"
                onClick={() =>
                  void act(
                    () => rpc('people.confirmFaces', { faceIds: ids }),
                    (n) => `Confirmed ${n} faces`
                  ).then(clear)
                }
              >
                <Check size={12} /> Confirm
              </Button>
            )}
            {actions.includes('move') && (
              <NamePicker
                className="w-48"
                placeholder="Move to…"
                exclude={personId ? [personId] : undefined}
                onPick={(r) =>
                  void act(
                    () => rpc('people.assignFaces', r.personId ? { faceIds: ids, personId: r.personId } : { faceIds: ids, name: r.name }),
                    `Moved ${ids.length} faces to “${r.name}”`
                  ).then(clear)
                }
              />
            )}
            {actions.includes('new') && <NewPersonButton ids={ids} done={clear} />}
            {actions.includes('reject') && (
              <Button
                size="sm"
                onClick={() =>
                  void act(
                    () => rpc('people.rejectFaces', { faceIds: ids, personId }),
                    (n) => `Removed ${n} faces`
                  ).then(clear)
                }
              >
                <UserMinus size={12} /> Not this person
              </Button>
            )}
            {actions.includes('ignore') && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void act(
                    () => rpc('people.ignoreFaces', { faceIds: ids, ignored: true }),
                    (n) => `Ignored ${n} faces`
                  ).then(clear)
                }
              >
                <EyeOff size={12} /> Ignore
              </Button>
            )}
            {renderExtra?.(ids, clear)}
            <Button size="sm" variant="ghost" onClick={clear}>
              <X size={12} /> Clear
            </Button>
          </>
        ) : (
          <span className="text-[12px] text-faint">Click faces to select (⇧ for a range). Double-click opens the photo.</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {faces.map((f, i) => (
          <button
            key={f.id}
            onClick={(e) => click(i, e)}
            onDoubleClick={() => openFacePhoto(f)}
            title={`${fmtTaken(f.taken, false)}${f.importedName ? ` · imported as “${f.importedName}”` : ''}`}
            className={cx('flex flex-col items-center gap-1 rounded-lg p-1', sel.has(f.id) ? 'bg-accent/25 ring-2 ring-accent' : 'hover:bg-elev/60')}
            style={{ width: size + 8 }}
          >
            <FaceThumb
              faceId={f.id}
              size={size}
              round={false}
              className={cx(f.assignment !== 'confirmed' && f.assignment !== 'none' && 'outline-dashed outline-1 outline-accent/60')}
            />
            {f.assignment === 'auto' || f.assignment === 'suggested' ? (
              <AiChip confidence={f.confidence}>{f.assignment === 'auto' ? f.personName : f.suggestedPersonName}</AiChip>
            ) : (
              <span className="h-[18px] text-[11px] text-faint">{f.source === 'xmp_mwg' ? 'imported' : f.source === 'manual' ? 'manual' : ''}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

function NewPersonButton({ ids, done }: { ids: number[]; done: () => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        <UserPlus size={12} /> New person
      </Button>
    )
  return (
    <input
      autoFocus
      value={name}
      placeholder="Name"
      onChange={(e) => setName(e.target.value)}
      onBlur={() => setOpen(false)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') setOpen(false)
        if (e.key === 'Enter' && name.trim()) {
          const n = name.trim()
          setOpen(false)
          setName('')
          void act(() => rpc('people.create', { name: n, faceIds: ids }), `Created “${n}”`).then(done)
        }
      }}
      className="h-6 w-40 rounded-md border border-accent bg-bg px-2 text-[12px] outline-none"
    />
  )
}

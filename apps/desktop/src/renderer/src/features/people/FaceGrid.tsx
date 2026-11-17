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
import { t } from '@shared/i18n'

/** Face crop grid with multi-selection and the split / move / reject / ignore actions (UI_UX §4.6). */

export function openFacePhoto(f: Pick<FaceItemDTO, 'photoId'>): void {
  const st = useApp.getState()
  const label = t('people.nav.photo')
  st.go({ view: 'browse', source: { kind: 'ids', ids: [f.photoId], label }, label })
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
            <span className="text-[12px] text-muted tabular">{t('people.grid.selected', { count: ids.length })}</span>
            {actions.includes('confirm') && (
              <Button
                size="sm"
                onClick={() =>
                  void act(
                    () => rpc('people.confirmFaces', { faceIds: ids }),
                    (n) => t('people.toast.confirmedFaces', { count: n })
                  ).then(clear)
                }
              >
                <Check size={12} /> {t('people.grid.confirm')}
              </Button>
            )}
            {actions.includes('move') && (
              <NamePicker
                className="w-48"
                placeholder={t('people.grid.moveTo')}
                exclude={personId ? [personId] : undefined}
                onPick={(r) =>
                  void act(
                    () => rpc('people.assignFaces', r.personId ? { faceIds: ids, personId: r.personId } : { faceIds: ids, name: r.name }),
                    t('people.toast.movedFaces', { count: ids.length, name: r.name })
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
                    (n) => t('people.toast.removedFaces', { count: n })
                  ).then(clear)
                }
              >
                <UserMinus size={12} /> {t('people.grid.notThisPerson')}
              </Button>
            )}
            {actions.includes('ignore') && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void act(
                    () => rpc('people.ignoreFaces', { faceIds: ids, ignored: true }),
                    (n) => t('people.toast.ignoredFaces', { count: n })
                  ).then(clear)
                }
              >
                <EyeOff size={12} /> {t('people.grid.ignore')}
              </Button>
            )}
            {renderExtra?.(ids, clear)}
            <Button size="sm" variant="ghost" onClick={clear}>
              <X size={12} /> {t('people.grid.clear')}
            </Button>
          </>
        ) : (
          <span className="text-[12px] text-faint">{t('people.grid.hint')}</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {faces.map((f, i) => (
          <button
            key={f.id}
            onClick={(e) => click(i, e)}
            onDoubleClick={() => openFacePhoto(f)}
            title={f.importedName ? t('people.grid.importedAs', { taken: fmtTaken(f.taken, false), name: f.importedName }) : fmtTaken(f.taken, false)}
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
              <span className="h-[18px] text-[11px] text-faint">
                {f.source === 'xmp_mwg' ? t('people.grid.imported') : f.source === 'manual' ? t('people.grid.manual') : ''}
              </span>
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
        <UserPlus size={12} /> {t('people.grid.newPerson')}
      </Button>
    )
  return (
    <input
      autoFocus
      value={name}
      placeholder={t('people.grid.name')}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => setOpen(false)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') setOpen(false)
        if (e.key === 'Enter' && name.trim()) {
          const n = name.trim()
          setOpen(false)
          setName('')
          void act(() => rpc('people.create', { name: n, faceIds: ids }), t('people.toast.created', { name: n })).then(done)
        }
      }}
      className="h-6 w-40 rounded-md border border-accent bg-bg px-2 text-[12px] outline-none"
    />
  )
}

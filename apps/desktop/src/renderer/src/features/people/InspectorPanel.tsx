import { useState } from 'react'
import { Check, EyeOff, ScanFace, X } from 'lucide-react'
import type { FaceItemDTO } from '@shared/contract/people'
import type { InspectorProps } from '../types'
import { rpc } from '../../lib/rpc'
import { Section, cx } from '../../components/ui'
import { useApp } from '../../stores/app'
import { act, openPerson, useLive } from './data'
import { AiChip, FaceThumb, NamePicker } from './parts'
import { useFaceUi } from './store'
import { ageText } from './logic'

/** Inspector "People" panel (order 40): faces in the photo with name / suggestion + confidence and actions. */

function FaceRow({ f }: { f: FaceItemDTO }) {
  const [naming, setNaming] = useState(false)
  const setUi = useFaceUi((s) => s.set)
  const name = f.personName ?? (f.assignment === 'suggested' ? f.suggestedPersonName : null)
  const open = f.assignment === 'auto' || f.assignment === 'suggested'
  const age = ageText(f.personBirthDate, f.taken)
  return (
    <div
      className="group flex items-center gap-2 py-1"
      onMouseEnter={() => setUi({ hover: f.id })}
      onMouseLeave={() => !useApp.getState().viewerOpen && setUi({ hover: null })}
    >
      <button
        title="Show in viewer"
        aria-label="Show face in viewer"
        onClick={() => {
          setUi({ hover: f.id })
          useApp.getState().set('viewerOpen', true)
        }}
      >
        <FaceThumb faceId={f.id} size={32} />
      </button>
      <div className="min-w-0 flex-1">
        {naming ? (
          <NamePicker
            autoFocus
            onPick={(r) => {
              setNaming(false)
              void act(
                () => rpc('people.assignFaces', r.personId ? { faceIds: [f.id], personId: r.personId } : { faceIds: [f.id], name: r.name }),
                `Named “${r.name}”`
              )
            }}
          />
        ) : open && name ? (
          <AiChip confidence={f.confidence}>{name}</AiChip>
        ) : f.personName && f.personId ? (
          <div className="flex min-w-0 items-baseline gap-1.5">
            <button className="truncate text-left text-[13px] hover:underline" onClick={() => openPerson({ id: f.personId!, name: f.personName! })}>
              {f.personName}
            </button>
            {age && <span className="shrink-0 text-[11px] text-faint">age {age} in this photo</span>}
          </div>
        ) : (
          <button className="text-[13px] text-muted hover:text-fg" onClick={() => setNaming(true)}>
            Unknown — name…
          </button>
        )}
      </div>
      {!naming && (
        <div className={cx('flex items-center gap-0.5', !open && 'opacity-0 group-hover:opacity-100')}>
          {open && (
            <button
              title="Confirm"
              aria-label="Confirm"
              className="rounded p-0.5 text-ok hover:bg-elev"
              onClick={() => void act(() => rpc('people.confirmFaces', { faceIds: [f.id] }), `Confirmed “${name}”`)}
            >
              <Check size={13} />
            </button>
          )}
          {(open || f.personId) && (
            <button
              title={`Not ${name ?? 'this person'}`}
              aria-label="Reject"
              className="rounded p-0.5 text-err hover:bg-elev"
              onClick={() => void act(() => rpc('people.rejectFaces', { faceIds: [f.id] }), `Not ${name}`)}
            >
              <X size={13} />
            </button>
          )}
          {f.personId && !open && (
            <button title="Rename / move" aria-label="Move" className="rounded p-0.5 text-muted hover:bg-elev" onClick={() => setNaming(true)}>
              <ScanFace size={13} />
            </button>
          )}
          <button
            title="Ignore face"
            aria-label="Ignore"
            className="rounded p-0.5 text-muted hover:bg-elev"
            onClick={() => void act(() => rpc('people.ignoreFaces', { faceIds: [f.id], ignored: true }), 'Face ignored')}
          >
            <EyeOff size={13} />
          </button>
        </div>
      )}
    </div>
  )
}

export function PeoplePanel({ detail, count }: InspectorProps) {
  const id = detail?.id ?? null
  const { data: faces } = useLive<FaceItemDTO[]>(() => (id ? rpc('people.photoFaces', { photoId: id }) : Promise.resolve([])), ['people.changed'], [], [id])
  const boxes = useFaceUi((s) => s.boxes)
  const setUi = useFaceUi((s) => s.set)
  if (!detail || count > 1) return null
  return (
    <Section
      title={`People${faces.length ? ` · ${faces.length}` : ''}`}
      right={
        <button
          className={cx('text-[11px]', boxes ? 'text-accent' : 'text-faint hover:text-fg')}
          title="Show face boxes in the viewer (⇧F)"
          onClick={() => setUi({ boxes: !boxes })}
        >
          Boxes
        </button>
      }
    >
      {faces.length ? (
        faces.map((f) => <FaceRow key={f.id} f={f} />)
      ) : (
        <div className="text-[12px] text-faint">
          {detail.faceCount === null ? 'Not indexed yet.' : 'No faces found.'} Draw one in the viewer (⇧F, then Add face).
        </div>
      )}
    </Section>
  )
}

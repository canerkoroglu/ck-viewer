import { useState } from 'react'
import { EyeOff, Merge, ScanFace, UserRoundSearch } from 'lucide-react'
import type { ClusterDTO, PersonDTO } from '@shared/contract/people'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, HEADING, cx } from '../../components/ui'
import { act, dropOnPerson, openCluster, openPerson, useLive, useMergeSuggestions, usePeople, useSummary } from './data'
import { FaceThumb, MergeSuggestions, NamePicker, PERSON_DRAG_TYPE, personDrop } from './parts'
import { HqProgress } from './Settings'

/**
 * People home (UI_UX §4.6): merge suggestions, named people (photo drop targets), unknown clusters (≥ 3 faces;
 * ⌘-click to select and merge), hidden people.
 */

export async function mergeDialog(ids: number[], people: PersonDTO[]): Promise<void> {
  const chosen = people.filter((p) => ids.includes(p.id))
  if (chosen.length < 2) return
  const r = await native('menu.popup', {
    items: [{ label: 'Merge into…', enabled: false }, ...chosen.map((p) => ({ id: String(p.id), label: `${p.name} (${p.photoCount})` }))]
  })
  if (!r) return
  const into = Number(r)
  const target = chosen.find((p) => p.id === into)!
  await act(() => rpc('people.merge', { ids: chosen.map((p) => p.id), into }), `Merged ${chosen.length} people into “${target.name}”`)
}

export async function personMenu(p: PersonDTO, rename: () => void): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'open', label: 'Open' },
      { id: 'rename', label: 'Rename…' },
      { id: 'hide', label: p.hidden ? 'Show in People' : 'Hide' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Person…' }
    ]
  })
  if (r === 'open') openPerson(p)
  if (r === 'rename') rename()
  if (r === 'hide') await act(() => rpc('people.update', { id: p.id, hidden: !p.hidden }), p.hidden ? `Showing “${p.name}”` : `Hid “${p.name}”`)
  if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: `Delete “${p.name}”?`,
      detail: `${fmtCount(p.faceCount)} faces in ${fmtCount(p.photoCount)} photos become unnamed. Photos are not deleted.`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await act(() => rpc('people.delete', { id: p.id }), `Deleted “${p.name}”`)
  }
}

function PersonTile({
  p,
  selected,
  onSelect,
  onMergeDrop
}: {
  p: PersonDTO
  selected: boolean
  onSelect: (additive: boolean) => void
  onMergeDrop: (fromId: number) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(p.name)
  const [over, setOver] = useState(false)
  const drop = personDrop(
    (from) => {
      setOver(false)
      if (from !== p.id) onMergeDrop(from)
    },
    (photoIds) => {
      setOver(false)
      void dropOnPerson(p, photoIds)
    }
  )
  return (
    <div
      draggable
      onDragStart={(e) => e.dataTransfer.setData(PERSON_DRAG_TYPE, String(p.id))}
      onDragOver={(e) => {
        drop.onDragOver(e)
        if (drop.accepts(e)) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop.onDrop}
      onClick={(e) => (e.metaKey || e.shiftKey ? onSelect(true) : openPerson(p))}
      onContextMenu={(e) => (e.preventDefault(), void personMenu(p, () => setRenaming(true)))}
      className={cx(
        'flex w-[120px] cursor-default flex-col items-center gap-1.5 rounded-lg p-2 hover:bg-elev/60',
        selected && 'bg-accent/20 ring-1 ring-accent',
        over && 'ring-2 ring-accent'
      )}
    >
      <FaceThumb faceId={p.coverFaceId} size={88} className={cx(p.hidden && 'opacity-50')} />
      {renaming ? (
        <input
          autoFocus
          value={name}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setRenaming(false)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') setRenaming(false)
            if (e.key === 'Enter' && name.trim()) {
              setRenaming(false)
              void act(() => rpc('people.update', { id: p.id, name: name.trim() }), `Renamed to “${name.trim()}”`)
            }
          }}
          className="h-6 w-full rounded border border-accent bg-bg px-1 text-center text-[12px] outline-none"
        />
      ) : (
        <div className="w-full truncate text-center text-[13px]" title={p.name}>
          {p.name}
        </div>
      )}
      <div className="text-[11px] text-faint tabular">
        {fmtCount(p.photoCount)} photos{p.suggestions ? ` · ${p.suggestions} to review` : ''}
      </div>
    </div>
  )
}

export function ClusterTile({ c, selected, onSelect }: { c: ClusterDTO; selected: boolean; onSelect: () => void }) {
  return (
    <div
      className={cx(
        'flex w-[150px] flex-col items-center gap-1.5 rounded-lg border border-dashed border-line p-2 hover:bg-elev/60',
        selected && 'border-solid border-accent bg-accent/20'
      )}
    >
      <button
        onClick={(e) => (e.metaKey || e.shiftKey ? onSelect() : openCluster(c.id))}
        className="relative"
        aria-label={`Unknown person, ${c.size} faces`}
        aria-pressed={selected}
      >
        <FaceThumb faceId={c.coverFaceId} size={88} />
        <span className="absolute -bottom-1 right-0 rounded-full bg-panel px-1.5 text-[10px] text-muted tabular ring-1 ring-line">{c.size}</span>
      </button>
      <NamePicker
        className="w-full"
        onPick={(r) =>
          void act(
            () => rpc('people.nameCluster', r.personId ? { clusterId: c.id, personId: r.personId } : { clusterId: c.id, name: r.name }),
            `Named ${c.size} faces “${r.name}”`
          )
        }
      />
    </div>
  )
}

export function PeopleHome() {
  const label = useApp((s) => s.nav.label)
  const go = useApp((s) => s.go)
  const { data: summary } = useSummary()
  const [showHidden, setShowHidden] = useState(false)
  const { data: people } = usePeople(true)
  const { data: clusters } = useLive<ClusterDTO[]>(() => rpc('people.clusters', { minSize: 3, limit: 300 }), ['people.changed'], [])
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [csel, setCsel] = useState<ReadonlySet<number>>(new Set())
  const { data: mergeHints } = useMergeSuggestions(!!summary?.enabled)
  const onlyUnknown = label === 'Unknown People'
  if (summary && !summary.enabled && !people.length)
    return (
      <Empty
        title="Face recognition is off"
        action={
          <Button variant="primary" onClick={() => go({ view: 'settings', label: 'Settings', params: { section: 'Faces' } })}>
            Enable face recognition…
          </Button>
        }
      >
        Faces are detected and recognised entirely on this Mac. Named faces in XMP (Lightroom, digiKam, Windows Photo Gallery, ACDSee) are imported
        automatically.
      </Empty>
    )
  const named = people.filter((p) => !p.hidden)
  const hidden = people.filter((p) => p.hidden)
  const merge = async (from: number, into: number) => {
    const a = people.find((p) => p.id === from)
    const b = people.find((p) => p.id === into)
    if (!a || !b) return
    const ok = await native('dialog.confirm', {
      message: `Merge “${a.name}” into “${b.name}”?`,
      detail: `${fmtCount(a.faceCount)} faces move to “${b.name}”. You can undo this.`,
      buttons: ['Merge', 'Cancel']
    })
    if (ok === 0) await act(() => rpc('people.merge', { ids: [from], into }), `Merged into “${b.name}”`)
  }
  const toggle = (id: number) => {
    const n = new Set(sel)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setSel(n)
  }
  const toggleCluster = (id: number) => {
    const n = new Set(csel)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setCsel(n)
  }
  // Listed groups only (a selected one may have been named meanwhile); the largest keeps its id.
  const chosenClusters = clusters.filter((c) => csel.has(c.id))
  const mergeClusters = (list: ClusterDTO[]) =>
    act(
      () => rpc('people.mergeClusters', { ids: list.map((c) => c.id), into: list[0].id }),
      (c) => `Merged ${list.length} groups (${fmtCount(c.size)} faces)`
    )
  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mb-4 flex items-center gap-2">
        <h1 className="flex-1 text-[17px] font-semibold">{onlyUnknown ? 'Unknown People' : 'People'}</h1>
        {sel.size >= 2 && (
          <Button onClick={() => void mergeDialog([...sel], people).then(() => setSel(new Set()))}>
            <Merge size={13} /> Merge {sel.size}
          </Button>
        )}
        {chosenClusters.length >= 2 && (
          <Button onClick={() => void mergeClusters(chosenClusters).then(() => setCsel(new Set()))}>
            <Merge size={13} /> Merge {chosenClusters.length} groups
          </Button>
        )}
        {summary && summary.suggestions > 0 && (
          <Button variant="primary" onClick={() => go({ view: 'review', label: 'Review Suggestions' })}>
            <UserRoundSearch size={13} /> Review {fmtCount(summary.suggestions)} suggestions
          </Button>
        )}
      </div>
      {summary && <HqProgress summary={summary} compact />}
      {!onlyUnknown && <MergeSuggestions items={mergeHints} className="mb-8" />}
      {!onlyUnknown && (
        <section className="mb-8">
          <h2 className={cx('mb-2', HEADING)}>Named · {named.length}</h2>
          {named.length ? (
            <div className="flex flex-wrap gap-1">
              {named.map((p) => (
                <PersonTile key={p.id} p={p} selected={sel.has(p.id)} onSelect={() => toggle(p.id)} onMergeDrop={(from) => void merge(from, p.id)} />
              ))}
            </div>
          ) : (
            <div className="text-muted">Name an unknown person below, or select faces in a photo’s inspector to start.</div>
          )}
          {named.length > 1 && (
            <div className="mt-2 text-[11px] text-faint">
              ⌘-click to select people to merge, or drag one person onto another. Drop photos on a person to name their face.
            </div>
          )}
        </section>
      )}
      <section className="mb-8">
        <h2 className={cx('mb-2 flex items-center gap-1.5', HEADING)}>
          <ScanFace size={12} /> Unknown · {clusters.length}
        </h2>
        {clusters.length ? (
          <div className="flex flex-wrap gap-2">
            {clusters.map((c) => (
              <ClusterTile key={c.id} c={c} selected={csel.has(c.id)} onSelect={() => toggleCluster(c.id)} />
            ))}
          </div>
        ) : (
          <div className="text-muted">
            {summary?.enabled ? 'Groups of similar unnamed faces appear here as indexing progresses.' : 'Turn on face recognition to group unnamed faces.'}
          </div>
        )}
        {clusters.length > 1 && <div className="mt-2 text-[11px] text-faint">⌘-click groups that show the same person to merge them.</div>}
      </section>
      {!onlyUnknown && hidden.length > 0 && (
        <section>
          <button onClick={() => setShowHidden(!showHidden)} className={cx('mb-2 flex items-center gap-1.5 hover:text-fg', HEADING)}>
            <EyeOff size={12} /> Hidden · {hidden.length}
          </button>
          {showHidden && (
            <div className="flex flex-wrap gap-1">
              {hidden.map((p) => (
                <PersonTile key={p.id} p={p} selected={sel.has(p.id)} onSelect={() => toggle(p.id)} onMergeDrop={(from) => void merge(from, p.id)} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

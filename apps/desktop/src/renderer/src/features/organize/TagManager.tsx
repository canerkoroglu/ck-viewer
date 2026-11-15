import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Hash, Images, Merge, Plus, Trash2 } from 'lucide-react'
import type { TagDTO } from '@shared/contract/tags'
import { rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Input, Toggle, cx } from '../../components/ui'
import { attempt, childrenOf, prettyPath, toast, useQuickSlots, useTags } from './data'
import { TAG_DRAG_TYPE } from './sidebar'
import { applyTagToIds, deleteTags, tagMenu } from './tagActions'
import { PHOTO_DRAG_TYPE, readPhotoDrag } from '../../lib/photoDrag'

/** Tag manager (TAG-03, Mod+Shift+T): tree with counts, rename / move / merge / delete, colour, synonyms, export flag, quick slots. */

function TagEditor({ tag, tags, onMerged }: { tag: TagDTO; tags: TagDTO[]; onMerged: (id: number) => void }) {
  const [name, setName] = useState(tag.name)
  const [syn, setSyn] = useState(tag.synonyms.join(', '))
  const [mergeQ, setMergeQ] = useState('')
  const { data: slots } = useQuickSlots()
  // Server-side edits (rename, synonyms, another tag selected) replace the local drafts; adjusted during render.
  const [synced, setSynced] = useState(tag)
  if (synced.id !== tag.id || synced.name !== tag.name || synced.synonyms !== tag.synonyms) {
    setSynced(tag)
    setName(tag.name)
    setSyn(tag.synonyms.join(', '))
    setMergeQ('')
  }
  const update = (p: { name?: string; color?: string | null; synonyms?: string[]; exportable?: boolean }) =>
    void attempt(() => rpc('tags.update', { id: tag.id, ...p }))
  const slot = slots.indexOf(tag.id)
  const setSlot = (n: number) => {
    const next = Array.from({ length: 9 }, (_, i) => (slots[i] === tag.id ? null : (slots[i] ?? null)))
    if (n > 0) next[n - 1] = tag.id
    void attempt(() => rpc('settings.set', { key: 'tags.quickSlots', value: next }))
  }
  const parentChoices = tags.filter((t) => t.id !== tag.id && !t.path.startsWith(`${tag.path}|`))
  const mergeChoices = mergeQ.trim() ? tags.filter((t) => t.id !== tag.id && t.path.toLowerCase().includes(mergeQ.trim().toLowerCase())).slice(0, 8) : []
  const merge = async (target: TagDTO) => {
    const r = await attempt(() => rpc('tags.merge', { sourceIds: [tag.id], targetId: target.id }))
    if (r) {
      toast(`Merged “${tag.name}” into “${r.name}”`, 'success', true)
      onMerged(r.id)
    }
  }
  return (
    <div className="flex flex-col gap-3 p-4 text-[13px]">
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wide text-faint">
          {tag.kind === 'category' ? 'Category' : tag.kind === 'imported' ? 'Imported tag' : 'Tag'}
        </div>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== tag.name && update({ name })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          className="w-full text-[15px]"
          aria-label="Tag name"
        />
        <div className="mt-1 text-[12px] text-muted">
          {prettyPath(tag.path)} · {fmtCount(tag.count)} photos
        </div>
      </div>
      <label className="flex items-center gap-2">
        <span className="w-28 text-muted">Parent</span>
        <select
          value={tag.parentId ?? ''}
          onChange={(e) => void attempt(() => rpc('tags.move', { id: tag.id, parentId: e.target.value ? Number(e.target.value) : null }))}
          className="h-7 min-w-0 flex-1 rounded-md border border-line bg-bg px-1"
        >
          <option value="">(top level)</option>
          {parentChoices.map((t) => (
            <option key={t.id} value={t.id}>
              {prettyPath(t.path)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2">
        <span className="w-28 text-muted">Colour</span>
        <input
          type="color"
          value={tag.color ?? '#808080'}
          onChange={(e) => update({ color: e.target.value })}
          className="h-6 w-10 cursor-pointer rounded border border-line bg-bg"
          aria-label="Tag colour"
        />
        {tag.color && (
          <button className="text-[12px] text-muted hover:text-fg" onClick={() => update({ color: null })}>
            Clear
          </button>
        )}
      </div>
      <label className="flex items-center gap-2">
        <span className="w-28 text-muted">Synonyms</span>
        <Input
          value={syn}
          placeholder="comma separated"
          onChange={(e) => setSyn(e.target.value)}
          onBlur={() =>
            update({
              synonyms: syn
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            })
          }
          className="min-w-0 flex-1"
        />
      </label>
      <div className="flex items-center gap-2">
        <span className="w-28 text-muted">Export to XMP</span>
        <Toggle checked={tag.exportable} onChange={(v) => update({ exportable: v })} label="Export to XMP" />
        {!tag.exportable && <span className="text-[12px] text-faint">Not written to sidecars (incl. child tags)</span>}
      </div>
      <label className="flex items-center gap-2">
        <span className="w-28 text-muted">Quick slot</span>
        <select value={slot + 1} onChange={(e) => setSlot(Number(e.target.value))} className="h-7 rounded-md border border-line bg-bg px-1">
          <option value={0}>None</option>
          {Array.from({ length: 9 }, (_, i) => (
            <option key={i} value={i + 1}>
              ⌥{i + 1}
              {slots[i] && slots[i] !== tag.id ? ` (replaces ${tags.find((t) => t.id === slots[i])?.name ?? '—'})` : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="relative flex items-center gap-2">
        <span className="w-28 text-muted">Merge into</span>
        <Input value={mergeQ} placeholder="Find target tag…" onChange={(e) => setMergeQ(e.target.value)} className="min-w-0 flex-1" />
        {mergeChoices.length > 0 && (
          <div className="absolute left-[7.5rem] right-0 top-8 z-10 overflow-hidden rounded-md border border-line bg-panel shadow-xl">
            {mergeChoices.map((t) => (
              <button key={t.id} className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-elev" onClick={() => void merge(t)}>
                <Merge size={12} className="text-muted" />
                <span className="flex-1 truncate">{prettyPath(t.path)}</span>
                <span className="text-[11px] text-faint">{fmtCount(t.count)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => useApp.getState().go({ view: 'browse', source: { kind: 'tag', id: tag.id }, label: tag.name })}>
          <Images size={13} /> Show Photos
        </Button>
        <Button variant="danger" onClick={() => void deleteTags([tag])}>
          <Trash2 size={13} /> Delete
        </Button>
      </div>
    </div>
  )
}

function Row({
  t,
  depth,
  kids,
  selected,
  checked,
  onSelect,
  onCheck,
  filter
}: {
  t: TagDTO
  depth: number
  kids: Map<number | null, TagDTO[]>
  selected: number | null
  checked: Set<number>
  onSelect: (id: number) => void
  onCheck: (id: number) => void
  filter: Set<number> | null
}) {
  const [open, setOpen] = useState(false)
  const [over, setOver] = useState(false)
  const children = (kids.get(t.id) ?? []).filter((c) => !filter || filter.has(c.id))
  const expanded = open || !!filter
  return (
    <>
      <div
        draggable
        onDragStart={(e) => e.dataTransfer.setData(TAG_DRAG_TYPE, String(t.id))}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(TAG_DRAG_TYPE) || e.dataTransfer.types.includes(PHOTO_DRAG_TYPE)) {
            e.preventDefault()
            setOver(true)
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false)
          const tagId = e.dataTransfer.getData(TAG_DRAG_TYPE)
          const photos = readPhotoDrag(e.dataTransfer)
          e.preventDefault()
          e.stopPropagation()
          if (tagId && Number(tagId) !== t.id) void attempt(() => rpc('tags.move', { id: Number(tagId), parentId: t.id }))
          else if (photos.length) void applyTagToIds(t, photos)
        }}
        onClick={() => onSelect(t.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          void tagMenu(t)
        }}
        className={cx(
          'flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-[13px]',
          selected === t.id ? 'bg-accent/25' : 'hover:bg-elev/60',
          over && 'ring-2 ring-accent',
          !t.exportable && 'opacity-60'
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        <input
          type="checkbox"
          checked={checked.has(t.id)}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onCheck(t.id)}
          aria-label={`Select ${t.name}`}
        />
        <span className="flex w-3 justify-center text-faint">
          {children.length > 0 && (
            <button
              aria-label={expanded ? 'Collapse' : 'Expand'}
              onClick={(e) => {
                e.stopPropagation()
                setOpen(!open)
              }}
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
        </span>
        {t.color ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} /> : <Hash size={12} className="text-faint" />}
        <span className="min-w-0 flex-1 truncate">{t.name}</span>
        {t.synonyms.length > 0 && <span className="truncate text-[11px] text-faint">= {t.synonyms.join(', ')}</span>}
        {t.kind === 'category' && <span className="rounded bg-elev px-1 text-[10px] text-muted">category</span>}
        {t.kind === 'imported' && <span className="rounded bg-elev px-1 text-[10px] text-muted">imported</span>}
        <span className="w-14 text-right tabular text-[11px] text-faint">{fmtCount(t.count)}</span>
      </div>
      {expanded &&
        children.map((c) => (
          <Row key={c.id} t={c} depth={depth + 1} kids={kids} selected={selected} checked={checked} onSelect={onSelect} onCheck={onCheck} filter={filter} />
        ))}
    </>
  )
}

export function TagManager() {
  const { data: tags } = useTags()
  const params = useApp((s) => s.nav.params)
  const [selected, setSelected] = useState<number | null>(typeof params?.tagId === 'number' ? params.tagId : null)
  const [checked, setChecked] = useState<Set<number>>(new Set())
  const [q, setQ] = useState('')
  const [newName, setNewName] = useState('')
  const kids = useMemo(() => childrenOf(tags), [tags])
  // Search keeps matching tags plus their ancestors so the tree stays navigable.
  const filter = useMemo(() => {
    const f = q.trim().toLowerCase()
    if (!f) return null
    const byId = new Map(tags.map((t) => [t.id, t]))
    const keep = new Set<number>()
    for (const t of tags) {
      if (!t.path.toLowerCase().includes(f) && !t.synonyms.some((s) => s.toLowerCase().includes(f))) continue
      let cur: TagDTO | undefined = t
      while (cur && !keep.has(cur.id)) {
        keep.add(cur.id)
        cur = cur.parentId === null ? undefined : byId.get(cur.parentId)
      }
    }
    return keep
  }, [q, tags])
  const sel = tags.find((t) => t.id === selected) ?? null
  const checkedTags = tags.filter((t) => checked.has(t.id))
  const toggleCheck = (id: number) => {
    const n = new Set(checked)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setChecked(n)
  }
  const create = async () => {
    if (!newName.trim()) return
    const t = await attempt(() => rpc('tags.create', { name: newName }))
    if (t) {
      setNewName('')
      setSelected(t.id)
    }
  }
  const mergeChecked = async () => {
    if (!sel || checkedTags.length < 1) return
    const sources = checkedTags.filter((t) => t.id !== sel.id).map((t) => t.id)
    if (!sources.length) return
    const r = await attempt(() => rpc('tags.merge', { sourceIds: sources, targetId: sel.id }))
    if (r) {
      toast(`Merged ${sources.length} tag${sources.length === 1 ? '' : 's'} into “${r.name}”`, 'success', true)
      setChecked(new Set())
    }
  }
  const roots = (kids.get(null) ?? []).filter((t) => !filter || filter.has(t.id))
  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[440px] min-w-0 flex-col border-r border-line">
        <div className="flex items-center gap-2 border-b border-line p-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter tags…" className="min-w-0 flex-1" aria-label="Filter tags" />
          <span className="text-[11px] text-faint">{fmtCount(tags.length)} tags</span>
        </div>
        <div className="flex items-center gap-2 border-b border-line p-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void create()}
            placeholder="New tag (e.g. Places > Italy > Rome)"
            className="min-w-0 flex-1"
          />
          <Button size="sm" onClick={() => void create()} disabled={!newName.trim()}>
            <Plus size={12} /> Add
          </Button>
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto p-1"
          role="tree"
          tabIndex={-1}
          onDragOver={(e) => e.dataTransfer.types.includes(TAG_DRAG_TYPE) && e.preventDefault()}
          onDrop={(e) => {
            const raw = e.dataTransfer.getData(TAG_DRAG_TYPE)
            if (raw) void attempt(() => rpc('tags.move', { id: Number(raw), parentId: null }))
          }}
        >
          {roots.map((t) => (
            <Row key={t.id} t={t} depth={0} kids={kids} selected={selected} checked={checked} onSelect={setSelected} onCheck={toggleCheck} filter={filter} />
          ))}
          {!roots.length && <div className="p-4 text-center text-[12px] text-faint">{q ? 'No matching tags' : 'No tags yet'}</div>}
        </div>
        {checkedTags.length > 0 && (
          <div className="flex items-center gap-2 border-t border-line p-2 text-[12px]">
            <span className="text-muted">{checkedTags.length} checked</span>
            <div className="flex-1" />
            <Button
              size="sm"
              disabled={!sel || checkedTags.every((t) => t.id === sel.id)}
              onClick={() => void mergeChecked()}
              title="Merge checked tags into the selected tag"
            >
              <Merge size={12} /> Merge into “{sel?.name ?? '…'}”
            </Button>
            <Button size="sm" variant="danger" onClick={() => void deleteTags(checkedTags).then(() => setChecked(new Set()))}>
              <Trash2 size={12} /> Delete
            </Button>
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {sel ? (
          <TagEditor tag={sel} tags={tags} onMerged={setSelected} />
        ) : (
          <Empty title="Tag Manager">
            Select a tag to rename, move, merge, colour or delete it. Drag tags onto each other to nest them; drag photos onto a tag to apply it.
          </Empty>
        )}
      </div>
    </div>
  )
}

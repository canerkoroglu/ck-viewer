import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Folder as FolderIcon, MinusCircle, PlusCircle } from 'lucide-react'
import { isLeaf, type RuleCmp, type RuleField, type RuleGroup, type RuleLeaf, type RuleNode, type RuleValue } from '@shared/query'
import type { AlbumDTO, TagDTO } from '@shared/contract/tags'
import type { FolderDTO, RootDTO } from '@shared/types'
import { errMessage, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet, Stars, cx } from '../../components/ui'
import { prettyPath, toast, useAlbums, useOverlay, useTags, type SmartDraft } from './data'

/** Smart album editor (UI_UX §4.9): nested all/any groups over RULE_FIELDS with a live preview count. */

type Kind = 'stars' | 'number' | 'text' | 'enum' | 'bool' | 'date' | 'tag' | 'album' | 'folder' | 'size'

interface FieldDef {
  field: RuleField
  label: string
  kind: Kind
  cmps: { cmp: RuleCmp; label: string }[]
  options?: { value: string; label: string }[]
  unit?: string
  group: string
}

const NUM = [
  { cmp: '>=' as const, label: '≥' },
  { cmp: '<=' as const, label: '≤' },
  { cmp: '=' as const, label: '=' },
  { cmp: '!=' as const, label: '≠' },
  { cmp: '>' as const, label: '>' },
  { cmp: '<' as const, label: '<' },
  { cmp: 'between' as const, label: 'between' }
]
const TEXT = [
  { cmp: 'contains' as const, label: 'contains' },
  { cmp: '=' as const, label: 'is' },
  { cmp: '!=' as const, label: 'is not' },
  { cmp: 'starts' as const, label: 'starts with' },
  { cmp: 'not_null' as const, label: 'is set' },
  { cmp: 'is_null' as const, label: 'is empty' }
]
const IS = [
  { cmp: '=' as const, label: 'is' },
  { cmp: '!=' as const, label: 'is not' }
]
const BOOL = [{ cmp: '=' as const, label: 'is' }]
const DATE = [
  { cmp: 'year' as const, label: 'in year' },
  { cmp: 'month' as const, label: 'in month' },
  { cmp: 'day' as const, label: 'on day' },
  { cmp: 'between' as const, label: 'between' },
  { cmp: 'within_days' as const, label: 'in the last' }
]

export const FIELDS: FieldDef[] = [
  { field: 'rating', label: 'Rating', kind: 'stars', cmps: NUM.filter((c) => c.cmp !== 'between'), group: 'Rating & labels' },
  {
    field: 'label',
    label: 'Color label',
    kind: 'enum',
    cmps: IS,
    options: ['red', 'yellow', 'green', 'blue', 'purple', 'none'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
    group: 'Rating & labels'
  },
  {
    field: 'flag',
    label: 'Flag',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'pick', label: 'Picked' },
      { value: 'reject', label: 'Rejected' },
      { value: 'none', label: 'Unflagged' }
    ],
    group: 'Rating & labels'
  },
  { field: 'favorite', label: 'Favorite', kind: 'bool', cmps: BOOL, group: 'Rating & labels' },
  {
    field: 'tag',
    label: 'Tag',
    kind: 'tag',
    cmps: [
      { cmp: 'has', label: 'includes (with children)' },
      { cmp: 'has_exact', label: 'is exactly' },
      { cmp: 'not_has', label: 'does not include' }
    ],
    group: 'Organize'
  },
  {
    field: 'person',
    label: 'Person',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'includes' },
      { cmp: 'not_has', label: 'does not include' }
    ],
    group: 'Organize'
  },
  {
    field: 'album',
    label: 'Album',
    kind: 'album',
    cmps: [
      { cmp: 'in', label: 'is in' },
      { cmp: 'not_in', label: 'is not in' }
    ],
    group: 'Organize'
  },
  {
    field: 'folder',
    label: 'Folder',
    kind: 'folder',
    cmps: [
      { cmp: 'in', label: 'is inside' },
      { cmp: 'has_exact', label: 'is directly in' }
    ],
    group: 'Organize'
  },
  { field: 'event', label: 'Event #', kind: 'number', cmps: [{ cmp: '=', label: 'is' }], group: 'Organize' },
  { field: 'taken', label: 'Date taken', kind: 'date', cmps: DATE, group: 'Date' },
  {
    field: 'imported',
    label: 'Date added',
    kind: 'date',
    cmps: DATE.filter((c) => c.cmp === 'within_days' || c.cmp === 'between' || c.cmp === 'year'),
    group: 'Date'
  },
  { field: 'camera', label: 'Camera', kind: 'text', cmps: TEXT, group: 'Camera' },
  { field: 'lens', label: 'Lens', kind: 'text', cmps: TEXT, group: 'Camera' },
  { field: 'iso', label: 'ISO', kind: 'number', cmps: NUM, group: 'Camera' },
  { field: 'focal', label: 'Focal length', kind: 'number', unit: 'mm', cmps: NUM, group: 'Camera' },
  { field: 'aperture', label: 'Aperture', kind: 'number', unit: 'ƒ', cmps: NUM, group: 'Camera' },
  { field: 'exposure', label: 'Shutter (s)', kind: 'number', unit: 's', cmps: NUM, group: 'Camera' },
  {
    field: 'media_type',
    label: 'Media type',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'image', label: 'Photo' },
      { value: 'raw', label: 'RAW' },
      { value: 'video', label: 'Video' }
    ],
    group: 'File'
  },
  { field: 'format', label: 'Format', kind: 'text', cmps: IS, group: 'File' },
  { field: 'filename', label: 'File name', kind: 'text', cmps: TEXT.filter((c) => c.cmp !== 'is_null' && c.cmp !== 'not_null'), group: 'File' },
  { field: 'size', label: 'File size', kind: 'size', unit: 'MB', cmps: NUM, group: 'File' },
  { field: 'megapixels', label: 'Megapixels', kind: 'number', unit: 'MP', cmps: NUM, group: 'File' },
  { field: 'blur', label: 'Sharpness score', kind: 'number', cmps: NUM, group: 'File' },
  {
    field: 'duplicate',
    label: 'Duplicate',
    kind: 'enum',
    cmps: [{ cmp: '=', label: 'is' }],
    options: [
      { value: 'any', label: 'in any duplicate group' },
      { value: 'none', label: 'not a duplicate' },
      { value: 'exact', label: 'exact duplicate' },
      { value: 'content', label: 'same content' },
      { value: 'size', label: 'same size' },
      { value: 'near', label: 'near duplicate' }
    ],
    group: 'File'
  },
  { field: 'has_gps', label: 'Has location', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'country', label: 'Country', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'admin1', label: 'Region', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'city', label: 'City', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'has_faces', label: 'Has faces', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'face_count', label: 'Number of faces', kind: 'number', cmps: NUM, group: 'Places & people' },
  { field: 'unnamed_faces', label: 'Has unnamed faces', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'ai_label', label: 'AI label', kind: 'text', cmps: [{ cmp: '=', label: 'is' }], group: 'Other' },
  {
    field: 'text',
    label: 'Any text',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'matches' },
      { cmp: 'not_has', label: 'does not match' }
    ],
    group: 'Other'
  }
]
const byField = new Map(FIELDS.map((f) => [f.field, f]))
const MB = 1024 * 1024

/** Local-as-UTC ms ↔ 'YYYY-MM-DD'. */
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const msOfDay = (s: string, end = false) => Date.parse(`${s}T00:00:00Z`) + (end ? 86400000 - 1 : 0)

function defaultLeaf(field: RuleField): RuleLeaf {
  const def = byField.get(field)!
  const cmp = def.cmps[0].cmp
  return { field, cmp, value: defaultValue(def, cmp) }
}

function defaultValue(def: FieldDef, cmp: RuleCmp): RuleValue {
  if (cmp === 'is_null' || cmp === 'not_null') return null
  switch (def.kind) {
    case 'stars':
      return 4
    case 'bool':
      return true
    case 'enum':
      return def.options![0].value
    case 'date': {
      const y = new Date().getFullYear()
      if (cmp === 'year') return y
      if (cmp === 'month') return `${y}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
      if (cmp === 'day') return dayOf(Date.now())
      if (cmp === 'between') return [msOfDay(`${y}-01-01`), msOfDay(`${y}-12-31`, true)]
      return 30
    }
    case 'tag':
    case 'album':
      return []
    case 'folder':
      return 0
    case 'size':
      return cmp === 'between' ? [MB, 10 * MB] : 10 * MB
    case 'number':
      return cmp === 'between' ? [0, 100] : 0
    case 'text':
      return ''
  }
}

// Value editors ------------------------------------------------------------------------------------

function NumberInput({ value, onChange, scale = 1, step }: { value: number; onChange: (n: number) => void; scale?: number; step?: number }) {
  return (
    <Input
      type="number"
      step={step ?? 'any'}
      value={Number.isFinite(value) ? +(value / scale).toFixed(4) : ''}
      onChange={(e) => onChange(Number(e.target.value) * scale)}
      className="w-24"
    />
  )
}

/** Tag ids, or tag names/paths (from search syntax `tag:vacation`), resolved by Core at query time. */
function TagPicker({ value, onChange, tags }: { value: (string | number)[]; onChange: (v: (string | number)[]) => void; tags: TagDTO[] }) {
  const [q, setQ] = useState('')
  const names = new Map(tags.map((t) => [t.id, t.path]))
  const matches = q.trim() ? tags.filter((t) => t.path.toLowerCase().includes(q.trim().toLowerCase()) && !value.includes(t.id)).slice(0, 8) : []
  return (
    <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1">
      {value.map((v) => (
        <span key={String(v)} className="flex items-center gap-1 rounded bg-elev px-1.5 py-0.5 text-[12px]">
          {typeof v === 'number' ? prettyPath(names.get(v) ?? `#${v}`) : `“${v}”`}
          <button aria-label="Remove tag" className="text-faint hover:text-fg" onClick={() => onChange(value.filter((c) => c !== v))}>
            ×
          </button>
        </span>
      ))}
      <Input value={q} placeholder={value.length ? 'or…' : 'Tag…'} onChange={(e) => setQ(e.target.value)} className="w-32" />
      {matches.length > 0 && (
        <div className="absolute left-0 top-8 z-10 w-72 overflow-hidden rounded-md border border-line bg-panel shadow-xl">
          {matches.map((t) => (
            <button
              key={t.id}
              className="block w-full truncate px-2 py-1 text-left text-[13px] hover:bg-elev"
              onClick={() => {
                onChange([...value, t.id])
                setQ('')
              }}
            >
              {prettyPath(t.path)} <span className="text-faint">{fmtCount(t.count)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function AlbumPicker({ value, onChange, albums }: { value: (string | number)[]; onChange: (v: number[]) => void; albums: AlbumDTO[] }) {
  const cur = typeof value[0] === 'number' ? value[0] : ''
  return (
    <select
      value={cur}
      onChange={(e) => onChange(e.target.value ? [Number(e.target.value)] : [])}
      className="h-7 min-w-0 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
    >
      <option value="">Choose album…</option>
      {albums
        .filter((a) => a.kind === 'album')
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
    </select>
  )
}

/** Drill-down folder chooser: roots, then children of the current folder. */
function FolderPicker({ value, onChange }: { value: number; onChange: (id: number) => void }) {
  const [roots, setRoots] = useState<RootDTO[]>([])
  const [trail, setTrail] = useState<FolderDTO[]>([])
  const [children, setChildren] = useState<FolderDTO[]>([])
  const [rootId, setRootId] = useState<number | null>(null)
  useEffect(() => void rpc('library.listRoots', {}).then(setRoots), [])
  useEffect(() => {
    if (rootId === null) return setChildren([])
    void rpc('library.folderChildren', { rootId, parentId: trail.at(-1)?.id ?? null }).then(setChildren)
  }, [rootId, trail])
  const current = trail.at(-1)
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-[12px]">
      <select
        value={rootId ?? ''}
        onChange={(e) => {
          setRootId(e.target.value ? Number(e.target.value) : null)
          setTrail([])
        }}
        className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
      >
        <option value="">Library folder…</option>
        {roots.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      {trail.map((f, i) => (
        <button key={f.id} className="flex items-center text-muted hover:text-fg" onClick={() => setTrail(trail.slice(0, i + 1))}>
          <ChevronRight size={11} />
          {f.name}
        </button>
      ))}
      {children.length > 0 && (
        <select
          value=""
          onChange={(e) => {
            const f = children.find((c) => c.id === Number(e.target.value))
            if (f) {
              setTrail([...trail, f])
              onChange(f.id)
            }
          }}
          className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          <option value="">{current ? 'Subfolder…' : 'Folder…'}</option>
          {children.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      <span className="flex items-center gap-1 text-faint">
        <FolderIcon size={11} />
        {value ? (current?.id === value ? current.relPath || current.name : `#${value}`) : 'none'}
      </span>
    </div>
  )
}

function ValueEditor({ leaf, onChange, tags, albums }: { leaf: RuleLeaf; onChange: (v: RuleValue) => void; tags: TagDTO[]; albums: AlbumDTO[] }) {
  const def = byField.get(leaf.field)
  if (!def || leaf.cmp === 'is_null' || leaf.cmp === 'not_null') return <div className="flex-1" />
  const v = leaf.value
  const pair = Array.isArray(v) ? v.map(Number) : [Number(v), Number(v)]
  if (leaf.cmp === 'between' && def.kind !== 'date') {
    const scale = def.kind === 'size' ? MB : 1
    return (
      <div className="flex flex-1 items-center gap-1">
        <NumberInput value={pair[0]} scale={scale} onChange={(n) => onChange([n, pair[1]])} />
        <span className="text-faint">and</span>
        <NumberInput value={pair[1]} scale={scale} onChange={(n) => onChange([pair[0], n])} />
        {def.unit && <span className="text-faint">{def.unit}</span>}
      </div>
    )
  }
  switch (def.kind) {
    case 'stars':
      return (
        <div className="flex flex-1 items-center">
          <Stars value={Number(v)} onChange={(n) => onChange(n)} />
        </div>
      )
    case 'bool':
      return (
        <select
          value={v === false ? 'no' : 'yes'}
          onChange={(e) => onChange(e.target.value === 'yes')}
          className="h-7 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      )
    case 'enum':
      return (
        <select
          value={v === null ? 'none' : String(v)}
          onChange={(e) => onChange(e.target.value)}
          className="h-7 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          {def.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )
    case 'date':
      if (leaf.cmp === 'year') return <NumberInput value={Number(v)} step={1} onChange={(n) => onChange(Math.round(n))} />
      if (leaf.cmp === 'month')
        return <Input type="month" value={String(v).replace(/^(\d{4})-(\d)$/, '$1-0$2')} onChange={(e) => onChange(e.target.value)} className="w-40" />
      if (leaf.cmp === 'day') return <Input type="date" value={String(v)} onChange={(e) => onChange(e.target.value)} className="w-40" />
      if (leaf.cmp === 'within_days')
        return (
          <div className="flex flex-1 items-center gap-1">
            <NumberInput value={Number(v)} step={1} onChange={(n) => onChange(Math.max(1, Math.round(n)))} />
            <span className="text-faint">days</span>
          </div>
        )
      return (
        <div className="flex flex-1 items-center gap-1">
          <Input type="date" value={dayOf(pair[0])} onChange={(e) => e.target.value && onChange([msOfDay(e.target.value), pair[1]])} className="w-36" />
          <span className="text-faint">and</span>
          <Input type="date" value={dayOf(pair[1])} onChange={(e) => e.target.value && onChange([pair[0], msOfDay(e.target.value, true)])} className="w-36" />
        </div>
      )
    case 'tag':
      return <TagPicker value={Array.isArray(v) ? v : v === null ? [] : [v as string | number]} onChange={onChange} tags={tags} />
    case 'album':
      return <AlbumPicker value={Array.isArray(v) ? v : []} onChange={onChange} albums={albums} />
    case 'folder':
      return <FolderPicker value={Number(v)} onChange={onChange} />
    case 'size':
      return (
        <div className="flex flex-1 items-center gap-1">
          <NumberInput value={Number(v)} scale={MB} onChange={onChange} />
          <span className="text-faint">MB</span>
        </div>
      )
    case 'number':
      return (
        <div className="flex flex-1 items-center gap-1">
          <NumberInput value={Number(v)} onChange={onChange} />
          {def.unit && <span className="text-faint">{def.unit}</span>}
        </div>
      )
    case 'text':
      return <Input value={v === null ? '' : String(v)} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1" />
  }
}

const GROUPS = [...new Set(FIELDS.map((f) => f.group))]

function LeafEditor({
  leaf,
  onChange,
  onRemove,
  tags,
  albums
}: {
  leaf: RuleLeaf
  onChange: (l: RuleLeaf) => void
  onRemove: () => void
  tags: TagDTO[]
  albums: AlbumDTO[]
}) {
  const def = byField.get(leaf.field)
  return (
    <div className="flex items-center gap-1.5">
      <select
        value={leaf.field}
        onChange={(e) => onChange(defaultLeaf(e.target.value as RuleField))}
        className="h-7 w-36 rounded-md border border-line bg-bg px-1 text-[13px]"
        aria-label="Field"
      >
        {!def && <option value={leaf.field}>{leaf.field}</option>}
        {GROUPS.map((g) => (
          <optgroup key={g} label={g}>
            {FIELDS.filter((f) => f.group === g).map((f) => (
              <option key={f.field} value={f.field}>
                {f.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <select
        value={leaf.cmp}
        onChange={(e) => {
          const cmp = e.target.value as RuleCmp
          const keepValue = def && def.kind !== 'date' && (cmp === 'between') === (leaf.cmp === 'between') && cmp !== 'is_null' && cmp !== 'not_null'
          onChange({ ...leaf, cmp, value: keepValue && leaf.value !== null ? leaf.value : def ? defaultValue(def, cmp) : leaf.value })
        }}
        className="h-7 w-40 rounded-md border border-line bg-bg px-1 text-[13px]"
        aria-label="Comparison"
      >
        {(def?.cmps ?? [{ cmp: leaf.cmp, label: leaf.cmp }]).map((c) => (
          <option key={c.cmp} value={c.cmp}>
            {c.label}
          </option>
        ))}
      </select>
      <ValueEditor leaf={leaf} onChange={(value) => onChange({ ...leaf, value })} tags={tags} albums={albums} />
      <button aria-label="Remove rule" onClick={onRemove} className="text-faint hover:text-err">
        <MinusCircle size={15} />
      </button>
    </div>
  )
}

/** A NOT node is shown as a group with "none" semantics: not(or(...)). */
type Mode = 'and' | 'or' | 'none'
function asGroup(node: RuleNode): { mode: Mode; rules: RuleNode[] } {
  if (isLeaf(node)) return { mode: 'and', rules: [node] }
  if (node.op === 'not') {
    const inner = node.rule
    if (!isLeaf(inner) && inner.op === 'or') return { mode: 'none', rules: inner.rules }
    return { mode: 'none', rules: [inner] }
  }
  return { mode: node.op, rules: node.rules }
}
function fromGroup(mode: Mode, rules: RuleNode[]): RuleNode {
  return mode === 'none' ? { op: 'not', rule: { op: 'or', rules } } : { op: mode, rules }
}

function GroupEditor({
  node,
  onChange,
  onRemove,
  depth,
  tags,
  albums
}: {
  node: RuleNode
  onChange: (n: RuleNode) => void
  onRemove?: () => void
  depth: number
  tags: TagDTO[]
  albums: AlbumDTO[]
}) {
  const g = asGroup(node)
  const set = (rules: RuleNode[]) => onChange(fromGroup(g.mode, rules))
  return (
    <div className={cx('flex flex-col gap-1.5', depth > 0 && 'rounded-lg border border-line bg-bg/40 p-2')}>
      <div className="flex items-center gap-1.5 text-[13px]">
        <span>Match</span>
        <select
          value={g.mode}
          onChange={(e) => onChange(fromGroup(e.target.value as Mode, g.rules))}
          className="h-7 rounded-md border border-line bg-bg px-1"
          aria-label="Match mode"
        >
          <option value="and">all</option>
          <option value="or">any</option>
          <option value="none">none</option>
        </select>
        <span>of the following:</span>
        <div className="flex-1" />
        {onRemove && (
          <button aria-label="Remove group" onClick={onRemove} className="text-faint hover:text-err">
            <MinusCircle size={15} />
          </button>
        )}
      </div>
      {g.rules.map((r, i) => {
        const replace = (n: RuleNode) => set(g.rules.map((x, j) => (j === i ? n : x)))
        const remove = () => set(g.rules.filter((_, j) => j !== i))
        return isLeaf(r) ? (
          <LeafEditor key={i} leaf={r} onChange={replace} onRemove={remove} tags={tags} albums={albums} />
        ) : (
          <GroupEditor key={i} node={r} onChange={replace} onRemove={remove} depth={depth + 1} tags={tags} albums={albums} />
        )
      })}
      <div className="flex gap-3 text-[12px]">
        <button className="flex items-center gap-1 text-accent hover:underline" onClick={() => set([...g.rules, defaultLeaf('rating')])}>
          <PlusCircle size={13} /> Add rule
        </button>
        {depth < 4 && (
          <button
            className="flex items-center gap-1 text-accent hover:underline"
            onClick={() => set([...g.rules, { op: 'or', rules: [defaultLeaf('tag')] } satisfies RuleGroup])}
          >
            <PlusCircle size={13} /> Add group
          </button>
        )}
      </div>
    </div>
  )
}

/** Saved/search rules → the shapes the editor offers (e.g. `label is_null` → `label is none`). */
function forEditor(node: RuleNode): RuleNode {
  if (isLeaf(node)) {
    if ((node.field === 'label' || node.field === 'flag') && (node.cmp === 'is_null' || node.cmp === 'not_null'))
      return { field: node.field, cmp: node.cmp === 'is_null' ? '=' : '!=', value: 'none' }
    if (node.field === 'tag' && !Array.isArray(node.value) && node.value !== null && typeof node.value !== 'boolean') return { ...node, value: [node.value] }
    return node
  }
  if (node.op === 'not') return { op: 'not', rule: forEditor(node.rule) }
  return { op: node.op, rules: node.rules.map(forEditor) }
}

/** Rules that are incomplete in the editor (empty pickers) are dropped before preview/save. */
function prune(node: RuleNode): RuleNode | null {
  if (isLeaf(node)) {
    const def = byField.get(node.field)
    if (def && (def.kind === 'tag' || def.kind === 'album') && Array.isArray(node.value) && !node.value.length) return null
    if (def?.kind === 'folder' && !node.value) return null
    if (def?.kind === 'text' && node.cmp !== 'is_null' && node.cmp !== 'not_null' && !String(node.value ?? '').trim()) return null
    return node
  }
  if (node.op === 'not') {
    const inner = prune(node.rule)
    return inner ? { op: 'not', rule: inner } : null
  }
  const rules = node.rules.map(prune).filter((r): r is RuleNode => r !== null)
  return { op: node.op, rules }
}

export function SmartEditor({ draft }: { draft: SmartDraft }) {
  const close = () => useOverlay.getState().set('smart', null)
  const [name, setName] = useState(draft.name)
  const [rule, setRule] = useState<RuleNode>(() => forEditor(draft.rule))
  const [parent, setParent] = useState<number | null>(draft.parentAlbumId)
  const [count, setCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data: tags } = useTags()
  const { data: albums } = useAlbums()
  const effective = useMemo(() => prune(rule) ?? { op: 'and' as const, rules: [] }, [rule])

  useEffect(() => {
    let alive = true
    const t = setTimeout(() => {
      void rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' }, rules: effective } })
        .then((r) => {
          void rpc('query.close', { queryId: r.queryId }).catch(() => undefined)
          if (alive) {
            setCount(r.total)
            setError(null)
          }
        })
        .catch((e) => alive && (setCount(null), setError(errMessage(e))))
    }, 300)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [effective])

  const save = async () => {
    setSaving(true)
    try {
      const r = await rpc('smart.save', { id: draft.id, name: name.trim() || 'Smart Album', rule: effective, parentAlbumId: parent })
      close()
      toast(draft.id ? `Updated “${r.name}”` : `Created smart album “${r.name}”`, 'success', true)
      useApp.getState().go({ view: 'browse', source: { kind: 'smart', id: r.id }, label: r.name })
    } catch (e) {
      setError(errMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet
      title={draft.id ? 'Edit Smart Album' : 'New Smart Album'}
      onClose={close}
      width={760}
      footer={
        <>
          <div className="mr-auto self-center text-[13px] text-muted" aria-live="polite">
            {error ? (
              <span className="text-err">{error}</span>
            ) : count === null ? (
              'Counting…'
            ) : (
              `Live preview: ${fmtCount(count)} photo${count === 1 ? '' : 's'}`
            )}
          </div>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={saving || !!error} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="mb-3 flex items-center gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="flex-1" aria-label="Smart album name" autoFocus />
        <select
          value={parent ?? ''}
          onChange={(e) => setParent(e.target.value ? Number(e.target.value) : null)}
          className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
          aria-label="Album folder"
        >
          <option value="">No folder</option>
          {albums
            .filter((a) => a.kind === 'folder')
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </div>
      {draft.note && <div className="mb-2 rounded-md bg-warn/15 px-2 py-1 text-[12px] text-warn">{draft.note}</div>}
      <GroupEditor node={rule} onChange={setRule} depth={0} tags={tags} albums={albums} />
    </Sheet>
  )
}

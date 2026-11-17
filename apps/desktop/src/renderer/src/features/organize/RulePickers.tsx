import { useEffect, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import type { AlbumDTO, TagDTO } from '@shared/contract/tags'
import type { FolderDTO, RootDTO } from '@shared/types'
import { t } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { logged } from '../../lib/report'
import { Input } from '../../components/ui'
import { prettyPath } from './data'

/** Pickers for the smart-album rule editor: tags, albums, library folders. */

/** Tag ids, or tag names/paths (from search syntax `tag:vacation`), resolved by Core at query time. */
export function TagPicker({ value, onChange, tags }: { value: (string | number)[]; onChange: (v: (string | number)[]) => void; tags: TagDTO[] }) {
  const [q, setQ] = useState('')
  const names = new Map(tags.map((tag) => [tag.id, tag.path]))
  const matches = q.trim() ? tags.filter((tag) => tag.path.toLowerCase().includes(q.trim().toLowerCase()) && !value.includes(tag.id)).slice(0, 8) : []
  return (
    <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1">
      {value.map((v) => (
        <span key={String(v)} className="flex items-center gap-1 rounded bg-elev px-1.5 py-0.5 text-[12px]">
          {typeof v === 'number' ? prettyPath(names.get(v) ?? `#${v}`) : t('organize.rules.quotedTag', { name: v })}
          <button aria-label={t('organize.rules.removeTag')} className="text-faint hover:text-fg" onClick={() => onChange(value.filter((c) => c !== v))}>
            ×
          </button>
        </span>
      ))}
      <Input
        value={q}
        placeholder={value.length ? t('organize.rules.orPlaceholder') : t('organize.rules.tagPlaceholder')}
        onChange={(e) => setQ(e.target.value)}
        className="w-32"
      />
      {matches.length > 0 && (
        <div className="absolute left-0 top-8 z-10 w-72 overflow-hidden rounded-md border border-line bg-panel shadow-xl">
          {matches.map((tag) => (
            <button
              key={tag.id}
              className="block w-full truncate px-2 py-1 text-left text-[13px] hover:bg-elev"
              onClick={() => {
                onChange([...value, tag.id])
                setQ('')
              }}
            >
              {prettyPath(tag.path)} <span className="text-faint">{fmtCount(tag.count)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function AlbumPicker({ value, onChange, albums }: { value: (string | number)[]; onChange: (v: number[]) => void; albums: AlbumDTO[] }) {
  const cur = typeof value[0] === 'number' ? value[0] : ''
  return (
    <select
      value={cur}
      onChange={(e) => onChange(e.target.value ? [Number(e.target.value)] : [])}
      className="h-7 min-w-0 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
    >
      <option value="">{t('organize.rules.chooseAlbum')}</option>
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
export function FolderPicker({ value, onChange }: { value: number; onChange: (id: number) => void }) {
  const [roots, setRoots] = useState<RootDTO[]>([])
  const [trail, setTrail] = useState<FolderDTO[]>([])
  const [children, setChildren] = useState<FolderDTO[]>([])
  const [rootId, setRootId] = useState<number | null>(null)
  useEffect(() => void rpc('library.listRoots', {}).then(setRoots).catch(logged('organize.rules.roots')), [])
  useEffect(() => {
    if (rootId === null) return
    void rpc('library.folderChildren', { rootId, parentId: trail.at(-1)?.id ?? null })
      .then(setChildren)
      .catch(logged('organize.rules.folders'))
  }, [rootId, trail])
  const current = trail.at(-1)
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-[12px]">
      <select
        value={rootId ?? ''}
        onChange={(e) => {
          const id = e.target.value ? Number(e.target.value) : null
          setRootId(id)
          setTrail([])
          if (id === null) setChildren([])
        }}
        className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
      >
        <option value="">{t('organize.rules.libraryFolder')}</option>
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
          <option value="">{current ? t('organize.rules.subfolder') : t('organize.rules.folder')}</option>
          {children.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      <span className="flex items-center gap-1 text-faint">
        <Folder size={11} />
        {value ? (current?.id === value ? current.relPath || current.name : `#${value}`) : t('organize.rules.noFolder')}
      </span>
    </div>
  )
}

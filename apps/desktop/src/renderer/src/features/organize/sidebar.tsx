import { useState, type DragEvent, type ReactNode } from 'react'
import { BookImage, Folder, FolderPlus, Hash, Plus, Save, Sparkles } from 'lucide-react'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '@shared/contract/tags'
import { native, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { IconButton, cx } from '../../components/ui'
import { attempt, childrenOf, openSmartEditor, run, saveCurrentSearch, useAlbums, useSmartAlbums, useTags } from './data'
import { albumMenu, newAlbum, smartMenu } from './albumActions'
import { applyTagToIds, newTag, tagMenu } from './tagActions'

/** Sidebar sections: Albums (with folders), Smart Albums, Tags. Drop photos on albums/tags to add. */

export const ALBUM_DRAG_TYPE = 'application/x-ck-album'
export const TAG_DRAG_TYPE = 'application/x-ck-tag'

function useOpen(key: string): [boolean, () => void] {
  const k = `ck.org.open.${key}`
  const [open, setOpen] = useState(() => localStorage.getItem(k) === '1')
  return [
    open,
    () => {
      localStorage.setItem(k, open ? '0' : '1')
      setOpen(!open)
    }
  ]
}

/** Wraps a sidebar row to accept/emit an internal drag type (albums into folders, tags onto tags). */
function DragRow({
  type,
  id,
  accept,
  onDropId,
  onClickInstead,
  children
}: {
  type: string
  id: number
  accept: boolean
  onDropId?: (id: number) => void
  /** Replaces the row's navigation click (album folders expand instead). */
  onClickInstead?: () => void
  children: ReactNode
}) {
  const [over, setOver] = useState(false)
  return (
    <div
      draggable
      onDragStart={(e) => e.dataTransfer.setData(type, String(id))}
      onClickCapture={(e) => {
        if (!onClickInstead) return
        e.stopPropagation()
        onClickInstead()
      }}
      onDragOver={(e: DragEvent) => {
        if (accept && e.dataTransfer.types.includes(type)) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const raw = e.dataTransfer.getData(type)
        if (!raw || !onDropId) return
        e.preventDefault()
        e.stopPropagation()
        const other = Number(raw)
        if (other !== id) onDropId(other)
      }}
      className={cx(over && 'rounded-md ring-2 ring-accent')}
    >
      {children}
    </div>
  )
}

// Albums -------------------------------------------------------------------------------------------

function SmartItem({ s, depth }: { s: SmartAlbumDTO; depth: number }) {
  return (
    <SidebarItem
      icon={<Sparkles size={14} />}
      label={s.name}
      count={s.count}
      depth={depth}
      source={{ kind: 'smart', id: s.id }}
      onContextMenu={() => void smartMenu(s)}
    />
  )
}

function AlbumNode({
  a,
  depth,
  kids,
  smartIn
}: {
  a: AlbumDTO
  depth: number
  kids: Map<number | null, AlbumDTO[]>
  smartIn: Map<number | null, SmartAlbumDTO[]>
}) {
  const [open, toggle] = useOpen(`album.${a.id}`)
  const children = kids.get(a.id) ?? []
  const smart = smartIn.get(a.id) ?? []
  const isFolder = a.kind === 'folder'
  return (
    <>
      <DragRow
        type={ALBUM_DRAG_TYPE}
        id={a.id}
        accept={isFolder}
        onDropId={(child) => void attempt(() => rpc('albums.move', { id: child, parentId: a.id }))}
        onClickInstead={isFolder ? toggle : undefined}
      >
        <SidebarItem
          icon={isFolder ? <Folder size={14} /> : <BookImage size={14} />}
          label={a.name}
          count={isFolder ? null : a.count}
          depth={depth}
          source={isFolder ? undefined : { kind: 'album', id: a.id }}
          view={isFolder ? undefined : 'browse'}
          expander={isFolder && (children.length || smart.length) ? { open, toggle } : null}
          onDropPhotos={isFolder ? undefined : (ids) => void run(() => rpc('albums.add', { albumId: a.id, sel: { include: ids } }))}
          onContextMenu={() => void albumMenu(a)}
        />
      </DragRow>
      {isFolder && open && (
        <>
          {children.map((c) => (
            <AlbumNode key={c.id} a={c} depth={depth + 1} kids={kids} smartIn={smartIn} />
          ))}
          {smart.map((s) => (
            <SmartItem key={`s${s.id}`} s={s} depth={depth + 1} />
          ))}
        </>
      )}
    </>
  )
}

export function AlbumsSection() {
  const { data: albums } = useAlbums()
  const { data: smart } = useSmartAlbums()
  const kids = childrenOf(albums)
  const smartIn = childrenOf(smart.map((s) => ({ ...s, parentId: s.parentAlbumId })))
  const add = async () => {
    const r = await native('menu.popup', {
      items: [
        { id: 'album', label: 'New Album…' },
        { id: 'album-sel', label: 'New Album with Selection…' },
        { id: 'folder', label: 'New Album Folder…' }
      ]
    })
    if (r === 'album' || r === 'album-sel') await newAlbum('album', null, r === 'album-sel')
    if (r === 'folder') await newAlbum('folder')
  }
  return (
    <SidebarSection
      title="Albums"
      actions={
        <IconButton label="New album" onClick={() => void add()} className="h-5 w-5">
          <FolderPlus size={13} />
        </IconButton>
      }
    >
      <div
        onDragOver={(e) => e.dataTransfer.types.includes(ALBUM_DRAG_TYPE) && e.preventDefault()}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData(ALBUM_DRAG_TYPE)
          if (raw) void attempt(() => rpc('albums.move', { id: Number(raw), parentId: null }))
        }}
      >
        {(kids.get(null) ?? []).map((a) => (
          <AlbumNode key={a.id} a={a} depth={0} kids={kids} smartIn={smartIn} />
        ))}
        {!albums.length && (
          <button onClick={() => void newAlbum('album')} className="mx-3 mt-1 text-[12px] text-accent hover:underline">
            New album…
          </button>
        )}
      </div>
    </SidebarSection>
  )
}

export function SmartSection() {
  const { data: smart } = useSmartAlbums()
  const canSave = useApp((s) => !!s.search.trim() || !!s.filters || s.nav.source.kind !== 'builtin' || s.nav.source.key !== 'all')
  const top = smart.filter((s) => s.parentAlbumId === null)
  return (
    <SidebarSection
      title="Smart Albums"
      actions={
        <>
          {canSave && (
            <IconButton label="Save current search as smart album" onClick={() => void saveCurrentSearch()} className="h-5 w-5">
              <Save size={13} />
            </IconButton>
          )}
          <IconButton label="New smart album" onClick={() => openSmartEditor()} className="h-5 w-5">
            <Plus size={13} />
          </IconButton>
        </>
      }
    >
      {top.map((s) => (
        <SmartItem key={s.id} s={s} depth={0} />
      ))}
      {!smart.length && (
        <button onClick={() => openSmartEditor()} className="mx-3 mt-1 text-[12px] text-accent hover:underline">
          New smart album…
        </button>
      )}
    </SidebarSection>
  )
}

// Tags ---------------------------------------------------------------------------------------------

function TagNode({ t, depth, kids }: { t: TagDTO; depth: number; kids: Map<number | null, TagDTO[]> }) {
  const [open, toggle] = useOpen(`tag.${t.id}`)
  const children = kids.get(t.id) ?? []
  return (
    <>
      <DragRow type={TAG_DRAG_TYPE} id={t.id} accept onDropId={(child) => void attempt(() => rpc('tags.move', { id: child, parentId: t.id }))}>
        <SidebarItem
          icon={t.color ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} /> : <Hash size={13} />}
          label={t.name}
          count={t.count || null}
          depth={depth}
          source={{ kind: 'tag', id: t.id }}
          expander={children.length ? { open, toggle } : null}
          onDropPhotos={(ids) => void applyTagToIds(t, ids)}
          onContextMenu={() => void tagMenu(t)}
          dim={!t.exportable}
        />
      </DragRow>
      {open && children.map((c) => <TagNode key={c.id} t={c} depth={depth + 1} kids={kids} />)}
    </>
  )
}

export function TagsSection() {
  const { data: tags } = useTags()
  const kids = childrenOf(tags)
  return (
    <SidebarSection
      title="Tags"
      actions={
        <IconButton label="New tag" onClick={() => void newTag()} className="h-5 w-5">
          <Plus size={13} />
        </IconButton>
      }
    >
      <div
        onDragOver={(e) => e.dataTransfer.types.includes(TAG_DRAG_TYPE) && e.preventDefault()}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData(TAG_DRAG_TYPE)
          if (raw) void attempt(() => rpc('tags.move', { id: Number(raw), parentId: null }))
        }}
      >
        {(kids.get(null) ?? []).map((t) => (
          <TagNode key={t.id} t={t} depth={0} kids={kids} />
        ))}
      </div>
      <SidebarItem icon={<Hash size={13} />} label="Manage Tags…" view="tags" />
    </SidebarSection>
  )
}

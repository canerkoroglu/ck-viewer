import { useState, type DragEvent, type ReactNode } from 'react'
import { BookImage, Folder, FolderPlus, Hash, Plus, Save, Sparkles } from 'lucide-react'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '@shared/contract/tags'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { SidebarAction, SidebarItem, SidebarSection } from '../../components/Sidebar'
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
      tint="purple"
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
          tint="orange"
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
        { id: 'album', label: t('organize.menu.newAlbum') },
        { id: 'album-sel', label: t('organize.menu.newAlbumWithSelection') },
        { id: 'folder', label: t('organize.menu.newAlbumFolder') }
      ]
    })
    if (r === 'album' || r === 'album-sel') await newAlbum('album', null, r === 'album-sel')
    if (r === 'folder') await newAlbum('folder')
  }
  return (
    <SidebarSection
      title={t('organize.sidebar.albums')}
      actions={
        <IconButton label={t('organize.sidebar.newAlbum')} onClick={() => void add()} className="h-5 w-5">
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
        {!albums.length && <SidebarAction icon={<Plus size={14} />} label={t('organize.sidebar.newAlbumAction')} onClick={() => void newAlbum('album')} />}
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
      title={t('organize.sidebar.smartAlbums')}
      actions={
        <>
          {canSave && (
            <IconButton label={t('organize.sidebar.saveSearch')} onClick={() => void saveCurrentSearch()} className="h-5 w-5">
              <Save size={13} />
            </IconButton>
          )}
          <IconButton label={t('organize.sidebar.newSmart')} onClick={() => openSmartEditor()} className="h-5 w-5">
            <Plus size={13} />
          </IconButton>
        </>
      }
    >
      {top.map((s) => (
        <SmartItem key={s.id} s={s} depth={0} />
      ))}
      {!smart.length && <SidebarAction icon={<Plus size={14} />} label={t('organize.sidebar.newSmartAction')} onClick={() => openSmartEditor()} />}
    </SidebarSection>
  )
}

// Tags ---------------------------------------------------------------------------------------------

function TagNode({ tag, depth, kids }: { tag: TagDTO; depth: number; kids: Map<number | null, TagDTO[]> }) {
  const [open, toggle] = useOpen(`tag.${tag.id}`)
  const children = kids.get(tag.id) ?? []
  return (
    <>
      <DragRow type={TAG_DRAG_TYPE} id={tag.id} accept onDropId={(child) => void attempt(() => rpc('tags.move', { id: child, parentId: tag.id }))}>
        <SidebarItem
          icon={tag.color ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: tag.color }} /> : <Hash size={13} />}
          tint={tag.color ? undefined : 'gray'}
          label={tag.name}
          count={tag.count || null}
          depth={depth}
          source={{ kind: 'tag', id: tag.id }}
          expander={children.length ? { open, toggle } : null}
          onDropPhotos={(ids) => void applyTagToIds(tag, ids)}
          onContextMenu={() => void tagMenu(tag)}
          dim={!tag.exportable}
        />
      </DragRow>
      {open && children.map((c) => <TagNode key={c.id} tag={c} depth={depth + 1} kids={kids} />)}
    </>
  )
}

export function TagsSection() {
  const { data: tags } = useTags()
  const kids = childrenOf(tags)
  return (
    <SidebarSection
      title={t('organize.tags')}
      actions={
        <IconButton label={t('organize.sidebar.newTag')} onClick={() => void newTag()} className="h-5 w-5">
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
        {(kids.get(null) ?? []).map((tag) => (
          <TagNode key={tag.id} tag={tag} depth={0} kids={kids} />
        ))}
      </div>
      <SidebarItem icon={<Hash size={13} />} tint="gray" label={t('organize.sidebar.manageTags')} view="tags" />
    </SidebarSection>
  )
}

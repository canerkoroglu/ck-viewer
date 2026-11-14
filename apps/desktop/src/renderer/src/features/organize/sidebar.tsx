import { useState, type DragEvent, type ReactNode } from 'react'
import { BookImage, Folder, FolderPlus, Hash, Plus, Save, Sparkles } from 'lucide-react'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '@shared/contract/tags'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { selectionDto, useApp } from '../../stores/app'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { IconButton, cx } from '../../components/ui'
import {
  attempt,
  childrenOf,
  openSmartEditor,
  promptText,
  pushRecentTags,
  run,
  saveCurrentSearch,
  toast,
  useAlbums,
  useOverlay,
  useSmartAlbums,
  useTags
} from './data'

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

export async function newAlbum(kind: 'album' | 'folder', parentId: number | null = null, withSelection = false): Promise<void> {
  const name = await promptText({
    title: kind === 'folder' ? 'New Album Folder' : 'New Album',
    label: 'Name',
    okLabel: 'Create',
    initial: kind === 'folder' ? 'New Folder' : 'New Album'
  })
  if (!name) return
  const sel = withSelection ? selectionDto() : null
  const a = await attempt(() => rpc('albums.create', { name, kind, parentId, sel: sel ?? undefined }))
  if (a) toast(`Created ${kind === 'folder' ? 'folder' : 'album'} “${a.name}”${a.count ? ` with ${fmtCount(a.count)} photos` : ''}`, 'success', true)
}

async function albumMenu(a: AlbumDTO): Promise<void> {
  const items =
    a.kind === 'folder'
      ? [
          { id: 'new-album', label: 'New Album in Folder…' },
          { id: 'new-folder', label: 'New Folder in Folder…' },
          { id: 'new-smart', label: 'New Smart Album in Folder…' },
          { type: 'separator' as const },
          { id: 'rename', label: 'Rename…' },
          { id: 'top', label: 'Move to Top Level', enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: 'Delete Folder…' }
        ]
      : [
          { id: 'arrange', label: 'Arrange Photos…', enabled: a.count > 1 },
          { id: 'rename', label: 'Rename…' },
          { id: 'top', label: 'Move to Top Level', enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: 'Delete Album…' }
        ]
  const r = await native('menu.popup', { items })
  if (r === 'new-album') await newAlbum('album', a.id)
  else if (r === 'new-folder') await newAlbum('folder', a.id)
  else if (r === 'new-smart') openSmartEditor({ parentAlbumId: a.id })
  else if (r === 'arrange') useOverlay.getState().set('arrangeAlbum', a)
  else if (r === 'top') await attempt(() => rpc('albums.move', { id: a.id, parentId: null }))
  else if (r === 'rename') {
    const name = await promptText({ title: `Rename “${a.name}”`, initial: a.name, okLabel: 'Rename' })
    if (name && name !== a.name) await attempt(() => rpc('albums.rename', { id: a.id, name }))
  } else if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: `Delete ${a.kind === 'folder' ? 'folder' : 'album'} “${a.name}”?`,
      detail:
        a.kind === 'folder'
          ? 'Albums and smart albums inside it are deleted too. Photos stay in your library. You can undo this.'
          : `${fmtCount(a.count)} photos are removed from the album; they stay in your library. You can undo this.`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('albums.delete', { id: a.id }))
  }
}

async function smartMenu(s: SmartAlbumDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'edit', label: 'Edit Smart Album…' },
      { id: 'dup', label: 'Duplicate' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Smart Album…' }
    ]
  })
  if (r === 'edit') openSmartEditor({ id: s.id, name: s.name, rule: s.rule, parentAlbumId: s.parentAlbumId })
  else if (r === 'dup') await attempt(() => rpc('smart.duplicate', { id: s.id }))
  else if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: `Delete smart album “${s.name}”?`,
      detail: 'Photos are not affected. You can undo this.',
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('smart.delete', { id: s.id }))
  }
}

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

export async function applyTagToIds(tag: TagDTO, ids: number[]): Promise<void> {
  pushRecentTags([tag.id])
  await run(() => rpc('tags.apply', { sel: { include: ids }, tagIds: [tag.id] }))
}

export async function newTag(parentId: number | null = null): Promise<void> {
  const name = await promptText({ title: 'New Tag', label: 'Name (use “|” or “>” for a hierarchy, e.g. Places > Italy > Rome)', okLabel: 'Create' })
  if (name) await attempt(() => rpc('tags.create', { name, parentId }))
}

export async function tagMenu(t: TagDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'child', label: 'New Child Tag…' },
      { id: 'rename', label: 'Rename…' },
      { id: 'top', label: 'Move to Top Level', enabled: t.parentId !== null },
      { id: 'manage', label: 'Show in Tag Manager' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Tag…' }
    ]
  })
  if (r === 'child') await newTag(t.id)
  else if (r === 'top') await attempt(() => rpc('tags.move', { id: t.id, parentId: null }))
  else if (r === 'manage') useApp.getState().go({ view: 'tags', label: 'Tags', params: { tagId: t.id } })
  else if (r === 'rename') {
    const name = await promptText({ title: `Rename “${t.name}”`, initial: t.name, okLabel: 'Rename' })
    if (name && name !== t.name) await attempt(() => rpc('tags.update', { id: t.id, name }))
  } else if (r === 'delete') await deleteTags([t])
}

export async function deleteTags(tags: TagDTO[]): Promise<void> {
  const photos = tags.reduce((n, t) => n + t.count, 0)
  if (photos > 0) {
    const ok = await native('dialog.confirm', {
      message: tags.length === 1 ? `Delete tag “${tags[0].name}”?` : `Delete ${tags.length} tags?`,
      detail: `The tag${tags.length === 1 ? '' : 's'} and all child tags are removed from ${fmtCount(photos)} photo assignments. You can undo this.`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok !== 0) return
  }
  const r = await attempt(() => rpc('tags.delete', { ids: tags.map((t) => t.id) }))
  if (r) toast(`Deleted ${r.deleted} tag${r.deleted === 1 ? '' : 's'}`, 'success', true)
}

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

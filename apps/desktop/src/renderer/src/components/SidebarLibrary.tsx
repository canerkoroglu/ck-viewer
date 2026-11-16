import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  CalendarDays,
  Clock,
  CloudOff,
  Eye,
  EyeOff,
  Film,
  Flag,
  Folder,
  FolderPlus,
  HardDrive,
  Heart,
  Image,
  Import,
  MapPinOff,
  ScanFace,
  Star,
  X
} from 'lucide-react'
import type { Source } from '@shared/query'
import type { FolderDTO, RootDTO } from '@shared/types'
import { onEvent, native, rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { addFolder } from '../lib/actions'
import { fmtCount } from '../lib/format'
import { useApp, type SidebarReveal } from '../stores/app'
import { IconButton } from './ui'
import { SidebarAction, SidebarItem, SidebarSection } from './SidebarItem'

/** The shell's own sidebar sections: Library (built-in smart sources), Years and Folders (roots → folder tree). */

const LIBRARY: { key: Extract<Source, { kind: 'builtin' }>['key']; label: string; icon: ReactNode; hideZero?: boolean }[] = [
  { key: 'all', label: 'All Photos', icon: <Image size={14} /> },
  { key: 'favorites', label: 'Favorites', icon: <Heart size={14} /> },
  { key: 'recent_imported', label: 'Recently Added', icon: <Import size={14} /> },
  { key: 'recent_viewed', label: 'Recently Viewed', icon: <Clock size={14} />, hideZero: true },
  { key: 'picks', label: 'Picks', icon: <Flag size={14} />, hideZero: true },
  { key: 'unrated', label: 'Unrated', icon: <Star size={14} /> },
  { key: 'rejected', label: 'Rejected', icon: <X size={14} />, hideZero: true },
  { key: 'videos', label: 'Videos', icon: <Film size={14} />, hideZero: true },
  { key: 'raw', label: 'RAW', icon: <Eye size={14} />, hideZero: true },
  { key: 'unidentified_faces', label: 'Unidentified Faces', icon: <ScanFace size={14} />, hideZero: true },
  { key: 'no_gps', label: 'No Location', icon: <MapPinOff size={14} />, hideZero: true },
  { key: 'hidden', label: 'Hidden', icon: <EyeOff size={14} />, hideZero: true },
  { key: 'missing', label: 'Missing Files', icon: <AlertTriangle size={14} />, hideZero: true }
]

/** Library built-ins, then the Years collection (COL-04); both refresh on library changes and invalidations. */
export function LibrarySection() {
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [years, setYears] = useState<{ year: number; count: number }[]>([])
  const load = useCallback(() => {
    void rpc('library.counts', {}).then(setCounts).catch(logged('sidebar.counts'))
    void rpc('library.years', {}).then(setYears).catch(logged('sidebar.years'))
  }, [])
  useEffect(() => {
    load()
    const offs = [onEvent('library.changed', load), onEvent('query.invalidated', load)]
    return () => offs.forEach((o) => o())
  }, [load])
  return (
    <>
      <SidebarSection title="Library">
        {LIBRARY.filter((i) => !i.hideZero || (counts[i.key] ?? 0) > 0).map((i) => (
          <SidebarItem key={i.key} icon={i.icon} label={i.label} count={counts[i.key]} source={{ kind: 'builtin', key: i.key }} />
        ))}
      </SidebarSection>
      {years.length > 0 && (
        <SidebarSection title="Years">
          {years.map((y) => (
            <SidebarItem key={y.year} icon={<CalendarDays size={14} />} label={String(y.year)} count={y.count} source={{ kind: 'year', year: y.year }} />
          ))}
        </SidebarSection>
      )}
    </>
  )
}

/** `open` state that a "reveal in sidebar" request for this node (`revealed`) switches on. */
function useRevealOpen(revealed: (r: SidebarReveal) => boolean) {
  const reveal = useApp((s) => s.sidebarReveal)
  const [open, setOpen] = useState(() => !!reveal && revealed(reveal))
  const [seen, setSeen] = useState(reveal)
  if (seen !== reveal) {
    setSeen(reveal)
    if (reveal && revealed(reveal)) setOpen(true)
  }
  return [open, setOpen] as const
}

function FolderNode({ folder, depth }: { folder: FolderDTO; depth: number }) {
  const [open, setOpen] = useRevealOpen((r) => r.folderIds.includes(folder.id))
  const [children, setChildren] = useState<FolderDTO[] | null>(null)
  useEffect(() => {
    if (open && !children)
      void rpc('library.folderChildren', { rootId: folder.rootId, parentId: folder.id }).then(setChildren).catch(logged('sidebar.folderChildren'))
  }, [open, children, folder])
  return (
    <>
      <SidebarItem
        icon={<Folder size={14} />}
        label={folder.name}
        count={folder.photoCount}
        depth={depth}
        source={{ kind: 'folder', id: folder.id, recursive: true }}
        expander={folder.hasChildren ? { open, toggle: () => setOpen(!open) } : null}
      />
      {open && children?.map((c) => <FolderNode key={c.id} folder={c} depth={depth + 1} />)}
    </>
  )
}

async function rootMenu(root: RootDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'rescan', label: 'Rescan Folder' },
      { id: 'reveal', label: 'Watch for Changes', type: 'checkbox', checked: root.watch },
      { id: 'faces', label: 'Face Recognition in This Folder', type: 'checkbox', checked: root.facesEnabled },
      { id: 'relocate', label: 'Locate Folder…' },
      { type: 'separator' },
      { id: 'remove', label: 'Remove from Library…' }
    ]
  })
  if (r === 'rescan') await rpc('library.rescan', { rootId: root.id })
  if (r === 'reveal') await rpc('library.setRootOptions', { id: root.id, watch: !root.watch })
  if (r === 'faces') await rpc('library.setRootOptions', { id: root.id, facesEnabled: !root.facesEnabled })
  if (r === 'relocate') {
    const t = await native('dialog.addFolder', {})
    if (t) await rpc('library.relocateRoot', { id: root.id, pathToken: t.token })
  }
  if (r === 'remove') {
    const ok = await native('dialog.confirm', {
      message: `Remove “${root.name}” from the library?`,
      detail: `${fmtCount(root.photoCount)} photos will be removed from the catalog, including ratings, tags and faces stored only in the catalog. Files on disk and XMP sidecars are not touched.`,
      buttons: ['Remove', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await rpc('library.removeRoot', { id: root.id })
  }
}

function RootNode({ root, reload }: { root: RootDTO; reload: () => void }) {
  const [open, setOpen] = useRevealOpen((r) => r.rootId === root.id)
  const [children, setChildren] = useState<FolderDTO[] | null>(null)
  const loadChildren = useCallback(
    () => void rpc('library.folderChildren', { rootId: root.id, parentId: null }).then(setChildren).catch(logged('sidebar.rootChildren')),
    [root.id]
  )
  useEffect(() => {
    if (open) loadChildren()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a changed photo count means the folder tree changed: reload it
  }, [open, loadChildren, root.photoCount])
  const menu = () =>
    void rootMenu(root)
      .catch((e: unknown) => toastError(e, 'sidebar.rootMenu'))
      .finally(reload)
  return (
    <>
      <SidebarItem
        icon={root.status === 'online' ? <HardDrive size={14} /> : <CloudOff size={14} />}
        label={root.name}
        count={root.photoCount}
        source={{ kind: 'root', id: root.id }}
        expander={{ open, toggle: () => setOpen(!open) }}
        onContextMenu={menu}
        dim={root.status !== 'online'}
      />
      {open && children?.map((c) => <FolderNode key={c.id} folder={c} depth={1} />)}
    </>
  )
}

export function FoldersSection() {
  const [roots, setRoots] = useState<RootDTO[]>([])
  const load = useCallback(() => void rpc('library.listRoots', {}).then(setRoots).catch(logged('sidebar.roots')), [])
  useEffect(() => {
    load()
    return onEvent('library.changed', load)
  }, [load])
  return (
    <SidebarSection
      title="Folders"
      actions={
        <IconButton label="Add folder" onClick={() => void addFolder()} className="h-5 w-5">
          <FolderPlus size={13} />
        </IconButton>
      }
    >
      {roots.map((r) => (
        <RootNode key={r.id} root={r} reload={load} />
      ))}
      {!roots.length && <SidebarAction icon={<FolderPlus size={14} />} label="Add a folder…" onClick={() => void addFolder()} />}
    </SidebarSection>
  )
}

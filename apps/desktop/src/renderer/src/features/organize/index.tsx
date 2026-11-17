import { createRoot } from 'react-dom/client'
import { isTypingTarget } from '../../lib/dom'
import type { MenuItemSpec } from '@shared/native'
import { t } from '@shared/i18n'
import type { AlbumDTO, TagDTO } from '@shared/contract/tags'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'
import { registerPhotoMenu } from '../../components/contextMenu'
import { registerSearchSuggest } from '../../components/SearchBox'
import { PanelBoundary } from '../../components/ErrorBoundary'
import type { FeatureModule } from '../types'
import { anyOverlayOpen, attempt, closeOverlays, pushRecentTags, run, toast, useOverlay } from './data'
import { AlbumsSection, SmartSection, TagsSection } from './sidebar'
import { newAlbum } from './albumActions'
import { TagManager } from './TagManager'
import { FOCUS_TAGS_EVENT, TagsPanel } from './TagsPanel'
import { Overlays } from './overlays'

/** Organize feature: tags, albums, smart albums, date shift (renderer side). */

const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '')}"` : s)

async function applyQuickSlot(n: number): Promise<void> {
  const sel = selectionDto()
  if (!sel) return
  const slots = (await rpc('settings.getAll', {}))['tags.quickSlots']
  const tagId = slots[n - 1]
  if (!tagId) return toast(t('organize.quickSlotEmpty', { slot: n }))
  pushRecentTags([tagId])
  await run(() => rpc('tags.apply', { sel, tagIds: [tagId] }))
}

function onKey(e: KeyboardEvent): void {
  if (isTypingTarget(e.target)) return
  const st = useApp.getState()
  if (st.palette || st.shortcuts) return
  if (anyOverlayOpen(useOverlay.getState())) return
  const mod = e.metaKey || e.ctrlKey
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyT') {
    e.preventDefault()
    st.go({ view: 'tags', label: t('organize.tags') })
    return
  }
  // Alt+1…9: on macOS Option changes e.key ('¡', '™', …), so match the physical key.
  if (e.altKey && !mod && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
    e.preventDefault()
    void applyQuickSlot(Number(e.code.slice(5)))
    return
  }
  if (!mod && !e.altKey && !e.shiftKey && (e.key === 't' || e.key === 'T')) {
    e.preventDefault()
    window.dispatchEvent(new Event(FOCUS_TAGS_EVENT))
  }
}

/** "Add to Album ▸" submenu tree (folders become submenus). */
function albumSubmenu(albums: AlbumDTO[], parentId: number | null): MenuItemSpec[] {
  return albums
    .filter((a) => a.parentId === parentId)
    .map((a): MenuItemSpec | null => {
      if (a.kind === 'album') return { id: `org:add:${a.id}`, label: a.name }
      const inner = albumSubmenu(albums, a.id)
      return inner.length ? { label: a.name, submenu: inner } : null
    })
    .filter((x): x is MenuItemSpec => x !== null)
}

let menuAlbums: AlbumDTO[] = []

function initPhotoMenu(): void {
  registerPhotoMenu({
    async items() {
      menuAlbums = await rpc('albums.list', {}).catch(logged('organize.menuAlbums', []))
      const src = useApp.getState().nav.source
      const inAlbum = src.kind === 'album' ? menuAlbums.find((a) => a.id === src.id) : undefined
      const sub = albumSubmenu(menuAlbums, null)
      return [
        {
          label: t('organize.menu.addToAlbum'),
          submenu: [{ id: 'org:new-album', label: t('organize.menu.newAlbumWithSelection') }, ...(sub.length ? [{ type: 'separator' as const }, ...sub] : [])]
        },
        ...(inAlbum
          ? [
              { id: 'org:remove-album', label: t('organize.menu.removeFrom', { name: inAlbum.name }) },
              { id: 'org:cover', label: t('organize.menu.makeCover') }
            ]
          : []),
        { id: 'org:tag', label: t('organize.menu.addTag'), accelerator: 'T' },
        { id: 'org:date', label: t('organize.menu.adjustDate') }
      ]
    },
    async run(id) {
      if (!id.startsWith('org:')) return false
      const sel = selectionDto()
      const src = useApp.getState().nav.source
      if (id === 'org:new-album') await newAlbum('album', null, true)
      else if (id.startsWith('org:add:') && sel) await run(() => rpc('albums.add', { albumId: Number(id.slice(8)), sel }))
      else if (id === 'org:remove-album' && sel && src.kind === 'album') await run(() => rpc('albums.removePhotos', { albumId: src.id, sel }))
      else if (id === 'org:cover' && src.kind === 'album') {
        const focus = useApp.getState().focusId
        if (focus !== null && (await attempt(() => rpc('albums.setCover', { id: src.id, photoId: focus }))) !== null)
          toast(t('organize.coverUpdated'), 'success')
      } else if (id === 'org:tag') window.dispatchEvent(new Event(FOCUS_TAGS_EVENT))
      else if (id === 'org:date') useOverlay.getState().set('dateShift', true)
      return true
    }
  })
}

function initSearch(): void {
  registerSearchSuggest(async (text) => {
    const tok = text.split(/\s+/).pop() ?? ''
    const m = /^(-?)(tag|tags|kw|keyword|album):"?(.*)$/i.exec(tok)
    const neg = m?.[1] ?? (tok.startsWith('-') ? '-' : '')
    const key = m?.[2]?.toLowerCase()
    const q = (m ? m[3] : tok.replace(/^-/, '')).replace(/"/g, '')
    if (!m && (q.length < 2 || tok.includes(':'))) return []
    const out = []
    if (key !== 'album') {
      const tags: TagDTO[] = await rpc('tags.search', { text: q, limit: 5 })
      out.push(
        ...tags.map((tag) => ({
          label: `# ${tag.path.split('|').join(' › ')}`,
          hint: t('organize.tagSuggestHint', { count: tag.count }),
          insert: `${neg}tag:${quote(tag.path.split('|').join('/'))}`
        }))
      )
    }
    if (!key || key === 'album') {
      const albums = (menuAlbums.length ? menuAlbums : (menuAlbums = await rpc('albums.list', {}))).filter(
        (a) => a.kind === 'album' && a.name.toLowerCase().includes(q.toLowerCase())
      )
      out.push(...albums.slice(0, 3).map((a) => ({ label: `▣ ${a.name}`, hint: t('organize.albumSuggestHint'), insert: `album:${quote(a.name)}` })))
    }
    return out
  })
}

function mountOverlays(): void {
  const el = document.createElement('div')
  el.id = 'ck-organize-overlays'
  document.body.appendChild(el)
  // Close dismisses every organize sheet (a pending prompt resolves to null).
  createRoot(el).render(
    <PanelBoundary name={t('organize.overlaysPanel')} overlay onDismiss={closeOverlays}>
      <Overlays />
    </PanelBoundary>
  )
}

export const feature: FeatureModule = {
  id: 'organize',
  sidebar: [
    { order: 150, Component: AlbumsSection },
    { order: 151, Component: SmartSection },
    { order: 160, Component: TagsSection }
  ],
  views: { tags: TagManager },
  inspector: [{ order: 20, Component: TagsPanel }],
  init() {
    onEvent('albums.changed', () => (menuAlbums = []))
    window.addEventListener('keydown', onKey)
    initPhotoMenu()
    initSearch()
    mountOverlays()
  }
}

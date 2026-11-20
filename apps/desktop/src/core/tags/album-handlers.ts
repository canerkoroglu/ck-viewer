import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type { AlbumDTO } from '@shared/contract/tags'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { pushUndo } from '../undo'
import { notifyOrganize } from '../tags-api'
import * as A from './albums'
import { albumsChanged, plural } from './changes'

/** `albums.*` RPC handlers: manual albums and album folders, all undoable. */

interface AlbumListRow extends A.AlbumRow {
  count: number
}

const ALBUM_LIST_SELECT = 'SELECT a.*, (SELECT count(*) FROM album_photos ap WHERE ap.album_id = a.id) AS count FROM albums a'

const albumDto = (a: AlbumListRow): AlbumDTO => ({
  id: a.id,
  parentId: a.parent_id,
  kind: a.kind,
  name: a.name,
  count: a.count,
  coverPhotoId: a.cover_photo_id,
  position: a.position,
  source: a.source
})

function albumById(id: number): AlbumDTO {
  const a = core.sql.get<AlbumListRow>(`${ALBUM_LIST_SELECT} WHERE a.id = ?`, id)
  if (!a) throw new RpcError('NOT_FOUND', t('core.albums.notFound'))
  return albumDto(a)
}

export const albumHandlers: HandlerModule = {
  'albums.list'() {
    return core.sql.all<AlbumListRow>(`${ALBUM_LIST_SELECT} ORDER BY a.position, a.name`).map(albumDto)
  },

  async 'albums.create'({ name, kind, parentId, sel }) {
    const photos = sel && kind === 'album' ? resolveSelection(sel) : []
    const id = core.sql.tx(() => {
      const a = A.createAlbum(core.sql.db, name, parentId ?? null, kind)
      if (photos.length) A.addToAlbum(core.sql.db, a, photos)
      return a
    })
    let snap: A.AlbumSnapshot | null = null
    pushUndo({
      label: t('core.albums.createUndo', { kind, name }),
      undo: () => {
        snap = A.snapshotAlbum(core.sql.db, id)
        core.sql.tx(() => A.deleteAlbum(core.sql.db, id))
        albumsChanged(photos)
      },
      redo: () => {
        if (snap) core.sql.tx(() => A.restoreAlbum(core.sql.db, snap!))
        albumsChanged(photos)
      }
    })
    albumsChanged(photos)
    return albumById(id)
  },

  'albums.rename'({ id, name }) {
    const before = albumById(id).name
    core.sql.tx(() => A.renameAlbum(core.sql.db, id, name))
    const set = (n: string) => {
      core.sql.tx(() => A.renameAlbum(core.sql.db, id, n))
      notifyOrganize('albums')
    }
    pushUndo({ label: t('core.albums.renameUndo', { name: before }), undo: () => set(before), redo: () => set(name) })
    notifyOrganize('albums')
    return albumById(id)
  },

  'albums.setCover'({ id, photoId }) {
    const a = albumById(id)
    if (a.kind !== 'album') throw new RpcError('VALIDATION', t('core.albums.foldersNoCover'))
    core.sql.q('UPDATE albums SET cover_photo_id = ?, updated_at = ? WHERE id = ?').run(photoId, Date.now(), id)
    notifyOrganize('albums')
  },

  'albums.move'({ id, parentId, beforeId }) {
    const prev = A.getAlbum(core.sql.db, id)
    if (!prev) throw new RpcError('NOT_FOUND', t('core.albums.notFound'))
    core.sql.tx(() => A.moveAlbum(core.sql.db, id, parentId, beforeId ?? null))
    const after = A.getAlbum(core.sql.db, id)!
    const put = (parent: number | null, position: number) => {
      core.sql.q('UPDATE albums SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?').run(parent, position, Date.now(), id)
      notifyOrganize('albums')
    }
    pushUndo({
      label: t('core.albums.moveUndo', { name: prev.name }),
      undo: () => put(prev.parent_id, prev.position),
      redo: () => put(after.parent_id, after.position)
    })
    notifyOrganize('albums')
  },

  async 'albums.delete'({ id }) {
    const a = albumById(id)
    const snap = A.snapshotAlbum(core.sql.db, id)
    const photos = [...new Set(snap.photos.map((p) => p.photo_id))]
    core.sql.tx(() => A.deleteAlbum(core.sql.db, id))
    pushUndo({
      label: t('core.albums.deleteUndo', { name: a.name }),
      undo: () => {
        core.sql.tx(() => A.restoreAlbum(core.sql.db, snap))
        albumsChanged(photos)
      },
      redo: () => {
        core.sql.tx(() => A.deleteAlbum(core.sql.db, id))
        albumsChanged(photos)
      }
    })
    albumsChanged(photos)
    return { count: photos.length, undoable: true, label: t('core.albums.deleted', { kind: a.kind, name: a.name }) }
  },

  'albums.add'({ albumId, sel }) {
    const ids = resolveSelection(sel)
    const a = albumById(albumId)
    const existing = new Set(A.albumPhotoRows(core.sql.db, albumId, ids).map((r) => r.photo_id))
    const added = ids.filter((i) => !existing.has(i))
    const coverBefore = a.coverPhotoId
    core.sql.tx(() => A.addToAlbum(core.sql.db, albumId, added))
    pushUndo({
      label: t('core.albums.addUndo', { name: a.name }),
      undo: () => {
        core.sql.tx(() => {
          A.removeFromAlbum(core.sql.db, albumId, added)
          core.sql.q('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(coverBefore, albumId)
        })
        albumsChanged(added)
      },
      redo: () => {
        core.sql.tx(() => A.addToAlbum(core.sql.db, albumId, added))
        albumsChanged(added)
      }
    })
    albumsChanged(added)
    return {
      count: added.length,
      undoable: true,
      label: added.length ? t('core.albums.added', { photos: plural(added.length), name: a.name }) : t('core.albums.alreadyIn', { name: a.name })
    }
  },

  'albums.removePhotos'({ albumId, sel }) {
    const ids = resolveSelection(sel)
    const a = albumById(albumId)
    const coverBefore = a.coverPhotoId
    const rows = core.sql.tx(() => A.removeFromAlbum(core.sql.db, albumId, ids))
    pushUndo({
      label: t('core.albums.removeUndo', { name: a.name }),
      undo: () => {
        core.sql.tx(() => {
          A.restoreAlbumPhotos(core.sql.db, rows)
          core.sql.q('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(coverBefore, albumId)
        })
        albumsChanged(ids)
      },
      redo: () => {
        core.sql.tx(() => A.removeFromAlbum(core.sql.db, albumId, ids))
        albumsChanged(ids)
      }
    })
    albumsChanged(ids)
    return { count: rows.length, undoable: true, label: t('core.albums.removed', { photos: plural(rows.length), name: a.name }) }
  },

  'albums.reorder'({ albumId, photoIds, beforeId }) {
    const a = albumById(albumId)
    const before = A.albumPhotoRows(core.sql.db, albumId, photoIds)
    core.sql.tx(() => A.reorderAlbum(core.sql.db, albumId, photoIds, beforeId))
    const after = A.albumPhotoRows(core.sql.db, albumId, photoIds)
    const put = (rows: A.AlbumPhotoRow[]) => {
      core.sql.tx(() => A.restoreAlbumPhotos(core.sql.db, rows))
      albumsChanged()
    }
    pushUndo({ label: t('core.albums.reorderUndo', { name: a.name }), undo: () => put(before), redo: () => put(after) })
    albumsChanged()
  }
}

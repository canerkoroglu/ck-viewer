import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { DupGroupDTO, DupKind, DupMemberDTO } from '@shared/contract/dupes'
import { core } from '../ctx'
import { chunks, qs, thumbHashToB64 } from '../util'
import { pushUndo } from '../undo'
import { afterUserChange } from '../mutate'
import { notifyOrganize } from '../tags-api'
import { addToAlbum } from '../tags/albums'
import { groupHead, VISIBLE_GROUP_SQL, visibleMemberIds } from './queries'
import { setResolved } from './store'

/** Duplicate group listing and bulk resolution (keeper choice, Not duplicates, merge metadata, trash plan). */

export interface DupTarget {
  groupIds?: number[]
  filter?: { kind?: DupKind; photoIds?: number[] }
}

const RECLAIM_SQL = `g.total_bytes - coalesce((SELECT f.size FROM files f WHERE f.photo_id = g.keeper_photo_id AND f.role = 'primary'), 0)`

function filterSql(f: { kind?: DupKind; photoIds?: number[] }): { sql: string; params: unknown[] } {
  const parts = ['g.resolved = 0', VISIBLE_GROUP_SQL]
  const params: unknown[] = []
  if (f.kind) {
    parts.push('g.kind = ?')
    params.push(f.kind)
  }
  if (f.photoIds) {
    parts.push('g.id IN (SELECT group_id FROM duplicate_members WHERE photo_id IN (SELECT value FROM json_each(?)))')
    params.push(JSON.stringify(f.photoIds))
  }
  return { sql: parts.join(' AND '), params }
}

/** Group ids addressed by a target (explicit ids, or every unresolved group matching the view filter). */
function targetGroups(target: DupTarget): number[] {
  if (target.groupIds) return [...new Set(target.groupIds)]
  const w = filterSql(target.filter ?? {})
  return core.sql.db
    .prepare<unknown[], number>(`SELECT g.id FROM duplicate_groups g WHERE ${w.sql}`)
    .pluck()
    .all(...w.params)
}

interface GroupRow {
  id: number
  kind: DupKind
  score: number | null
  keeper_photo_id: number | null
  keeper_manual: number
  total_bytes: number
}

interface MemberRow {
  group_id: number
  distance: number | null
  id: number
  name: string
  ext: string
  format: string
  width: number | null
  height: number | null
  size: number
  taken_local: number | null
  mtime_ms: number
  rating: number
  color_label: DupMemberDTO['label']
  flag: DupMemberDTO['flag']
  favorite: number
  thumb_rev: number
  thumbhash: Buffer | null
  root_name: string
  rel_path: string
  root_status: string
  file_status: string
  hashed: number
  sidecar: number
  tags: number
  albums: number
}

const MEMBERS_SQL = `
  SELECT m.group_id, m.distance, p.id, f.name, f.ext, p.format, p.width, p.height, f.size, p.taken_local, f.mtime_ms, p.rating,
         p.color_label, p.flag, p.favorite, p.thumb_rev, p.thumbhash, r.display_name AS root_name, d.rel_path,
         r.status AS root_status, f.status AS file_status, f.content_hash IS NOT NULL AS hashed,
         EXISTS (SELECT 1 FROM files s WHERE s.photo_id = p.id AND s.role = 'sidecar_xmp' AND s.status = 'present') AS sidecar,
         (SELECT count(*) FROM photo_tags t WHERE t.photo_id = p.id AND t.status = 'accepted') AS tags,
         (SELECT count(*) FROM album_photos a WHERE a.photo_id = p.id) AS albums
  FROM duplicate_members m
  JOIN photos p ON p.id = m.photo_id
  JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
  JOIN folders d ON d.id = f.folder_id
  JOIN roots r ON r.id = d.root_id`

function memberDto(r: MemberRow): DupMemberDTO {
  return {
    id: r.id,
    name: r.name,
    folder: r.rel_path ? `${r.root_name}/${r.rel_path}` : r.root_name,
    ext: r.ext,
    format: r.format,
    w: r.width,
    h: r.height,
    size: r.size,
    taken: r.taken_local,
    mtime: r.mtime_ms,
    rating: r.rating,
    label: r.color_label,
    flag: r.flag,
    fav: !!r.favorite,
    sidecar: !!r.sidecar,
    tags: r.tags,
    albums: r.albums,
    hashed: !!r.hashed,
    distance: r.distance,
    off: r.root_status !== 'online' || r.file_status !== 'present',
    tv: r.thumb_rev,
    th: r.thumbhash ? thumbHashToB64(r.thumbhash) : null
  }
}

export function listGroups(p: { kind?: DupKind; photoIds?: number[]; offset: number; limit: number }): { total: number; groups: DupGroupDTO[] } {
  const w = filterSql(p)
  const total =
    core.sql.db
      .prepare<unknown[], number>(`SELECT count(*) AS n FROM duplicate_groups g WHERE ${w.sql}`)
      .pluck()
      .get(...w.params) ?? 0
  const rows = core.sql.db
    .prepare<unknown[], GroupRow>(
      `SELECT g.id, g.kind, g.score, g.keeper_photo_id, g.keeper_manual, g.total_bytes FROM duplicate_groups g WHERE ${w.sql}
       ORDER BY ${RECLAIM_SQL} DESC, g.member_count DESC, g.id LIMIT ? OFFSET ?`
    )
    .all(...w.params, p.limit, p.offset)
  const members = new Map<number, DupMemberDTO[]>()
  for (const c of chunks(rows.map((r) => r.id))) {
    const ms = core.sql.db.prepare<unknown[], MemberRow>(`${MEMBERS_SQL} WHERE m.group_id IN (${qs(c.length)}) AND p.hidden = 0`).all(...c)
    for (const m of ms) {
      let l = members.get(m.group_id)
      if (!l) members.set(m.group_id, (l = []))
      l.push(memberDto(m))
    }
  }
  const px = (m: DupMemberDTO) => (m.w ?? 0) * (m.h ?? 0)
  const groups = rows.map((g): DupGroupDTO => {
    const ms = (members.get(g.id) ?? []).sort(
      (a, b) => Number(b.id === g.keeper_photo_id) - Number(a.id === g.keeper_photo_id) || px(b) - px(a) || b.size - a.size || a.id - b.id
    )
    return { id: g.id, kind: g.kind, score: g.score, keeperId: g.keeper_photo_id, keeperManual: !!g.keeper_manual, totalBytes: g.total_bytes, members: ms }
  })
  return { total, groups }
}

export function setKeeper(groupId: number, photoId: number): void {
  const member = core.sql.q('SELECT 1 FROM duplicate_members WHERE group_id = ? AND photo_id = ?').get(groupId, photoId)
  if (!member) throw new RpcError('NOT_FOUND', t('core.dupes.notInGroup'))
  core.sql.q('UPDATE duplicate_groups SET keeper_photo_id = ?, keeper_manual = 1 WHERE id = ?').run(photoId, groupId)
  core.emit('dupes.changed', {})
}

function changed(): void {
  core.emit('dupes.changed', {})
  core.emit('query.invalidated', { reason: 'dupes' })
}

/** "Not duplicates" for the targeted groups, with undo. */
export function resolveGroups(target: DupTarget): number {
  const done = setResolved(targetGroups(target), true)
  if (!done.length) return 0
  pushUndo({
    label: t('core.dupes.notDuplicatesUndo', { count: done.length }),
    undo: () => (setResolved(done, false), changed()),
    redo: () => (setResolved(done, true), changed())
  })
  changed()
  return done.length
}

interface KeeperState {
  rating: number
  color_label: string | null
  flag: string | null
  favorite: number
}

interface TagRow {
  photo_id: number
  tag_id: number
  status: string
  source: string
  confidence: number | null
  model_id: string | null
  created_at: number
}

/** Keeper and other members of each group. */
function groupMembers(groupIds: number[]): { keeper: number; others: number[] }[] {
  const out: { keeper: number; others: number[] }[] = []
  for (const gid of groupIds) {
    const g = groupHead(gid)
    if (!g || g.keeper_photo_id === null) continue
    const ids = visibleMemberIds(gid)
    const keeper = g.keeper_photo_id
    if (ids.includes(keeper)) out.push({ keeper, others: ids.filter((id) => id !== keeper) })
  }
  return out
}

/**
 * Merge metadata of the other members into each keeper (catalog only): rating max, label (keeper's, else the best
 * rated other's), flag (keeper's, else pick when any other is picked; rejects never propagate), favourite (any),
 * accepted tags (keeper's own rejections are respected) and album memberships. One undo entry for the whole run.
 */
export async function mergeIntoKeepers(target: DupTarget): Promise<{ groups: number; keepers: number }> {
  const plan = groupMembers(targetGroups(target)).filter((g) => g.others.length)
  if (!plan.length) return { groups: 0, keepers: 0 }
  const before = new Map<number, KeeperState>()
  const after = new Map<number, KeeperState>()
  const insertedTags: { photo_id: number; tag_id: number }[] = []
  const upgradedTags: TagRow[] = []
  const addedAlbums: { album_id: number; photo_id: number }[] = []
  const now = Date.now()
  const stateQ = core.sql.q<KeeperState>('SELECT rating, color_label, flag, favorite FROM photos WHERE id = ?')
  const applyState = (m: Map<number, KeeperState>) => {
    const q = core.sql.q('UPDATE photos SET rating = ?, color_label = ?, flag = ?, favorite = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?')
    for (const [id, s] of m) q.run(s.rating, s.color_label, s.flag, s.favorite, Date.now(), id)
  }
  core.sql.tx(() => {
    for (const { keeper, others } of plan) {
      const k = after.get(keeper) ?? stateQ.get(keeper)
      if (!k) continue
      if (!before.has(keeper)) before.set(keeper, { ...k })
      const os = others
        .map((id) => stateQ.get(id))
        .filter((s): s is KeeperState => !!s)
        .sort((a, b) => b.rating - a.rating)
      after.set(keeper, {
        rating: Math.max(k.rating, ...os.map((o) => o.rating)),
        color_label: k.color_label ?? os.find((o) => o.color_label)?.color_label ?? null,
        flag: k.flag ?? (os.some((o) => o.flag === 'pick') ? 'pick' : null),
        favorite: k.favorite || os.some((o) => o.favorite) ? 1 : 0
      })

      const tagIds = core.sql.db
        .prepare<unknown[], number>(`SELECT DISTINCT tag_id FROM photo_tags WHERE status = 'accepted' AND photo_id IN (${qs(others.length)})`)
        .pluck()
        .all(...others)
      for (const tagId of tagIds) {
        const cur = core.sql.get<TagRow>('SELECT * FROM photo_tags WHERE photo_id = ? AND tag_id = ?', keeper, tagId)
        if (cur?.status === 'accepted' || cur?.status === 'rejected') continue
        if (cur) {
          upgradedTags.push(cur)
          core.sql.q(`UPDATE photo_tags SET status = 'accepted', source = 'user', confidence = NULL WHERE photo_id = ? AND tag_id = ?`).run(keeper, tagId)
        } else {
          insertedTags.push({ photo_id: keeper, tag_id: tagId })
          core.sql.q(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', ?)`).run(keeper, tagId, now)
        }
      }

      const albumIds = core.sql.db
        .prepare<unknown[], number>(
          `SELECT DISTINCT ap.album_id FROM album_photos ap JOIN albums a ON a.id = ap.album_id
           WHERE a.kind = 'album' AND ap.photo_id IN (${qs(others.length)})
             AND NOT EXISTS (SELECT 1 FROM album_photos k WHERE k.album_id = ap.album_id AND k.photo_id = ?)`
        )
        .pluck()
        .all(...others, keeper)
      for (const albumId of albumIds) if (addToAlbum(core.sql.db, albumId, [keeper])) addedAlbums.push({ album_id: albumId, photo_id: keeper })
    }
    applyState(after)
  })
  const keepers = [...after.keys()]
  const notify = async () => {
    if (insertedTags.length || upgradedTags.length) notifyOrganize('tags')
    if (addedAlbums.length) notifyOrganize('albums')
    await afterUserChange(keepers)
    core.emit('dupes.changed', {})
  }
  pushUndo({
    label: plan.length === 1 ? t('core.dupes.mergeIntoKeeperUndo') : t('core.dupes.mergeIntoKeepersUndo', { count: keepers.length }),
    undo: async () => {
      core.sql.tx(() => {
        applyState(before)
        const delTag = core.sql.q('DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ?')
        for (const r of insertedTags) delTag.run(r.photo_id, r.tag_id)
        const restore = core.sql.q('UPDATE photo_tags SET status = ?, source = ?, confidence = ? WHERE photo_id = ? AND tag_id = ?')
        for (const r of upgradedTags) restore.run(r.status, r.source, r.confidence, r.photo_id, r.tag_id)
        const delAlbum = core.sql.q('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?')
        for (const r of addedAlbums) delAlbum.run(r.album_id, r.photo_id)
      })
      await notify()
    },
    redo: async () => {
      core.sql.tx(() => {
        applyState(after)
        const insTag = core.sql.q(
          `INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', ?)
           ON CONFLICT(photo_id, tag_id) DO UPDATE SET status = 'accepted', source = 'user', confidence = NULL`
        )
        for (const r of [...insertedTags, ...upgradedTags]) insTag.run(r.photo_id, r.tag_id, now)
        for (const r of addedAlbums) addToAlbum(core.sql.db, r.album_id, [r.photo_id])
      })
      await notify()
    }
  })
  await notify()
  return { groups: plan.length, keepers: keepers.length }
}

/** Members to trash when keeping one photo per group; a keeper of any targeted group is always kept. */
export function trashPlan(target: DupTarget): { trash: number[]; bytes: number; groups: number } {
  const plan = groupMembers(targetGroups(target))
  const keep = new Set(plan.map((g) => g.keeper))
  const trash = [...new Set(plan.flatMap((g) => g.others))].filter((id) => !keep.has(id))
  let bytes = 0
  for (const c of chunks(trash)) {
    bytes +=
      core.sql.db
        .prepare<unknown[], number>(`SELECT total(size) AS b FROM files WHERE role = 'primary' AND photo_id IN (${qs(c.length)})`)
        .pluck()
        .get(...c) ?? 0
  }
  return { trash, bytes, groups: plan.length }
}

import type { DupKind } from '@shared/contract/dupes'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { pickKeeper, type Candidate, type KeeperFacts } from './detect'
import { groupHead, groupMemberIds } from './queries'

/**
 * Persistence of duplicate groups. A rescan reconciles candidates with stored groups: unchanged membership keeps
 * the group id (and a manually chosen keeper), groups marked "Not duplicates" suppress candidates that are a subset
 * of them, everything else is replaced. `photos.dup_group_id` points to each photo's primary unresolved group
 * (exact > size > content > near).
 */

const KIND_RANK_SQL = `CASE g.kind WHEN 'exact' THEN 0 WHEN 'size' THEN 1 WHEN 'content' THEN 2 ELSE 3 END`

interface StoredGroup {
  id: number
  kind: DupKind
  resolved: number
  keeper_photo_id: number | null
  keeper_manual: number
  ids: number[]
}

function loadGroups(): StoredGroup[] {
  const groups = core.sql.all<Omit<StoredGroup, 'ids'>>('SELECT id, kind, resolved, keeper_photo_id, keeper_manual FROM duplicate_groups')
  const byId = new Map<number, StoredGroup>(groups.map((g) => [g.id, { ...g, ids: [] }]))
  const rows = core.sql.q<[number, number]>('SELECT group_id, photo_id FROM duplicate_members ORDER BY group_id, photo_id').raw(true).all()
  for (const [g, p] of rows) byId.get(g)?.ids.push(p)
  return [...byId.values()]
}

/** Keeper inputs plus visibility: hidden members stay in groups (LIB-13 filters them at listing time). */
type MemberFacts = KeeperFacts & { hidden: boolean }

interface FactRow {
  id: number
  w: number | null
  h: number | null
  size: number
  rating: number
  color_label: string | null
  flag: string | null
  favorite: number
  hidden: number
  title: string | null
  caption: string | null
  taken_local: number | null
  mtime_ms: number
  tags: number
  albums: number
  blur_score: number | null
  exposure: number | null
  face_focus: number | null
}

export function keeperFacts(ids: number[]): Map<number, MemberFacts> {
  const out = new Map<number, MemberFacts>()
  for (const c of chunks(ids)) {
    const rows = core.sql.db
      .prepare<unknown[], FactRow>(
        `SELECT p.id, p.width AS w, p.height AS h, f.size, p.rating, p.color_label, p.flag, p.favorite, p.hidden, p.title, p.caption, p.taken_local, f.mtime_ms,
           (SELECT count(*) FROM photo_tags t WHERE t.photo_id = p.id AND t.status = 'accepted') AS tags,
           (SELECT count(*) FROM album_photos a WHERE a.photo_id = p.id) AS albums,
           p.blur_score, max(p.exposure_under, p.exposure_over) AS exposure,
           (SELECT max(coalesce(fc.eyes_sharpness, fc.sharpness)) FROM faces fc WHERE fc.photo_id = p.id AND fc.assignment <> 'ignored') AS face_focus
         FROM photos p JOIN files f ON f.photo_id = p.id AND f.role = 'primary' WHERE p.id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const r of rows) {
      const meta =
        r.rating +
        r.tags +
        r.albums +
        (r.color_label ? 1 : 0) +
        (r.flag === 'pick' ? 1 : 0) +
        r.favorite +
        (r.title ? 1 : 0) +
        (r.caption ? 1 : 0) -
        (r.flag === 'reject' ? 2 : 0)
      const times = [r.taken_local, r.mtime_ms].filter((t): t is number => typeof t === 'number' && t > 0)
      out.set(r.id, {
        id: r.id,
        w: r.w,
        h: r.h,
        size: r.size,
        meta,
        age: times.length ? Math.min(...times) : null,
        blur: r.blur_score,
        faceFocus: r.face_focus,
        exposure: r.exposure,
        hidden: !!r.hidden
      })
    }
  }
  return out
}

const totalBytes = (ids: number[], facts: Map<number, MemberFacts>) => ids.reduce((s, id) => s + (facts.get(id)?.size ?? 0), 0)

/** Best member as keeper, among visible ones when any: a hidden keeper would leave the listed group without one. */
function autoKeeper(ids: number[], facts: Map<number, MemberFacts>, kind: DupKind): number {
  const f = ids.map((id) => facts.get(id)).filter((x): x is MemberFacts => !!x)
  const visible = f.filter((x) => !x.hidden)
  return f.length ? pickKeeper(visible.length ? visible : f, kind) : ids[0]
}

/** Recompute `photos.dup_group_id` for the given photos (all photos with any membership when omitted). */
export function refreshPrimary(ids?: number[]): void {
  const set = `UPDATE photos SET dup_group_id = (SELECT g.id FROM duplicate_members m JOIN duplicate_groups g ON g.id = m.group_id
      WHERE m.photo_id = photos.id AND g.resolved = 0 ORDER BY ${KIND_RANK_SQL}, g.id LIMIT 1)`
  if (!ids) {
    core.sql.q(`${set} WHERE dup_group_id IS NOT NULL OR id IN (SELECT photo_id FROM duplicate_members)`).run()
    return
  }
  for (const c of chunks(ids)) core.sql.db.prepare(`${set} WHERE id IN (${qs(c.length)})`).run(...c)
}

export interface PersistResult {
  added: number
  removed: number
  updated: number
}

/** Reconcile a full detection pass with the stored groups (one transaction). */
export function persistGroups(cands: Candidate[]): PersistResult {
  const facts = keeperFacts([...new Set(cands.flatMap((c) => c.ids))])
  const now = Date.now()
  const res: PersistResult = { added: 0, removed: 0, updated: 0 }
  core.sql.tx(() => {
    const stored = loadGroups()
    const open = new Map<string, StoredGroup>()
    /** kind → photo → resolved groups containing it. */
    const resolved = new Map<string, Map<number, StoredGroup[]>>()
    for (const g of stored) {
      if (!g.resolved) {
        open.set(`${g.kind}|${g.ids.join(',')}`, g)
        continue
      }
      let m = resolved.get(g.kind)
      if (!m) resolved.set(g.kind, (m = new Map()))
      for (const id of g.ids) {
        const l = m.get(id)
        if (l) l.push(g)
        else m.set(id, [g])
      }
    }
    const suppressed = (c: Candidate) => {
      const gs = resolved.get(c.kind)?.get(c.ids[0])
      if (!gs) return false
      return gs.some((g) => {
        const s = new Set(g.ids)
        return c.ids.every((id) => s.has(id))
      })
    }
    const insGroup = core.sql.q(
      `INSERT INTO duplicate_groups(kind, keeper_photo_id, member_count, total_bytes, score, resolved, created_at, keeper_manual) VALUES (?,?,?,?,?,0,?,0)`
    )
    const updGroup = core.sql.q(`UPDATE duplicate_groups SET keeper_photo_id = ?, total_bytes = ?, score = ? WHERE id = ?`)
    const insMember = core.sql.q(`INSERT INTO duplicate_members(group_id, photo_id, distance) VALUES (?,?,?)`)
    const updMember = core.sql.q(`UPDATE duplicate_members SET distance = ? WHERE group_id = ? AND photo_id = ?`)
    const delGroup = core.sql.q(`DELETE FROM duplicate_groups WHERE id = ?`)
    const matched = new Set<number>()
    for (const c of cands) {
      const hit = open.get(`${c.kind}|${c.ids.join(',')}`)
      if (hit) {
        matched.add(hit.id)
        const keeper =
          hit.keeper_manual && hit.keeper_photo_id !== null && c.ids.includes(hit.keeper_photo_id) ? hit.keeper_photo_id : autoKeeper(c.ids, facts, c.kind)
        const r = updGroup.run(keeper, totalBytes(c.ids, facts), c.score, hit.id)
        if (keeper !== hit.keeper_photo_id) res.updated += r.changes
        for (const id of c.ids) updMember.run(c.distance.get(id) ?? null, hit.id, id)
        continue
      }
      if (suppressed(c)) continue
      const gid = Number(insGroup.run(c.kind, autoKeeper(c.ids, facts, c.kind), c.ids.length, totalBytes(c.ids, facts), c.score, now).lastInsertRowid)
      for (const id of c.ids) insMember.run(gid, id, c.distance.get(id) ?? null)
      res.added++
    }
    for (const g of open.values()) {
      if (matched.has(g.id)) continue
      delGroup.run(g.id)
      res.removed++
    }
    refreshPrimary()
  })
  return res
}

/** Photos left the catalog: drop memberships, dissolve groups below two members, re-pick lost keepers. */
export function removePhotos(ids: number[]): boolean {
  if (!ids.length) return false
  let changed = false
  core.sql.tx(() => {
    const groups = new Set<number>()
    for (const c of chunks(ids)) {
      const rows = core.sql.db
        .prepare<unknown[], number>(`SELECT DISTINCT group_id FROM duplicate_members WHERE photo_id IN (${qs(c.length)})`)
        .pluck()
        .all(...c)
      for (const g of rows) groups.add(g)
      core.sql.db.prepare(`DELETE FROM duplicate_members WHERE photo_id IN (${qs(c.length)})`).run(...c)
    }
    if (!groups.size) return
    changed = true
    const touched: number[] = []
    for (const gid of groups) {
      const left = groupMemberIds(gid)
      touched.push(...left)
      if (left.length < 2) {
        core.sql.q('DELETE FROM duplicate_groups WHERE id = ?').run(gid)
        continue
      }
      // Members reference their group (ON DELETE CASCADE), so the group row exists inside this transaction.
      const g = groupHead(gid)
      if (!g) throw new Error(`duplicate group ${gid} has members but no row`)
      const facts = keeperFacts(left)
      const keepOld = g.keeper_photo_id !== null && left.includes(g.keeper_photo_id)
      core.sql
        .q('UPDATE duplicate_groups SET member_count = ?, total_bytes = ?, keeper_photo_id = ?, keeper_manual = ? WHERE id = ?')
        .run(left.length, totalBytes(left, facts), keepOld ? g.keeper_photo_id : autoKeeper(left, facts, g.kind), keepOld ? g.keeper_manual : 0, gid)
    }
    refreshPrimary(touched)
  })
  return changed
}

/** Mark groups resolved ("Not duplicates") or reopen them; returns affected group ids. */
export function setResolved(groupIds: number[], resolved: boolean): number[] {
  const done: number[] = []
  core.sql.tx(() => {
    const q = core.sql.q('UPDATE duplicate_groups SET resolved = ?, resolved_at = ? WHERE id = ? AND resolved <> ?')
    for (const id of groupIds) if (q.run(resolved ? 1 : 0, resolved ? Date.now() : null, id, resolved ? 1 : 0).changes) done.push(id)
    const members: number[] = []
    for (const c of chunks(done)) {
      const rows = core.sql.db
        .prepare<unknown[], number>(`SELECT photo_id FROM duplicate_members WHERE group_id IN (${qs(c.length)})`)
        .pluck()
        .all(...c)
      for (const p of rows) members.push(p)
    }
    refreshPrimary(members)
  })
  return done
}

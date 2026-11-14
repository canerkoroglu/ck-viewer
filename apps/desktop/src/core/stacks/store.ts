import type { StackKind } from '@shared/types'
import type { StackDTO, StacksSummaryDTO } from '@shared/contract/stacks'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { pushUndo } from '../undo'
import { notifyChanged } from '../tasks/media-tasks'
import type { StackMember } from './collapse'

/**
 * Stack persistence: `stacks(id, kind, cover_photo_id, cover_manual)` + `photos.stack_id`. Automatic passes
 * reconcile RAW+JPEG/burst stacks (ids stay stable when membership barely changes; manual stacks and
 * user-chosen covers are kept); manual stack / unstack / remove / set-cover are undoable.
 */

export type AutoKind = Exclude<StackKind, 'manual'>
export interface DesiredStack {
  kind: AutoKind
  members: number[]
  cover: number
}

interface StackRow {
  id: number
  kind: StackKind
  cover_photo_id: number | null
  cover_manual: number
  created_at: number
}

/** Stacks expanded inline in collapsed queries (session state; applies to every open query). */
export const expandedStacks = new Set<number>()

let cache: Map<number, StackMember & { kind: StackKind }> | null = null

/** photo id → stack id + cover, for every stacked photo (cached until a stack changes). */
export function membership(): Map<number, StackMember & { kind: StackKind }> {
  if (cache) return cache
  const rows = core.sql
    .q(`SELECT p.id, p.stack_id AS s, st.cover_photo_id AS c, st.kind AS k FROM photos p JOIN stacks st ON st.id = p.stack_id`)
    .raw(true)
    .all() as [number, number, number | null, StackKind][]
  cache = new Map(rows.map((r) => [r[0], { stackId: r[1], cover: r[2], kind: r[3] }]))
  return cache
}

/** Notify after stack changes: tiles of `ids` refresh, open queries re-collapse. */
export function stacksChanged(ids: number[] = []): void {
  cache = null
  if (ids.length) notifyChanged(ids)
  core.emit('stacks.changed', {})
  core.emit('query.invalidated', { reason: 'stacks' })
}

/** Reconcile automatic stacks with the desired groups. Photos in manual stacks must not appear in `desired`. */
export function reconcileAuto(desired: DesiredStack[], now = Date.now()): { added: number; removed: number; updated: number; touched: number[] } {
  const existing = new Map(
    (core.sql.q(`SELECT id, kind, cover_photo_id, cover_manual, created_at FROM stacks WHERE kind IN ('raw_jpeg', 'burst')`).all() as StackRow[]).map((r) => [
      r.id,
      r
    ])
  )
  const stackOf = new Map<number, number>()
  const sizeOf = new Map<number, number>()
  for (const [id, s] of core.sql
    .q(`SELECT p.id, p.stack_id FROM photos p JOIN stacks st ON st.id = p.stack_id WHERE st.kind IN ('raw_jpeg', 'burst')`)
    .raw(true)
    .all() as [number, number][]) {
    stackOf.set(id, s)
    sizeOf.set(s, (sizeOf.get(s) ?? 0) + 1)
  }
  const claimed = new Set<number>()
  const wanted = new Map<number, number>()
  let added = 0
  let removed = 0
  let updated = 0
  const touched = new Set<number>()
  const insert = core.sql.q(`INSERT INTO stacks(kind, cover_photo_id, cover_manual, created_at) VALUES (?, ?, 0, ?)`)
  const setCover = core.sql.q(`UPDATE stacks SET cover_photo_id = ?, cover_manual = ? WHERE id = ?`)
  const setStack = core.sql.q(`UPDATE photos SET stack_id = ? WHERE id = ?`)
  const clearStack = core.sql.q(`UPDATE photos SET stack_id = NULL WHERE id = ? AND stack_id = ?`)
  const del = core.sql.q(`DELETE FROM stacks WHERE id = ?`)
  core.sql.tx(() => {
    for (const d of desired) {
      const votes = new Map<number, number>()
      for (const m of d.members) {
        const s = stackOf.get(m)
        if (s !== undefined && existing.get(s)?.kind === d.kind && !claimed.has(s)) votes.set(s, (votes.get(s) ?? 0) + 1)
      }
      let reuse: number | null = null
      for (const [s, n] of votes) if (reuse === null || n > votes.get(reuse)! || (n === votes.get(reuse)! && s < reuse)) reuse = s
      let id: number
      if (reuse === null) {
        id = Number(insert.run(d.kind, d.cover, now).lastInsertRowid)
        added++
        d.members.forEach((m) => touched.add(m))
      } else {
        id = reuse
        claimed.add(id)
        const ex = existing.get(id)!
        const keepManual = ex.cover_manual === 1 && ex.cover_photo_id !== null && d.members.includes(ex.cover_photo_id)
        const cover = keepManual ? ex.cover_photo_id! : d.cover
        const sameMembers = sizeOf.get(id) === d.members.length && d.members.every((m) => stackOf.get(m) === id)
        if (cover !== ex.cover_photo_id || (keepManual ? 1 : 0) !== ex.cover_manual) setCover.run(cover, keepManual ? 1 : 0, id)
        if (cover !== ex.cover_photo_id || !sameMembers) {
          updated++
          d.members.forEach((m) => touched.add(m))
          if (ex.cover_photo_id !== null) touched.add(ex.cover_photo_id)
        }
      }
      for (const m of d.members) wanted.set(m, id)
    }
    for (const [photo, s] of wanted) if (stackOf.get(photo) !== s) setStack.run(s, photo)
    for (const [photo, s] of stackOf)
      if (!wanted.has(photo)) {
        clearStack.run(photo, s)
        touched.add(photo)
      }
    for (const id of existing.keys())
      if (!claimed.has(id)) {
        del.run(id)
        removed++
      }
  })
  cache = null
  return { added, removed, updated, touched: [...touched] }
}

/** Dissolve stacks with < 2 members and give stacks whose cover left a new one (earliest member). */
export function repairStacks(stackIds?: number[]): number[] {
  const touched: number[] = []
  type Row = { id: number; cover_photo_id: number | null }
  const rows = (
    stackIds === undefined
      ? core.sql.q(`SELECT id, cover_photo_id FROM stacks`).all()
      : stackIds.length
        ? core.sql.db.prepare(`SELECT id, cover_photo_id FROM stacks WHERE id IN (${qs(stackIds.length)})`).all(...stackIds)
        : []
  ) as Row[]
  const members = core.sql.q(`SELECT id FROM photos WHERE stack_id = ? ORDER BY coalesce(taken_local, 0), id`)
  core.sql.tx(() => {
    for (const r of rows) {
      const ids = (members.raw(true).all(r.id) as [number][]).map((x) => x[0])
      if (ids.length < 2) {
        core.sql.q(`UPDATE photos SET stack_id = NULL WHERE stack_id = ?`).run(r.id)
        core.sql.q(`DELETE FROM stacks WHERE id = ?`).run(r.id)
        touched.push(...ids)
      } else if (r.cover_photo_id === null || !ids.includes(r.cover_photo_id)) {
        core.sql.q(`UPDATE stacks SET cover_photo_id = ?, cover_manual = 0 WHERE id = ?`).run(ids[0], r.id)
        touched.push(...ids)
      }
    }
  })
  cache = null
  return touched
}

// ---- manual operations (undoable) ----

interface Snap {
  stacks: Map<number, StackRow | null>
  photos: Map<number, number | null>
  optout: Map<number, boolean>
}

function stacksOf(ids: number[]): number[] {
  const out = new Set<number>()
  for (const c of chunks(ids))
    for (const [s] of core.sql.db
      .prepare(`SELECT DISTINCT stack_id FROM photos WHERE stack_id IS NOT NULL AND id IN (${qs(c.length)})`)
      .raw(true)
      .all(...c) as [number][])
      out.add(s)
  return [...out]
}

function membersOf(stackIds: number[]): number[] {
  if (!stackIds.length) return []
  return (
    core.sql.db
      .prepare(`SELECT id FROM photos WHERE stack_id IN (${qs(stackIds.length)})`)
      .raw(true)
      .all(...stackIds) as [number][]
  ).map((r) => r[0])
}

function capture(photoIds: number[], stackIds: number[]): Snap {
  const snap: Snap = { stacks: new Map(), photos: new Map(), optout: new Map() }
  const st = core.sql.q(`SELECT id, kind, cover_photo_id, cover_manual, created_at FROM stacks WHERE id = ?`)
  for (const id of stackIds) snap.stacks.set(id, (st.get(id) as StackRow | undefined) ?? null)
  const ph = core.sql.q(`SELECT stack_id FROM photos WHERE id = ?`)
  const oo = core.sql.q(`SELECT 1 FROM stack_optout WHERE photo_id = ?`)
  for (const id of photoIds) {
    const r = ph.get(id) as { stack_id: number | null } | undefined
    if (!r) continue
    snap.photos.set(id, r.stack_id)
    snap.optout.set(id, !!oo.get(id))
  }
  return snap
}

function restore(s: Snap): void {
  core.sql.tx(() => {
    const up = core.sql.q(`INSERT INTO stacks(id, kind, cover_photo_id, cover_manual, created_at) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, cover_photo_id = excluded.cover_photo_id, cover_manual = excluded.cover_manual`)
    for (const r of s.stacks.values()) if (r) up.run(r.id, r.kind, r.cover_photo_id, r.cover_manual, r.created_at)
    const set = core.sql.q(`UPDATE photos SET stack_id = ? WHERE id = ?`)
    for (const [id, sid] of s.photos) set.run(sid, id)
    for (const [id, on] of s.optout)
      core.sql.q(on ? `INSERT OR IGNORE INTO stack_optout(photo_id) VALUES (?)` : `DELETE FROM stack_optout WHERE photo_id = ?`).run(id)
    for (const [id, r] of s.stacks) if (!r) core.sql.q(`DELETE FROM stacks WHERE id = ?`).run(id)
  })
}

/** Run a stack edit with an undo entry restoring every affected photo and stack. */
function undoable(label: string, ids: number[], op: () => number[]): number[] {
  const oldStacks = stacksOf(ids)
  const photos = [...new Set([...ids, ...membersOf(oldStacks)])]
  const before = capture(photos, oldStacks)
  const created = op()
  const after = capture(photos, [...oldStacks, ...created])
  for (const id of created) before.stacks.set(id, null)
  pushUndo({
    label,
    undo: () => {
      restore(before)
      stacksChanged(photos)
    },
    redo: () => {
      restore(after)
      stacksChanged(photos)
    }
  })
  stacksChanged(photos)
  return created
}

const plural = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`

/** Stack the photos manually (they leave their current stacks). Cover = `coverId` or the first id. */
export function createManual(ids: number[], coverId?: number): { stackId: number; count: number; label: string } {
  const list = [...new Set(ids)]
  const cover = coverId !== undefined && list.includes(coverId) ? coverId : list[0]
  const label = `Stacked ${plural(list.length)}`
  const [stackId] = undoable(label, list, () => {
    let id = 0
    core.sql.tx(() => {
      const old = stacksOf(list)
      id = Number(
        core.sql
          .q(`INSERT INTO stacks(kind, cover_photo_id, cover_manual, created_at) VALUES ('manual', ?, ?, ?)`)
          .run(cover, coverId === undefined ? 0 : 1, Date.now()).lastInsertRowid
      )
      const set = core.sql.q(`UPDATE photos SET stack_id = ? WHERE id = ?`)
      const clr = core.sql.q(`DELETE FROM stack_optout WHERE photo_id = ?`)
      for (const p of list) {
        set.run(id, p)
        clr.run(p)
      }
      repairStacks(old)
    })
    return [id]
  })
  return { stackId, count: list.length, label }
}

/** Dissolve the stacks containing these photos; automatic passes won't re-stack their members. */
export function unstack(ids: number[]): { count: number; label: string } {
  const stacks = stacksOf(ids)
  const members = membersOf(stacks)
  const label = `Unstacked ${stacks.length} ${stacks.length === 1 ? 'stack' : 'stacks'}`
  if (!stacks.length) return { count: 0, label }
  undoable(label, ids, () => {
    core.sql.tx(() => {
      const oo = core.sql.q(`INSERT OR IGNORE INTO stack_optout(photo_id) VALUES (?)`)
      for (const p of members) oo.run(p)
      for (const s of stacks) {
        core.sql.q(`UPDATE photos SET stack_id = NULL WHERE stack_id = ?`).run(s)
        core.sql.q(`DELETE FROM stacks WHERE id = ?`).run(s)
      }
    })
    return []
  })
  return { count: stacks.length, label }
}

/** Take photos out of their stacks (stacks left with one member dissolve). */
export function removeFromStack(ids: number[]): { count: number; label: string } {
  const stacks = stacksOf(ids)
  const inStack = ids.filter((id) => membership().has(id))
  const label = `Removed ${plural(inStack.length)} from ${stacks.length === 1 ? 'stack' : 'stacks'}`
  if (!inStack.length) return { count: 0, label }
  undoable(label, ids, () => {
    core.sql.tx(() => {
      const clr = core.sql.q(`UPDATE photos SET stack_id = NULL WHERE id = ?`)
      const oo = core.sql.q(`INSERT OR IGNORE INTO stack_optout(photo_id) VALUES (?)`)
      for (const p of inStack) {
        clr.run(p)
        oo.run(p)
      }
      repairStacks(stacks)
    })
    return []
  })
  return { count: inStack.length, label }
}

export function setCover(photoId: number): { count: number; label: string } {
  const m = membership().get(photoId)
  if (!m) return { count: 0, label: 'Not in a stack' }
  const label = 'Set stack cover'
  undoable(label, [photoId], () => {
    core.sql.q(`UPDATE stacks SET cover_photo_id = ?, cover_manual = 1 WHERE id = ?`).run(photoId, m.stackId)
    return []
  })
  return { count: 1, label }
}

// ---- reads ----

export function stackDto(id: number): StackDTO | null {
  const r = core.sql.q(`SELECT id, kind, cover_photo_id, cover_manual, created_at FROM stacks WHERE id = ?`).get(id) as StackRow | undefined
  if (!r) return null
  const members = (core.sql.q(`SELECT id FROM photos WHERE stack_id = ? ORDER BY coalesce(taken_local, 0), id`).raw(true).all(id) as [number][]).map(
    (x) => x[0]
  )
  const cover = r.cover_photo_id ?? members[0] ?? null
  return {
    id: r.id,
    kind: r.kind,
    coverId: cover,
    coverManual: r.cover_manual === 1,
    members: cover === null ? members : [cover, ...members.filter((m) => m !== cover)]
  }
}

export function stackForPhoto(photoId: number): StackDTO | null {
  const m = membership().get(photoId)
  return m ? stackDto(m.stackId) : null
}

export function summaryCounts(): Omit<StacksSummaryDTO, 'scanning' | 'lastPassAt'> {
  const rows = core.sql
    .q(`SELECT st.kind, count(DISTINCT st.id) AS n, count(p.id) AS photos FROM stacks st JOIN photos p ON p.stack_id = st.id GROUP BY st.kind`)
    .all() as { kind: StackKind; n: number; photos: number }[]
  const byKind: Record<StackKind, number> = { raw_jpeg: 0, burst: 0, manual: 0 }
  let photos = 0
  for (const r of rows) {
    byKind[r.kind] = r.n
    photos += r.photos
  }
  return { stacks: byKind.raw_jpeg + byKind.burst + byKind.manual, byKind, photos }
}

/** Other members of the stacks of `ids` (restricted to `kinds`), excluding `ids` themselves. */
export function partners(ids: number[], kinds: StackKind[]): number[] {
  const m = membership()
  const want = new Set(kinds)
  const stacks = new Set<number>()
  for (const id of ids) {
    const s = m.get(id)
    if (s && want.has(s.kind)) stacks.add(s.stackId)
  }
  const self = new Set(ids)
  const out: number[] = []
  for (const [photo, s] of m) if (stacks.has(s.stackId) && !self.has(photo)) out.push(photo)
  return out.sort((a, b) => a - b)
}

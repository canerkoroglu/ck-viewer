import type { Database as DB } from 'better-sqlite3'
import { open, seal } from '../crypto'
import { f32, f32buf } from '../vectors'
import { chunks, qs } from '../../core/util'

interface FaceRow {
  face_id: number
  enc: number
  vec: Buffer
}
interface ProtoRow {
  person_id: number
  idx: number
  enc: number
  vec: Buffer
  support: number
}
type ModelRow<T> = T & { model_id: string }

/**
 * Face vector store over vectors.sqlite (face_embeddings, person_prototypes). Rows are AES-256-GCM sealed when
 * encryption is on (enc = 1); plaintext vectors exist only in this process' memory (bounded cache).
 */

export interface Prototype {
  personId: number
  idx: number
  vec: Float32Array
  support: number
}

const MAX_CACHE_FLOATS = 40_000_000 // ≈ 160 MB of float32

const faceAad = (model: string, faceId: number) => `f:${model}:${faceId}`
const protoAad = (model: string, personId: number, idx: number) => `p:${model}:${personId}:${idx}`

export class FaceStore {
  private cache = new Map<string, Map<number, Float32Array>>()
  private cachedFloats = 0
  private protoCache = new Map<string, Prototype[]>()

  constructor(
    private db: DB,
    /** Resolves the keychain key (null when the OS keyring is unavailable). */
    private key: () => Promise<Uint8Array | null>
  ) {}

  private modelCache(model: string): Map<number, Float32Array> {
    let m = this.cache.get(model)
    if (!m) this.cache.set(model, (m = new Map()))
    return m
  }

  private remember(model: string, id: number, v: Float32Array): void {
    const m = this.modelCache(model)
    if (!m.has(id)) this.cachedFloats += v.length
    m.set(id, v)
    while (this.cachedFloats > MAX_CACHE_FLOATS) {
      // Evict oldest entries across models (insertion order ≈ age).
      for (const [, mm] of this.cache) {
        const first = mm.keys().next()
        if (first.done) continue
        this.cachedFloats -= mm.get(first.value)!.length
        mm.delete(first.value)
        if (this.cachedFloats <= MAX_CACHE_FLOATS) break
      }
    }
  }

  private async encode(plain: Float32Array, encrypt: boolean, aad: string): Promise<{ enc: number; blob: Buffer }> {
    const k = encrypt ? await this.key() : null
    return k ? { enc: 1, blob: seal(k, f32buf(plain), aad) } : { enc: 0, blob: Buffer.from(f32buf(plain)) }
  }

  private async decode(blob: Buffer, enc: number, aad: string): Promise<Float32Array | null> {
    if (!enc) return f32(blob)
    const k = await this.key()
    if (!k) return null
    try {
      return f32(open(k, blob, aad))
    } catch {
      return null // sealed under another key (key lost/replaced): treated as missing, the face is re-embedded
    }
  }

  async putFaces(model: string, items: { faceId: number; vec: Float32Array }[], encrypt: boolean): Promise<void> {
    const rows: { faceId: number; dim: number; enc: number; blob: Buffer }[] = []
    for (const it of items) rows.push({ faceId: it.faceId, dim: it.vec.length, ...(await this.encode(it.vec, encrypt, faceAad(model, it.faceId))) })
    const st = this.db.prepare(
      `INSERT INTO face_embeddings(model_id, face_id, dim, enc, vec, created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(model_id, face_id) DO UPDATE SET dim = excluded.dim, enc = excluded.enc, vec = excluded.vec, created_at = excluded.created_at`
    )
    const now = Date.now()
    this.db.transaction(() => {
      for (const r of rows) st.run(model, r.faceId, r.dim, r.enc, r.blob, now)
    })()
    for (const it of items) this.remember(model, it.faceId, it.vec)
  }

  /** Vectors for the given faces (missing / undecryptable ones are absent from the map). */
  async getFaces(model: string, ids: number[]): Promise<Map<number, Float32Array>> {
    const out = new Map<number, Float32Array>()
    const mc = this.modelCache(model)
    const missing: number[] = []
    for (const id of ids) {
      const v = mc.get(id)
      if (v) out.set(id, v)
      else missing.push(id)
    }
    for (const chunk of chunks(missing)) {
      const rows = this.db
        .prepare<unknown[], FaceRow>(`SELECT face_id, enc, vec FROM face_embeddings WHERE model_id = ? AND face_id IN (${qs(chunk.length)})`)
        .all(model, ...chunk)
      for (const r of rows) {
        const v = await this.decode(r.vec, r.enc, faceAad(model, r.face_id))
        if (!v) continue
        out.set(r.face_id, v)
        this.remember(model, r.face_id, v)
      }
    }
    return out
  }

  /** Face ids (from `ids`) that have no stored embedding for the model. */
  missing(model: string, ids: number[]): number[] {
    const have = new Set<number>()
    for (const chunk of chunks(ids)) {
      const rows = this.db
        .prepare<unknown[], { face_id: number }>(`SELECT face_id FROM face_embeddings WHERE model_id = ? AND face_id IN (${qs(chunk.length)})`)
        .all(model, ...chunk)
      for (const r of rows) have.add(r.face_id)
    }
    return ids.filter((id) => !have.has(id))
  }

  deleteFaces(ids: number[]): void {
    const st = this.db.prepare('DELETE FROM face_embeddings WHERE face_id = ?')
    this.db.transaction(() => {
      for (const id of ids) st.run(id)
    })()
    for (const m of this.cache.values())
      for (const id of ids) {
        const v = m.get(id)
        if (v) {
          this.cachedFloats -= v.length
          m.delete(id)
        }
      }
  }

  /** Drop vectors whose face / person no longer exists in the catalog. */
  prune(validFaces: Set<number>, validPeople: Set<number>): { faces: number; prototypes: number } {
    const faces = this.db
      .prepare<[], { face_id: number }>('SELECT DISTINCT face_id FROM face_embeddings')
      .all()
      .map((r) => r.face_id)
      .filter((id) => !validFaces.has(id))
    this.deleteFaces(faces)
    const people = this.db
      .prepare<[], { person_id: number }>('SELECT DISTINCT person_id FROM person_prototypes')
      .all()
      .map((r) => r.person_id)
      .filter((id) => !validPeople.has(id))
    const del = this.db.prepare('DELETE FROM person_prototypes WHERE person_id = ?')
    this.db.transaction(() => {
      for (const id of people) del.run(id)
    })()
    if (people.length) this.protoCache.clear()
    return { faces: faces.length, prototypes: people.length }
  }

  async setPrototypes(model: string, personId: number, protos: { vec: Float32Array; support: number }[], encrypt: boolean): Promise<void> {
    const rows: { idx: number; dim: number; enc: number; blob: Buffer; support: number }[] = []
    for (let i = 0; i < protos.length; i++)
      rows.push({ idx: i, dim: protos[i].vec.length, support: protos[i].support, ...(await this.encode(protos[i].vec, encrypt, protoAad(model, personId, i))) })
    const del = this.db.prepare('DELETE FROM person_prototypes WHERE model_id = ? AND person_id = ?')
    const ins = this.db.prepare('INSERT INTO person_prototypes(model_id, person_id, idx, enc, vec, support) VALUES (?,?,?,?,?,?)')
    this.db.transaction(() => {
      del.run(model, personId)
      for (const r of rows) ins.run(model, personId, r.idx, r.enc, r.blob, r.support)
    })()
    this.protoCache.delete(model)
  }

  deletePrototypes(personIds: number[]): void {
    const del = this.db.prepare('DELETE FROM person_prototypes WHERE person_id = ?')
    this.db.transaction(() => {
      for (const id of personIds) del.run(id)
    })()
    this.protoCache.clear()
  }

  async prototypes(model: string): Promise<Prototype[]> {
    const hit = this.protoCache.get(model)
    if (hit) return hit
    const rows = this.db
      .prepare<[string], ProtoRow>('SELECT person_id, idx, enc, vec, support FROM person_prototypes WHERE model_id = ? ORDER BY person_id, idx')
      .all(model)
    const out: Prototype[] = []
    for (const r of rows) {
      const v = await this.decode(r.vec, r.enc, protoAad(model, r.person_id, r.idx))
      if (v) out.push({ personId: r.person_id, idx: r.idx, vec: v, support: r.support })
    }
    this.protoCache.set(model, out)
    return out
  }

  counts(): { model: string; total: number; encrypted: number }[] {
    return this.db
      .prepare<[], { model: string; total: number; encrypted: number }>(
        'SELECT model_id AS model, count(*) AS total, sum(enc) AS encrypted FROM face_embeddings GROUP BY model_id'
      )
      .all()
  }

  /**
   * Re-seal (encrypt = true) or open (false) every face and prototype row in chunks, yielding between chunks so
   * other AI requests interleave. Returns rows converted.
   */
  async convertAll(encrypt: boolean, yieldFn: () => Promise<void>): Promise<number> {
    const k = await this.key()
    if (encrypt && !k) return 0
    let n = 0
    const want = encrypt ? 1 : 0
    for (;;) {
      const rows = this.db.prepare<[number], ModelRow<FaceRow>>('SELECT model_id, face_id, enc, vec FROM face_embeddings WHERE enc <> ? LIMIT 2000').all(want)
      if (!rows.length) break
      const upd = this.db.prepare('UPDATE face_embeddings SET enc = ?, vec = ? WHERE model_id = ? AND face_id = ?')
      const del = this.db.prepare('DELETE FROM face_embeddings WHERE model_id = ? AND face_id = ?')
      const conv: { model: string; id: number; blob: Buffer | null }[] = []
      for (const r of rows) {
        const plain = await this.decode(r.vec, r.enc, faceAad(r.model_id, r.face_id))
        conv.push({ model: r.model_id, id: r.face_id, blob: plain ? (await this.encode(plain, encrypt, faceAad(r.model_id, r.face_id))).blob : null })
      }
      this.db.transaction(() => {
        // Undecryptable rows (lost key) are useless: delete so the faces get re-embedded.
        for (const c of conv) {
          if (c.blob) upd.run(want, c.blob, c.model, c.id)
          else del.run(c.model, c.id)
        }
      })()
      n += conv.length
      await yieldFn()
    }
    const protos = this.db
      .prepare<[number], ModelRow<Omit<ProtoRow, 'support'>>>('SELECT model_id, person_id, idx, enc, vec FROM person_prototypes WHERE enc <> ?')
      .all(want)
    const upd = this.db.prepare('UPDATE person_prototypes SET enc = ?, vec = ? WHERE model_id = ? AND person_id = ? AND idx = ?')
    const del = this.db.prepare('DELETE FROM person_prototypes WHERE model_id = ? AND person_id = ? AND idx = ?')
    const conv: { r: (typeof protos)[number]; blob: Buffer | null }[] = []
    for (const r of protos) {
      const aad = protoAad(r.model_id, r.person_id, r.idx)
      const plain = await this.decode(r.vec, r.enc, aad)
      conv.push({ r, blob: plain ? (await this.encode(plain, encrypt, aad)).blob : null })
    }
    this.db.transaction(() => {
      for (const { r, blob } of conv) {
        if (blob) upd.run(want, blob, r.model_id, r.person_id, r.idx)
        else del.run(r.model_id, r.person_id, r.idx)
      }
    })()
    this.protoCache.clear()
    return n + conv.length
  }

  clearAll(): void {
    this.db.exec('DELETE FROM face_embeddings; DELETE FROM person_prototypes;')
    this.cache.clear()
    this.cachedFloats = 0
    this.protoCache.clear()
  }
}

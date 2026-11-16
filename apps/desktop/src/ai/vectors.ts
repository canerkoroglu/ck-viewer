import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { applyPragmas } from '../core/db'

/**
 * vectors.sqlite (DATABASE_DESIGN §6): canonical float32 embeddings keyed by catalog ids. Single writer: AI process.
 * Face embeddings are keyed by (model_id, face_id) so two embedders coexist (two-stage SFace → AuraFace indexing).
 * `enc` = 1 when `vec` is AES-256-GCM ciphertext (iv ‖ tag ‖ data) under the keychain-held key.
 */
export function openVectors(catalogDir: string): Database.Database {
  mkdirSync(catalogDir, { recursive: true })
  const db = new Database(join(catalogDir, 'vectors.sqlite'))
  applyPragmas(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS face_embeddings (
      model_id TEXT NOT NULL, face_id INTEGER NOT NULL, dim INTEGER NOT NULL, enc INTEGER NOT NULL DEFAULT 0,
      vec BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (model_id, face_id)) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ix_face_emb_face ON face_embeddings(face_id);
    CREATE TABLE IF NOT EXISTS image_embeddings (
      model_id TEXT NOT NULL, photo_id INTEGER NOT NULL, dim INTEGER NOT NULL,
      vec BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (model_id, photo_id)) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS person_prototypes (
      model_id TEXT NOT NULL, person_id INTEGER NOT NULL, idx INTEGER NOT NULL, enc INTEGER NOT NULL DEFAULT 0,
      vec BLOB NOT NULL, support INTEGER NOT NULL, PRIMARY KEY (model_id, person_id, idx)) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS label_embeddings (
      model_id TEXT NOT NULL, vocab_version TEXT NOT NULL, idx INTEGER NOT NULL, label TEXT NOT NULL,
      vec BLOB NOT NULL, PRIMARY KEY (model_id, vocab_version, idx)) STRICT, WITHOUT ROWID;
  `)
  return db
}

export const f32 = (b: Buffer | Uint8Array): Float32Array => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
export const f32buf = (v: Float32Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength)

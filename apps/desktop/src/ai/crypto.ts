import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * At-rest encryption for face vectors (after-tasks #8): AES-256-GCM, blob layout iv(12) ‖ tag(16) ‖ ciphertext.
 * The associated data binds a blob to its row (model + key), so ciphertext copied to another row fails to open.
 * The key lives in the OS keychain (main/secrets.ts) and is only ever held in AI-process memory.
 */

const IV = 12
const TAG = 16

export function seal(key: Uint8Array, plain: Uint8Array, aad?: string): Buffer {
  if (key.byteLength !== 32) throw new Error('vector key must be 32 bytes')
  const iv = randomBytes(IV)
  const c = createCipheriv('aes-256-gcm', key, iv)
  if (aad) c.setAAD(Buffer.from(aad, 'utf8'))
  const body = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body])
}

/** Throws when the blob was tampered with, the key is wrong, or the associated data differs. */
export function open(key: Uint8Array, blob: Uint8Array, aad?: string): Buffer {
  if (key.byteLength !== 32) throw new Error('vector key must be 32 bytes')
  if (blob.byteLength < IV + TAG) throw new Error('ciphertext too short')
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, IV))
  d.setAuthTag(b.subarray(IV, IV + TAG))
  if (aad) d.setAAD(Buffer.from(aad, 'utf8'))
  return Buffer.concat([d.update(b.subarray(IV + TAG)), d.final()])
}

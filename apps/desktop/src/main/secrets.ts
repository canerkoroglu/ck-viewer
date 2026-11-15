import { safeStorage } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { log } from '../node/log'

/**
 * Secrets (ADR-018): async safeStorage only (Keychain on macOS). The face-vector key never touches disk
 * in clear text; it is handed to the AI process over its private parentPort on request.
 */

let keyDir = ''
/** One Keychain attempt per session: a denied prompt must not re-prompt on every face request. */
let vectorKeyLoaded: Promise<Buffer | null> | null = null

export function initSecrets(userData: string): void {
  keyDir = join(userData, 'keys')
}

async function loadOrCreate(name: string, bytes: number): Promise<Buffer | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    log.warn('OS keychain encryption unavailable; at-rest vector encryption disabled')
    return null
  }
  const file = join(keyDir, `${name}.bin`)
  let enc: Buffer
  try {
    enc = await readFile(file)
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
      log.error(`${name} key file unreadable; encryption unavailable this session`, err)
      return null
    }
    // First use: create the key.
    const key = randomBytes(bytes)
    await mkdir(keyDir, { recursive: true })
    await writeFile(file + '.tmp', await safeStorage.encryptStringAsync(key.toString('base64')))
    await rename(file + '.tmp', file)
    return key
  }
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(enc)
    if (shouldReEncrypt) await writeFile(file, await safeStorage.encryptStringAsync(result))
    return Buffer.from(result, 'base64')
  } catch (err) {
    // Keychain access denied (or the Keychain item was reset). Never replace the key file here: data sealed under it
    // stays recoverable once access is granted again (next launch). Encryption is simply unavailable this session.
    log.error(`${name} key could not be decrypted (Keychain access denied?); keeping the existing key file`, err)
    return null
  }
}

/** 256-bit key for face-embedding encryption (after-tasks #8). Null when no OS keyring is available. */
export async function getVectorKey(): Promise<Buffer | null> {
  vectorKeyLoaded ??= loadOrCreate('vectors', 32)
  return vectorKeyLoaded
}

/** Encrypt an arbitrary secret (LLM API keys) for storage in the catalog. */
export async function sealSecret(plain: string): Promise<Buffer> {
  return safeStorage.encryptStringAsync(plain)
}

export async function openSecret(blob: Buffer): Promise<string> {
  return (await safeStorage.decryptStringAsync(blob)).result
}

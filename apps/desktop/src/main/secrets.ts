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
let vectorKey: Buffer | null = null

export function initSecrets(userData: string): void {
  keyDir = join(userData, 'keys')
}

async function loadOrCreate(name: string, bytes: number): Promise<Buffer | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    log.warn('OS keychain encryption unavailable; at-rest vector encryption disabled')
    return null
  }
  const file = join(keyDir, `${name}.bin`)
  try {
    const enc = await readFile(file)
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(enc)
    if (shouldReEncrypt) await writeFile(file, await safeStorage.encryptStringAsync(result))
    return Buffer.from(result, 'base64')
  } catch {
    const key = randomBytes(bytes)
    await mkdir(keyDir, { recursive: true })
    await writeFile(file + '.tmp', await safeStorage.encryptStringAsync(key.toString('base64')))
    await rename(file + '.tmp', file)
    return key
  }
}

/** 256-bit key for face-embedding encryption (after-tasks #8). Null when no OS keyring is available. */
export async function getVectorKey(): Promise<Buffer | null> {
  vectorKey ??= await loadOrCreate('vectors', 32)
  return vectorKey
}

/** Encrypt an arbitrary secret (LLM API keys) for storage in the catalog. */
export async function sealSecret(plain: string): Promise<Buffer> {
  return safeStorage.encryptStringAsync(plain)
}

export async function openSecret(blob: Buffer): Promise<string> {
  return (await safeStorage.decryptStringAsync(blob)).result
}

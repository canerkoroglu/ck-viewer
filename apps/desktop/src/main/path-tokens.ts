import { randomBytes } from 'node:crypto'
import type { PathToken } from '@shared/native'

/**
 * Paths never cross from the renderer as capabilities: dialogs/drops hand out short-lived, single-use tokens that
 * Core redeems through `main.resolvePathToken`.
 */

const TOKEN_TTL = 60_000
const tokens = new Map<string, { path: string; at: number }>()

export function issueToken(path: string, isDir: boolean): PathToken {
  const token = randomBytes(16).toString('hex')
  const now = Date.now()
  tokens.set(token, { path, at: now })
  for (const [k, v] of tokens) if (now - v.at > TOKEN_TTL) tokens.delete(k)
  return { token, path, isDir }
}

/** Path for a token (once); null when unknown, already used, or older than a minute. */
export function resolvePathToken(token: string): string | null {
  const t = tokens.get(token)
  if (!t || Date.now() - t.at > TOKEN_TTL) return null
  tokens.delete(token)
  return t.path
}

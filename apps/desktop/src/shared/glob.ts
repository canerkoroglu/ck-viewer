/**
 * Scan include/exclude globs (LIB-02), shared by the core filter and the settings schema/UI validation.
 * `*` and `?` stay within one path segment, `**` spans segments (`**\/` = zero or more whole folders), `[abc]`,
 * `[a-z]`, `[!x]` / `[^x]` (never match `/`), `{a,b}` alternatives (nestable). Backslash is a literal character.
 * Matching is case-insensitive and runs as a state-set simulation, linear in the input for a given pattern, so no
 * pattern can make a scan backtrack exponentially (`*a*a*a*a*b`).
 */

/** Why a pattern can't be compiled. */
export type GlobProblem = 'range' | 'brace' | 'tooMany'

export class GlobError extends Error {
  constructor(readonly problem: GlobProblem) {
    super(`invalid glob: ${problem}`)
  }
}

/** `{…}` alternatives are expanded; more than this many combinations is rejected. */
const MAX_ALTERNATIVES = 64

type Tok =
  | { k: 'lit'; c: string }
  | { k: 'one' }
  | { k: 'set'; neg: boolean; ranges: string[] }
  /** `*`: any run of characters other than `/`. */
  | { k: 'star' }
  /** `**`: any run of characters. */
  | { k: 'any' }
  /** Epsilon to the next token and to `n` tokens further (`**\/` = skip, or `**` then `/`). */
  | { k: 'skip'; n: number }

function parseClass(body: string): Tok {
  const neg = body.startsWith('!') || body.startsWith('^')
  const chars = neg ? body.slice(1) : body
  const ranges: string[] = []
  for (let j = 0; j < chars.length; j++) {
    if (chars[j + 1] === '-' && j + 2 < chars.length) {
      if (chars[j] > chars[j + 2]) throw new GlobError('range')
      ranges.push(chars[j], chars[j + 2])
      j += 2
    } else ranges.push(chars[j], chars[j])
  }
  return { k: 'set', neg, ranges }
}

/** Token sequences, one per `{…}` combination. */
function parse(glob: string): Tok[][] {
  let i = 0
  const seq = (depth: number): Tok[][] => {
    let alts: Tok[][] = [[]]
    const push = (...t: Tok[]) => {
      for (const a of alts) a.push(...t)
    }
    while (i < glob.length) {
      const c = glob[i]
      if (depth && (c === ',' || c === '}')) break
      if (c === '{') {
        i++
        const options: Tok[][] = []
        for (;;) {
          options.push(...seq(depth + 1))
          if (i >= glob.length) throw new GlobError('brace')
          if (glob[i++] === '}') break
        }
        if (alts.length * options.length > MAX_ALTERNATIVES) throw new GlobError('tooMany')
        alts = alts.flatMap((a) => options.map((o) => [...a, ...o]))
        continue
      }
      if (c === '*') {
        if (glob[i + 1] === '*') {
          if ((i === 0 || glob[i - 1] === '/') && glob[i + 2] === '/') {
            push({ k: 'skip', n: 2 }, { k: 'any' }, { k: 'lit', c: '/' })
            i += 3
          } else {
            push({ k: 'any' })
            i += 2
          }
        } else {
          push({ k: 'star' })
          i++
        }
        continue
      }
      if (c === '[') {
        const end = glob.indexOf(']', i + 1)
        if (end >= 0) {
          push(parseClass(glob.slice(i + 1, end)))
          i = end + 1
          continue
        }
      }
      push(c === '?' ? { k: 'one' } : { k: 'lit', c: c.toLowerCase() })
      i++
    }
    return alts
  }
  return seq(0)
}

function inRanges(ranges: string[], ch: string): boolean {
  for (let r = 0; r < ranges.length; r += 2) if (ch >= ranges[r] && ch <= ranges[r + 1]) return true
  return false
}

/** Advance epsilon edges (`*`/`**` may match nothing, `skip`); all point forward, so one pass suffices. */
function close(t: Tok[], states: Uint8Array): void {
  for (let i = 0; i < t.length; i++) {
    if (!states[i]) continue
    const k = t[i]
    if (k.k === 'star' || k.k === 'any') states[i + 1] = 1
    else if (k.k === 'skip') states[i + 1] = states[i + 1 + k.n] = 1
  }
}

class Sequence {
  private cur: Uint8Array
  private next: Uint8Array
  constructor(private t: Tok[]) {
    this.cur = new Uint8Array(t.length + 1)
    this.next = new Uint8Array(t.length + 1)
  }

  test(s: string): boolean {
    const t = this.t
    let cur = this.cur
    let next = this.next
    cur.fill(0)
    cur[0] = 1
    close(t, cur)
    for (let j = 0; j < s.length; j++) {
      const ch = s[j]
      const low = ch.toLowerCase()
      next.fill(0)
      let alive = false
      for (let i = 0; i < t.length; i++) {
        if (!cur[i]) continue
        const k = t[i]
        let to = -1
        if (k.k === 'lit') to = k.c === low ? i + 1 : -1
        else if (k.k === 'one') to = ch === '/' ? -1 : i + 1
        else if (k.k === 'set') {
          const hit = inRanges(k.ranges, ch) || inRanges(k.ranges, low) || inRanges(k.ranges, ch.toUpperCase())
          to = ch !== '/' && hit !== k.neg ? i + 1 : -1
        } else if (k.k === 'star') to = ch === '/' ? -1 : i
        else if (k.k === 'any') to = i
        if (to < 0) continue
        next[to] = 1
        alive = true
      }
      if (!alive) return false
      close(t, next)
      ;[cur, next] = [next, cur]
    }
    return cur[t.length] === 1
  }
}

export interface Glob {
  /** Whether the whole of `path` (`/`-separated) matches. */
  test(path: string): boolean
}

/** Compile a glob; throws `GlobError` for reversed `[z-a]` ranges, unclosed `{`, or too many alternatives. */
export function compileGlob(glob: string): Glob {
  const seqs = parse(glob).map((t) => new Sequence(t))
  return { test: (path) => seqs.some((s) => s.test(path)) }
}

export interface ScanPattern {
  /** The glob without leading `./` or `/` and trailing `/`. */
  glob: string
  /** Matched against the path inside the library folder (has a `/`, or was anchored with a leading `/` or `./`). */
  path: boolean
}

/** One settings line → pattern; null for blank lines and `#` comments. */
export function parseScanPattern(raw: string): ScanPattern | null {
  const trimmed = raw.trim()
  if (trimmed.startsWith('#')) return null
  const glob = trimmed.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!glob) return null
  return { glob, path: glob !== trimmed.replace(/\/+$/, '') || glob.includes('/') }
}

/** Why a settings line can't be used as a scan pattern, or null when it can (blank and comment lines included). */
export function scanPatternProblem(raw: string): GlobProblem | null {
  const p = parseScanPattern(raw)
  if (!p) return null
  try {
    compileGlob(p.glob)
    return null
  } catch (err) {
    if (err instanceof GlobError) return err.problem
    throw err
  }
}

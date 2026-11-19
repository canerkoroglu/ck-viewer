import { compileGlob, parseScanPattern, scanPatternProblem, type Glob, type ScanPattern } from '@shared/glob'
import { setting } from '../settings'
import { log } from '../../node/log'

/**
 * User include/exclude patterns (LIB-02, settings `library.exclude` / `library.include`), shared by the scanner
 * walk and the root watchers. Glob syntax: @shared/glob. A pattern without `/` matches any single folder or file
 * name anywhere (`@eaDir`, `*.lrdata`, `.*`); a pattern with `/`, or starting with `/` or `./`, matches the path
 * relative to the library folder (`Archive/2009`, `/Archive`, `**\/Previews`). Matching is case-insensitive.
 * Excludes skip folders (with everything below) and files; includes, when present, restrict which media files are
 * catalogued (folders are still walked, `.xmp` sidecars follow their photo).
 */

export interface PathFilter {
  /** Whether the folder at `rel` (name = its last segment) is walked. */
  walkDir(rel: string): boolean
  /** Whether the media/sidecar file at `rel` is catalogued; `sidecar` files ignore include patterns. */
  takeFile(rel: string, sidecar: boolean): boolean
}

interface Compiled {
  /** Name-only patterns, matched against every segment. */
  names: Glob[]
  /** Path patterns, matched against the whole relative path. */
  paths: Glob[]
}

/** Parsed, de-duplicated patterns (blank lines and `#` comments dropped). */
function parsePatterns(list: readonly string[]): ScanPattern[] {
  const out = new Map<string, ScanPattern>()
  for (const raw of list) {
    const p = parseScanPattern(raw)
    if (p) out.set(`${p.path ? '/' : ''}${p.glob}`, p)
  }
  return [...out.values()]
}

function compile(list: readonly string[]): Compiled {
  const c: Compiled = { names: [], paths: [] }
  for (const p of parsePatterns(list)) {
    try {
      ;(p.path ? c.paths : c.names).push(compileGlob(p.glob))
    } catch (err) {
      // Defensive: the settings schema rejects these, but no pattern may ever stop a scan or a watcher callback.
      log.warn('ignoring invalid scan pattern', { pattern: p.glob, err: String(err) })
    }
  }
  return c
}

const hits = (c: Compiled, rel: string, name: string): boolean => c.names.some((g) => g.test(name)) || c.paths.some((g) => g.test(rel))

export function pathFilter(exclude: readonly string[], include: readonly string[]): PathFilter {
  const ex = compile(exclude)
  const inc = compile(include)
  const restrict = inc.names.length + inc.paths.length > 0
  return {
    walkDir: (rel) => !rel || !hits(ex, rel, rel.slice(rel.lastIndexOf('/') + 1)),
    takeFile(rel, sidecar) {
      const name = rel.slice(rel.lastIndexOf('/') + 1)
      if (hits(ex, rel, name)) return false
      return sidecar || !restrict || hits(inc, rel, name)
    }
  }
}

let cached: { key: string; filter: PathFilter } | null = null

/** Filter for the current settings (recompiled only when the pattern lists change). */
export function currentFilter(): PathFilter {
  const exclude = setting('library.exclude')
  const include = setting('library.include')
  const key = JSON.stringify([exclude, include])
  if (cached?.key !== key) cached = { key, filter: pathFilter(exclude, include) }
  return cached.filter
}

/**
 * Native watcher ignore globs for name patterns (`**\/name` and everything below it), so excluded trees such as
 * `node_modules` don't flood the event stream. Path patterns and includes are applied in JS on each event; invalid
 * patterns are left out (the native glob compiler would fail the subscription).
 */
export function watcherIgnoreGlobs(exclude: readonly string[]): string[] {
  return parsePatterns(exclude)
    .filter((p) => !p.path && !scanPatternProblem(p.glob))
    .flatMap((p) => [`**/${p.glob}`, `**/${p.glob}/**`])
}

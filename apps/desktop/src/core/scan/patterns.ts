import { setting } from '../settings'

/**
 * User include/exclude patterns (LIB-02, settings `library.exclude` / `library.include`), shared by the scanner
 * walk and the root watchers. Glob syntax: `*` and `?` within one path segment, `**` across segments, `[abc]`,
 * `{a,b}`. A pattern without `/` matches any single folder or file name anywhere (`@eaDir`, `*.lrdata`, `.*`);
 * a pattern with `/` matches the path relative to the library folder (`Archive/2009`, `**\/Previews`).
 * Matching is case-insensitive (macOS volumes usually are).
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
  /** Name-only patterns (no `/`), matched against every segment. */
  names: RegExp[]
  /** Path patterns, matched against the whole relative path. */
  paths: RegExp[]
}

/** Glob → anchored, case-insensitive RegExp over `/`-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
  let re = ''
  let braces = 0
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/'
        const atSegStart = i === 0 || glob[i - 1] === '/'
        if (atSegStart && slashAfter) {
          re += '(?:[^/]*/)*' // `**/`: zero or more whole segments
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1)
      if (end < 0) re += '\\['
      else {
        const body = glob.slice(i + 1, end).replace(/\\/g, '\\\\')
        re += body.startsWith('!') ? `[^/${body.slice(1)}]` : `[${body}]`
        i = end
      }
    } else if (c === '{') {
      braces++
      re += '(?:'
    } else if (c === '}' && braces) {
      braces--
      re += ')'
    } else if (c === ',' && braces) re += '|'
    else re += c.replace(/[.+^${}()|\\/]/g, '\\$&')
  }
  re += ')'.repeat(braces)
  return new RegExp(`^${re}$`, 'i')
}

/** Trimmed, non-empty, de-duplicated patterns without leading `./` or `/` and trailing `/`. */
export function normalizePatterns(list: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of list) {
    const p = raw.trim().replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')
    if (p && !p.startsWith('#')) out.add(p)
  }
  return [...out]
}

function compile(list: readonly string[]): Compiled {
  const c: Compiled = { names: [], paths: [] }
  for (const p of normalizePatterns(list)) (p.includes('/') ? c.paths : c.names).push(globToRegExp(p))
  return c
}

const hits = (c: Compiled, rel: string, name: string): boolean => c.names.some((r) => r.test(name)) || c.paths.some((r) => r.test(rel))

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
 * `node_modules` don't flood the event stream. Path patterns and includes are applied in JS on each event.
 */
export function watcherIgnoreGlobs(exclude: readonly string[]): string[] {
  return normalizePatterns(exclude)
    .filter((p) => !p.includes('/'))
    .flatMap((p) => [`**/${p}`, `**/${p}/**`])
}

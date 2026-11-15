import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { and, type QuerySpec } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import { closeQuery, dateBuckets, idsOf, openQuery, windowOf } from '../src/core/query'
import { compileRule } from '../src/core/rules-sql'
import { detect } from '../src/core/dupes/detect'
import { membership, expandedStacks } from '../src/core/stacks/store'
import { collapseStacks } from '../src/core/stacks/collapse'
import { handlers as memories } from '../src/core/features/memories'
import { createSyntheticCatalog, dupRows } from './synthetic'

/**
 * `pnpm bench`: builds a synthetic catalog (default 100k photos, `BENCH_PHOTOS` overrides) in a temporary file with
 * the production pragmas and times the Core paths the UI waits on. Reports p50/p95/max per case and process RSS.
 * `BENCH_ITER` sets the timed runs per case (default 15; heavy cases run a third as often, at least 3).
 */

const PHOTOS = Number(process.env.BENCH_PHOTOS ?? 100_000)
const ITER = Number(process.env.BENCH_ITER ?? 15)
const MB = 1024 * 1024

interface Row {
  name: string
  runs: number
  p50: number
  p95: number
  max: number
  result: string
}

const rows: Row[] = []
let rssPeak = 0
const dir = mkdtempSync(join(tmpdir(), 'ck-bench-'))

/** Nearest-rank percentile of ascending samples. */
const pct = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]

/** Two untimed warm-up runs, then `runs` timed ones; `fn` returns a short description of its result. */
async function measure(name: string, fn: () => string | Promise<string>, runs = ITER): Promise<void> {
  let result = ''
  for (let i = 0; i < 2; i++) result = await fn()
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    result = await fn()
    times.push(performance.now() - t)
    rssPeak = Math.max(rssPeak, process.memoryUsage.rss())
  }
  times.sort((a, b) => a - b)
  rows.push({ name, runs, p50: pct(times, 0.5), p95: pct(times, 0.95), max: times[times.length - 1], result })
}

const signal = new AbortController().signal

/** query.open as the grid issues it; returns the tile count. */
async function open(spec: QuerySpec): Promise<string> {
  const r = await openQuery(spec, signal)
  closeQuery(r.queryId)
  return `${r.total} tiles`
}

afterAll(() => rmSync(dir, { recursive: true, force: true }))

it(`synthetic catalog benchmark (${PHOTOS} photos)`, async () => {
  const rss0 = process.memoryUsage.rss()
  const t0 = performance.now()
  const file = join(dir, 'catalog.sqlite')
  const cat = createSyntheticCatalog(file, { photos: PHOTOS })
  const genMs = performance.now() - t0
  cat.db.pragma('wal_checkpoint(TRUNCATE)')
  const dbBytes = statSync(file).size
  const rssGen = process.memoryUsage.rss()
  const heavy = Math.max(3, Math.round(ITER / 3))
  const ALL = { kind: 'builtin', key: 'all' } as const
  const [minLat, minLon, maxLat, maxLon] = cat.bbox

  await measure('query.open All (stacks collapsed)', () => open({ source: ALL }), heavy)
  await measure('query.open All (no collapse)', () => open({ source: ALL, collapseStacks: false }), heavy)
  await measure('query.open folder (year, recursive)', () => open({ source: { kind: 'folder', id: cat.yearFolderId, recursive: true } }))
  await measure('query.open rating >= 4', () => open({ source: ALL, rules: { field: 'rating', cmp: '>=', value: 4 } }))
  await measure('query.open tag (top-level, descendants)', () => open({ source: { kind: 'tag', id: cat.topTagId } }))
  await measure('query.open person (most photos)', () => open({ source: { kind: 'person', id: cat.topPersonId } }))
  await measure(`query.open text "${cat.word}"`, () => open({ source: ALL, text: cat.word }))
  await measure('query.open smart album (rating >= 3 and GPS)', () => open({ source: { kind: 'smart', id: cat.smartId } }))
  await measure('query.open bbox (Europe)', () => open({ source: { kind: 'bbox', minLat, minLon, maxLat, maxLon } }))
  await measure('query.open search syntax (mixed)', () => open({ source: ALL, text: 'rating:>=2 year:2023 has:gps -tag:work beach' }))

  const all = await openQuery({ source: ALL, collapseStacks: false }, signal)
  // Timings are only meaningful if the grid really holds every visible photo.
  expect(all.total).toBe(cat.db.prepare('SELECT count(*) FROM photos WHERE hidden = 0').pluck().get())
  let pos = 0
  await measure(
    'query.window (200 tiles, random offset)',
    () => {
      pos = (pos + 7919 * 200) % Math.max(1, all.total - 200)
      return `${windowOf(all.queryId, pos, 200).length} tiles`
    },
    ITER * 4
  )
  await measure('query.dateBuckets day', () => `${dateBuckets(all.queryId, 'day').length} buckets`)
  await measure('query.dateBuckets month', () => `${dateBuckets(all.queryId, 'month').length} buckets`)

  const syntax = 'rating:>=4 tag:vacation person:"Anna Albrecht" year:2025 camera:"X-T5" -tag:work label:red is:fav has:gps beach "golden hour"'
  await measure(
    'search syntax parse + compile (×100)',
    () => {
      let n = 0
      for (let i = 0; i < 100; i++) {
        const p = parseSearch(syntax)
        n += compileRule(and(...p.rules, { field: 'text', cmp: 'has', value: p.text })).params.length
      }
      return `${n / 100} params`
    },
    ITER * 2
  )
  // MATCH expression exactly as the text rule builds it (quoted, prefix-matched tokens).
  const fts = cat.db.prepare('SELECT rowid FROM photos_fts WHERE photos_fts MATCH ?').pluck()
  for (const text of ['beach sun', 'ber'])
    await measure(`FTS match "${text}"`, () => `${fts.all(...compileRule({ field: 'text', cmp: 'has', value: text }).params).length} rows`)
  await measure(
    'dupes scan (load + dHash detect)',
    () => {
      const groups = detect(dupRows(cat.db), { contentDistance: 6 })
      return `${groups.length} groups`
    },
    heavy
  )
  await measure('memories.home', async () => {
    const home = await memories['memories.home']!({ today: '2026-05-12' }, { signal })
    return `${home.onThisDay.length} on-this-day, ${home.months.length} months, ${home.people.length} people`
  })
  const base = idsOf(all.queryId)
  const m = membership()
  await measure('stacks collapse (All, pure)', () => {
    const r = collapseStacks(base, (id) => m.get(id), { collapse: true, expanded: expandedStacks })
    return `${r.order.length} tiles, ${r.heads.size} stacks`
  })
  closeQuery(all.queryId)

  const rssEnd = process.memoryUsage.rss()
  const fmt = (n: number) => n.toFixed(2).padStart(9)
  const w = Math.max(...rows.map((r) => r.name.length))
  const lines = [
    `Synthetic catalog | photos ${cat.counts.photos} | build ${(genMs / 1000).toFixed(1)} s | file ${(dbBytes / MB).toFixed(1)} MB`,
    `Counts | ${Object.entries(cat.counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(' | ')}`,
    '',
    `${'case'.padEnd(w)} | runs |    p50 ms |    p95 ms |    max ms | result`,
    `${'-'.repeat(w)} | ---- | --------- | --------- | --------- | ------`,
    ...rows.map((r) => `${r.name.padEnd(w)} | ${String(r.runs).padStart(4)} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.max)} | ${r.result}`),
    '',
    `RSS MB | start ${(rss0 / MB).toFixed(0)} | after build ${(rssGen / MB).toFixed(0)} | peak during cases ${(rssPeak / MB).toFixed(0)} | end ${(rssEnd / MB).toFixed(0)}`
  ]
  // The benchmark report is this file's output.
  // oxlint-disable-next-line no-console
  console.log(lines.join('\n'))
  cat.db.close()
})

/** Timing helpers shared by the benchmark files: warm-up, percentiles and one aligned table per file. */

export interface Row {
  name: string
  runs: number
  p50: number
  p95: number
  max: number
  result: string
}

/** Nearest-rank percentile of ascending samples. */
const pct = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]

/** `warmup` untimed runs, then `runs` timed ones; `fn` returns a short description of its result. */
export async function time(name: string, fn: () => string | Promise<string>, runs: number, warmup = 2): Promise<Row> {
  let result = ''
  for (let i = 0; i < warmup; i++) result = await fn()
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    result = await fn()
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return { name, runs, p50: pct(times, 0.5), p95: pct(times, 0.95), max: times[times.length - 1], result }
}

export function table(rows: Row[]): string {
  const fmt = (n: number) => n.toFixed(2).padStart(9)
  const w = Math.max(...rows.map((r) => r.name.length))
  return [
    `${'case'.padEnd(w)} | runs |    p50 ms |    p95 ms |    max ms | result`,
    `${'-'.repeat(w)} | ---- | --------- | --------- | --------- | ------`,
    ...rows.map((r) => `${r.name.padEnd(w)} | ${String(r.runs).padStart(4)} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.max)} | ${r.result}`)
  ].join('\n')
}

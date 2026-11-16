/** Display formatting helpers (locale-aware, tabular). */

export const fmtCount = (n: number) => n.toLocaleString()

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

/** taken_local is wall-clock time stored as if UTC. */
export function fmtTaken(ms: number | null | undefined, withTime = true): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleString(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
  })
}

/** Time-zone offset in minutes east of UTC → `UTC+05:30` / `UTC−03:00` / `UTC`. */
export function fmtOffset(min: number): string {
  if (min === 0) return 'UTC'
  const a = Math.abs(min)
  return `UTC${min < 0 ? '−' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
}

export function fmtDuration(ms: number | null | undefined): string {
  if (!ms) return ''
  const s = Math.round(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

export function fmtExposure(s: number | null | undefined): string {
  if (!s) return '—'
  return s >= 1 ? `${s}s` : `1/${Math.round(1 / s)}s`
}

export function fmtEta(sec: number | null): string {
  if (sec === null) return ''
  if (sec < 60) return `~${sec}s`
  if (sec < 3600) return `~${Math.round(sec / 60)} min`
  return `~${(sec / 3600).toFixed(1)} h`
}

export const monthName = (key: string) => {
  const [y, m] = key.split('-').map(Number)
  if (!m) return String(y)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** Display formatting helpers (locale-aware, tabular). */
import { getLocale, t } from '@shared/i18n'

const num = (n: number, digits: number) => n.toLocaleString(getLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** Last part of a file or folder path; a Windows path (`C:\…`, `\\server\…`) is also split at `\`. */
export const baseName = (path: string): string =>
  path
    .split(/^([a-z]:|\\\\)/i.test(path) ? /[\\/]/ : '/')
    .filter(Boolean)
    .pop() ?? path

export const fmtCount = (n: number) => n.toLocaleString(getLocale())

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 1e9) return t('format.bytes.gb', { n: num(n / 1e9, 2) })
  if (n >= 1e6) return t('format.bytes.mb', { n: num(n / 1e6, 1) })
  if (n >= 1e3) return t('format.bytes.kb', { n: num(n / 1e3, 0) })
  return t('format.bytes.b', { n: String(n) })
}

/** Every tile and list row shows a date, and creating a formatter takes about 60 times as long as using one. */
const takenFormats = new Map<string, Intl.DateTimeFormat>()

/** taken_local is wall-clock time stored as if UTC. */
export function fmtTaken(ms: number | null | undefined, withTime = true): string {
  if (!ms) return '—'
  const key = `${getLocale()} ${withTime}`
  let f = takenFormats.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(getLocale(), {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
    })
    takenFormats.set(key, f)
  }
  return f.format(ms)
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
  return s >= 1 ? t('format.exposure.seconds', { n: s.toLocaleString(getLocale()) }) : t('format.exposure.fraction', { n: String(Math.round(1 / s)) })
}

export function fmtEta(sec: number | null): string {
  if (sec === null) return ''
  if (sec < 60) return t('format.eta.seconds', { n: String(sec) })
  if (sec < 3600) return t('format.eta.minutes', { n: String(Math.round(sec / 60)) })
  return t('format.eta.hours', { n: num(sec / 3600, 1) })
}

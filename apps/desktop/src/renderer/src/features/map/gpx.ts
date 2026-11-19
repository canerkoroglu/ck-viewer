import { getLocale } from '@shared/i18n'
import { fmtOffset, fmtTaken } from '../../lib/format'

/** Geotag-from-GPX helpers (GEO-09): camera clock offset entry, time-zone choices and times shown in a zone. */

/** `+1:02:03`, `-0:05`, `90` (seconds), `−2:00:00` → seconds; null when not a clock offset. Two parts = minutes:seconds. */
export function parseClockOffset(text: string): number | null {
  const m = /^([+\-−])?\s*(\d{1,3})(?::(\d{1,2}))?(?::(\d{1,2}))?$/.exec(text.trim())
  if (!m) return null
  const sign = m[1] && m[1] !== '+' ? -1 : 1
  const parts = [m[2], m[3], m[4]].filter((p): p is string => p !== undefined).map(Number)
  if (parts.slice(1).some((p) => p > 59)) return null
  const [h, mi, s] = parts.length === 3 ? parts : parts.length === 2 ? [0, ...parts] : [0, 0, parts[0]]
  const sec = h * 3600 + mi * 60 + s
  return sec > 604800 ? null : sign * sec
}

/** Seconds → `+h:mm:ss` / `−h:mm:ss` (`0:00:00` for none). */
export function formatClockOffset(sec: number): string {
  const a = Math.abs(sec)
  const body = `${Math.floor(a / 3600)}:${String(Math.floor((a % 3600) / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
  return sec === 0 ? body : `${sec < 0 ? '−' : '+'}${body}`
}

/** Minutes east of UTC of a fixed-offset zone (`UTC`, `UTC+05:30`, `UTC−03:00`); null for an IANA name. */
export function fixedOffsetMin(zone: string): number | null {
  const m = /^UTC(?:([+\-−])(\d{2}):(\d{2}))?$/.exec(zone)
  if (!m) return null
  return m[1] ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3])) : 0
}

/** Fixed UTC offsets offered besides IANA zones: whole and half hours from −12 to +14, plus the 45-minute ones. */
export function fixedZones(): string[] {
  const mins = new Set<number>([345, 525, 765, -570])
  for (let m = -720; m <= 840; m += 30) mins.add(m)
  return [...mins].sort((a, b) => a - b).map(fmtOffset)
}

/** This Mac's IANA time zone. */
export const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/** IANA zones known to the runtime (empty when unsupported). */
export function ianaZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

/** A UTC instant shown as wall-clock time in `zone` (fixed offset or IANA name). */
export function fmtInZone(utc: number, zone: string): string {
  const off = fixedOffsetMin(zone)
  if (off !== null) return fmtTaken(utc + off * 60000)
  try {
    return new Date(utc).toLocaleString(getLocale(), { timeZone: zone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return fmtTaken(utc)
  }
}

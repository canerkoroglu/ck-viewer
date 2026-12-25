import { execFile } from 'node:child_process'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

/**
 * Volumes (no Electron imports; parsing is unit-tested in tests/catalogs.test.ts): which mounted volume holds a path,
 * its kind (internal / removable / network) and its file-system UUID, so a library folder or a catalog on an external
 * drive can be found again when the drive mounts at another path or on another Mac (DATABASE_DESIGN §5.1 `volumes`).
 * macOS asks `mount` and `diskutil`; elsewhere only the mount table (Linux) or nothing (Windows) is used.
 */

export type VolumeKind = 'internal' | 'removable' | 'network' | 'unknown'

export interface MountEntry {
  device: string
  mountPoint: string
  fsType: string
}

export interface VolumeInfo {
  /** Where the volume is mounted (`/` for the startup disk's firmlinked Data volume). */
  mountPoint: string
  /** File-system UUID (DiskArbitration VolumeUUID on macOS); null when unknown (network shares, other systems). */
  uuid: string | null
  label: string
  kind: VolumeKind
  fsType: string
}

/** File systems that live on another machine: SQLite's locking is unreliable there (README: keep the catalog local). */
const NETWORK_FS = new Set(['smbfs', 'afpfs', 'nfs', 'nfs4', 'webdav', 'cifs', 'smb3', 'ftp', '9p', 'davfs', 'fuse.sshfs', 'sshfs', 'macfuse', 'osxfuse'])

export const isNetworkFs = (fsType: string): boolean => NETWORK_FS.has(fsType.toLowerCase())

/** Paths handed over as UNC names (Windows shares, `//server/share`) are network locations whatever the mount table says. */
export const isUncPath = (p: string): boolean => p.startsWith('//') || p.startsWith('\\\\')

/**
 * `mount` output. macOS: `<device> on <mount point> (<fstype>, flag, …)`; Linux: `<device> on <mount point> type
 * <fstype> (flags)`. Mount points may contain spaces.
 */
export function parseMountTable(text: string): MountEntry[] {
  const out: MountEntry[] = []
  for (const line of text.split('\n')) {
    const linux = /^(.+?) on (.+) type (\S+) \(.*\)$/.exec(line)
    if (linux) {
      out.push({ device: linux[1], mountPoint: linux[2], fsType: linux[3] })
      continue
    }
    const mac = /^(.+?) on (.+) \(([^,()]+)(?:,[^()]*)?\)$/.exec(line)
    if (mac) out.push({ device: mac[1], mountPoint: mac[2], fsType: mac[3].trim() })
  }
  return out
}

/**
 * True when `path` is `base` or inside it (both absolute). Compare folders with this or `relInside`, never with
 * `startsWith(base + '/')`: Windows paths use `\` and ignore case.
 */
export function isInside(base: string, path: string): boolean {
  const rel = relative(base, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/** The mount holding `path` (longest mount point that contains it). */
export function mountOf(path: string, mounts: readonly MountEntry[]): MountEntry | null {
  let best: MountEntry | null = null
  for (const m of mounts) if (isInside(m.mountPoint, path) && (!best || m.mountPoint.length > best.mountPoint.length)) best = m
  return best
}

/** `path` relative to `base` with `/` separators ('' for the base itself); null when `path` is not inside `base`. */
export function relInside(base: string, path: string): string | null {
  if (!isInside(base, path)) return null
  return relative(base, path).split(sep).join('/')
}

/** Relative path from `from` to `to` with `/` separators (may climb with `..`). */
export const relPosix = (from: string, to: string): string => relative(from, to).split(sep).join('/')

/** Joins a stored `/`-separated relative path onto a base folder. */
export const joinRel = (base: string, rel: string): string => (rel ? resolve(base, ...rel.split('/')) : resolve(base))

type PlistValue = string | boolean | number

/** Top-level scalar keys of a `diskutil info -plist` dictionary (first occurrence wins; nested dicts are not needed). */
export function parseDiskutilPlist(xml: string): Record<string, PlistValue> {
  const out: Record<string, PlistValue> = {}
  const re = /<key>([^<]+)<\/key>\s*(?:<string>([^<]*)<\/string>|<(true|false)\/>|<integer>(-?\d+)<\/integer>|<string\/>)/g
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const key = m[1]
    if (key in out) continue
    if (m[2] !== undefined) out[key] = unescape(m[2])
    else if (m[3]) out[key] = m[3] === 'true'
    else if (m[4] !== undefined) out[key] = Number(m[4])
    else out[key] = ''
  }
  return out
}

/** Volume kind from the file-system type and `diskutil` facts (Internal / Removable / Ejectable). */
export function volumeKind(fsType: string, info: Record<string, PlistValue> | null): VolumeKind {
  if (isNetworkFs(fsType)) return 'network'
  if (!info) return 'unknown'
  const external = info.RemovableMediaOrExternalDevice === true || info.Removable === true || info.RemovableMedia === true || info.Ejectable === true
  if (info.Internal === false || external) return 'removable'
  if (info.Internal === true) return 'internal'
  return 'unknown'
}

const run = promisify(execFile)
const TIMEOUT_MS = 5000

export async function readMountTable(): Promise<MountEntry[]> {
  if (process.platform === 'win32') return []
  try {
    const { stdout } = await run('/sbin/mount', [], { timeout: TIMEOUT_MS })
    return parseMountTable(stdout)
  } catch {
    try {
      // Linux keeps `mount` in /bin.
      const { stdout } = await run('mount', [], { timeout: TIMEOUT_MS })
      return parseMountTable(stdout)
    } catch {
      return []
    }
  }
}

async function diskutilInfo(target: string): Promise<Record<string, PlistValue> | null> {
  if (process.platform !== 'darwin') return null
  try {
    const { stdout } = await run('/usr/sbin/diskutil', ['info', '-plist', target], { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 })
    return parseDiskutilPlist(stdout)
  } catch {
    // Not a disk (network share, disk image detached meanwhile) or diskutil unavailable.
    return null
  }
}

/** The startup disk's user data lives on the Data volume, firmlinked under `/`. */
const DATA_VOLUME = '/System/Volumes/Data'

/** diskutil facts per mounted device (a volume mounted again gets a fresh entry: the key includes the device). */
const infoCache = new Map<string, { at: number; info: Record<string, PlistValue> | null }>()
const CACHE_MS = 10 * 60_000

async function cachedInfo(m: MountEntry, target: string): Promise<Record<string, PlistValue> | null> {
  const key = `${m.device}\u0000${m.mountPoint}`
  const hit = infoCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info
  const info = await diskutilInfo(target)
  infoCache.set(key, { at: Date.now(), info })
  return info
}

/** Volume holding `path`, or null when the mount table is unavailable. */
export async function volumeForPath(path: string, mounts?: MountEntry[]): Promise<VolumeInfo | null> {
  if (isUncPath(path)) return { mountPoint: path, uuid: null, label: basename(path), kind: 'network', fsType: 'smbfs' }
  const table = mounts ?? (await readMountTable())
  const m = mountOf(resolve(path), table)
  if (!m) return null
  if (isNetworkFs(m.fsType)) return { mountPoint: m.mountPoint, uuid: null, label: basename(m.mountPoint) || m.mountPoint, kind: 'network', fsType: m.fsType }
  const data = m.mountPoint === '/' && process.platform === 'darwin' ? table.find((x) => x.mountPoint === DATA_VOLUME) : undefined
  const info = data ? await cachedInfo(data, DATA_VOLUME) : await cachedInfo(m, m.mountPoint)
  const uuid = typeof info?.VolumeUUID === 'string' && info.VolumeUUID ? info.VolumeUUID : null
  const label = typeof info?.VolumeName === 'string' && info.VolumeName ? info.VolumeName : basename(m.mountPoint) || m.mountPoint
  return { mountPoint: m.mountPoint, uuid, label, kind: volumeKind(m.fsType, info), fsType: m.fsType }
}

/**
 * Where the volume with this UUID is mounted now (null when it isn't). Only volumes in the current mount table are
 * asked, through the per-device cache, so a periodic check costs one `mount` call unless a new volume appeared.
 */
export async function mountForUuid(uuid: string, mounts?: MountEntry[]): Promise<string | null> {
  const table = mounts ?? (await readMountTable())
  for (const m of table) {
    if (isNetworkFs(m.fsType) || !m.device.startsWith('/dev/')) continue
    // System-internal mounts (OS volumes, simulator runtimes, app wrappers) never hold library folders.
    if (m.mountPoint !== DATA_VOLUME && /^\/(System|Library|private|dev)(\/|$)/.test(m.mountPoint)) continue
    const info = await cachedInfo(m, m.mountPoint)
    if (info?.VolumeUUID === uuid) return m.mountPoint === DATA_VOLUME ? '/' : m.mountPoint
  }
  return null
}

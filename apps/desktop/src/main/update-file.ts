import { dirname, resolve } from 'node:path'
import type { UpdateSupport } from '@shared/native'

/**
 * Pure half of "Install Update from File…" (SYS-07, macOS only; the flow is in updater.ts, unit-tested in
 * tests/main-updater.test.ts): version comparison, parsers for codesign / spctl / plutil / hdiutil output, the
 * confirmation text and the detached helper script that swaps the bundles after the app quits.
 */

export const APP_BUNDLE_NAME = 'CK Viewer.app'

/** Whether the item is offered at all (null: not on this platform — Windows updates come from the Microsoft Store). */
export function updateSupport(platform: string, packaged: boolean): UpdateSupport | null {
  if (platform !== 'darwin') return null
  return {
    disabled: packaged ? null : 'Available in the installed app only: this is a development build (not packaged), so there is no app bundle to replace.'
  }
}

// ── Versions ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface SemVer {
  core: [number, number, number]
  pre: string[]
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

function parseVersion(v: string): SemVer | null {
  const m = SEMVER.exec(v.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0)

/** Semver order of `a` against `b` (-1 older, 0 equal, 1 newer; build metadata ignored); null when either is not semver. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return sign(x.core[i] - y.core[i])
  // A pre-release sorts before its release; otherwise identifier by identifier.
  if (!x.pre.length || !y.pre.length) return sign(y.pre.length - x.pre.length)
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return sign(Number(p) - Number(q))
    if (pn !== qn) return pn ? -1 : 1 // numeric identifiers sort before alphanumeric ones
    return p < q ? -1 : 1
  }
  return sign(x.pre.length - y.pre.length)
}

// ── Tool output parsers ───────────────────────────────────────────────────────────────────────────────────────────

export interface SignatureInfo {
  /** Signing identifier (normally the bundle id). */
  identifier: string | null
  /** Apple Developer Team ID; null for ad-hoc / unsigned code. */
  teamId: string | null
  /** Certificate chain, leaf first (`Developer ID Application: Name (TEAMID)`, …). */
  authorities: string[]
  adhoc: boolean
}

const TEAM_ID = /^[A-Z0-9]{10}$/

/** `codesign -dv --verbose=4 <app>` output (codesign prints it on stderr). */
export function parseCodesignDetails(out: string): SignatureInfo {
  const info: SignatureInfo = { identifier: null, teamId: null, authorities: [], adhoc: false }
  for (const line of out.split('\n')) {
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (key === 'Identifier') info.identifier = value
    else if (key === 'TeamIdentifier') info.teamId = TEAM_ID.test(value) ? value : null
    else if (key === 'Authority') info.authorities.push(value)
    else if (key === 'Signature' && value === 'adhoc') info.adhoc = true
    else if (key === 'CodeDirectory v' && /flags=0x[0-9a-f]+\([^)]*\badhoc\b/.test(value)) info.adhoc = true
  }
  if (info.adhoc) info.teamId = null
  return info
}

/** Code requirement for `codesign --verify -R`: an Apple-issued certificate of this team (Team IDs are validated first). */
export function teamRequirement(teamId: string): string {
  if (!TEAM_ID.test(teamId)) throw new Error(`invalid team id: ${teamId}`)
  return `=anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`
}

/** `spctl --assess --type execute --verbose=4 <app>` (stderr + exit code) → verdict and a readable reason. */
export function parseSpctl(out: string, exitCode: number): { accepted: boolean; source: string | null; reason: string } {
  const source = /^source=(.+)$/m.exec(out)?.[1]?.trim() ?? null
  const accepted = exitCode === 0 && /: accepted\s*$/m.test(out)
  if (accepted) return { accepted, source, reason: source ?? 'accepted' }
  const known: Record<string, string> = {
    'Unnotarized Developer ID': 'it is signed with a Developer ID but not notarized by Apple',
    'no usable signature': 'it has no usable code signature',
    'Apple Development': 'it is signed for development only, not with a Developer ID',
    Insufficient: 'its signature is not trusted'
  }
  const lastLine = out
    .trim()
    .split('\n')
    .filter((l) => l.trim())
    .pop()
  return { accepted, source, reason: (source && known[source]) ?? (source ? `rejected (${source})` : (lastLine ?? `rejected (exit ${exitCode})`)) }
}

const decodeXml = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
    if (e[0] !== '#') return named[e.toLowerCase()]
    return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  })

/** Top-level string values of an XML property list (`plutil -convert xml1 -o - Info.plist`); nested dicts are skipped. */
export function plistStrings(xml: string): Record<string, string> {
  const out: Record<string, string> = {}
  const token = /<(\/?)(dict|array|key|string)>([\s\S]*?)(?=<)|<(dict|array)\/>/g
  let depth = 0
  let key: string | null = null
  for (let m = token.exec(xml); m; m = token.exec(xml)) {
    if (m[4]) {
      key = null // empty container value
      continue
    }
    const [, close, tag, text] = m
    if (tag === 'dict' || tag === 'array') {
      depth += close ? -1 : 1
      if (!close) key = null
    } else if (!close && depth === 1 && tag === 'key') key = decodeXml(text)
    else if (!close && depth === 1 && tag === 'string' && key !== null) {
      out[key] = decodeXml(text)
      key = null
    } else if (!close && depth === 1) key = null
  }
  return out
}

/** Mount points from `hdiutil attach -plist` output. */
export function parseMountPoints(xml: string): string[] {
  return [...xml.matchAll(/<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => decodeXml(m[1]))
}

/** The one `CK Viewer.app` at the top of a mounted DMG / extracted ZIP; throws a user-facing reason otherwise. */
export function findAppBundle(entries: readonly { name: string; isDir: boolean }[]): string {
  const apps = entries.filter((e) => e.isDir && e.name.endsWith('.app')).map((e) => e.name)
  if (apps.length === 1 && apps[0] === APP_BUNDLE_NAME) return apps[0]
  if (!apps.length) throw new Error(`The file contains no app. Choose the “${APP_BUNDLE_NAME}” .dmg or .zip file you downloaded.`)
  if (apps.length > 1) throw new Error(`The file contains ${apps.length} apps (${apps.join(', ')}); expected only “${APP_BUNDLE_NAME}”.`)
  throw new Error(`The file contains “${apps[0]}”, not “${APP_BUNDLE_NAME}”.`)
}

/** `…/CK Viewer.app` for the running executable (`…/CK Viewer.app/Contents/MacOS/CK Viewer`); null when not in a bundle. */
export function bundleOfExe(exe: string): string | null {
  const macos = dirname(exe)
  const contents = dirname(macos)
  const bundle = dirname(contents)
  return macos.endsWith('/Contents/MacOS') && bundle.endsWith('.app') ? resolve(bundle) : null
}

// ── Confirmation ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface UpdatePrompt {
  type: 'question' | 'warning'
  message: string
  detail: string
  buttons: string[]
  /** Index of the button that installs. */
  installId: number
  defaultId: number
  cancelId: number
}

/** Confirm text for `current → next`: Install for newer, Reinstall for equal, an explicit Downgrade for older. */
export function updatePrompt(o: { current: string; next: string; order: -1 | 0 | 1; signer: string; gatekeeper: string; bundle: string }): UpdatePrompt {
  const how = `CK Viewer quits, replaces “${o.bundle}” with version ${o.next} (the current app goes to the Trash) and opens again. Your library and settings are kept.`
  const signed = `Signed by ${o.signer}\nGatekeeper: ${o.gatekeeper}`
  if (o.order > 0)
    return {
      type: 'question',
      message: `Update CK Viewer from ${o.current} to ${o.next}?`,
      detail: `${signed}\n\n${how}`,
      buttons: ['Install Update', 'Cancel'],
      installId: 0,
      defaultId: 0,
      cancelId: 1
    }
  if (o.order === 0)
    return {
      type: 'question',
      message: `This file contains CK Viewer ${o.next}, the version you are running. Reinstall it?`,
      detail: `${signed}\n\n${how}`,
      buttons: ['Reinstall', 'Cancel'],
      installId: 0,
      defaultId: 1,
      cancelId: 1
    }
  return {
    type: 'warning',
    message: `This file contains an older version: CK Viewer ${o.next} (you are running ${o.current}). Downgrade?`,
    detail: `${signed}\n\nAn older version may not be able to open a library that a newer version has already upgraded. ${how}`,
    buttons: ['Cancel', `Downgrade to ${o.next}`],
    installId: 1,
    defaultId: 0,
    cancelId: 0
  }
}

// ── Helper script ─────────────────────────────────────────────────────────────────────────────────────────────────

/** POSIX single-quoted shell word (safe for any path: spaces, quotes, `$`, newlines). */
export const shq = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`

export interface HelperPlan {
  /** Main process pid to wait for. */
  pid: number
  /** Installed bundle (replaced in place). */
  app: string
  /** Verified copy of the new bundle, on the same volume as `app`. */
  staged: string
  /** Folder holding `staged` (removed when done or on failure). */
  stagingDir: string
  /** Unique path in the Trash for the old bundle. */
  trashPath: string
  /** One line for the next launch: `ok <version>` or `failed: <reason>`. */
  statusFile: string
  logFile: string
  version: string
  /** Relaunch command (tests replace it). */
  opener?: string
  /** Seconds to wait for the app to quit before giving up. */
  waitSeconds?: number
}

/**
 * Shell script run detached after the app quits: wait for `pid` to exit, move the old bundle to the Trash, move the new
 * one into its place, relaunch. Any failure puts the old bundle back (when it was moved), removes the staged copy,
 * records the reason in `statusFile` and reopens the installed app. Quarantine is left as is (notarized builds).
 */
export function helperScript(p: HelperPlan): string {
  const open = shq(p.opener ?? '/usr/bin/open')
  const trashDir = dirname(p.trashPath)
  const ticks = Math.max(1, Math.round((p.waitSeconds ?? 120) * 5))
  return `#!/bin/sh
# CK Viewer update helper (SYS-07), written by the app before it quit; removes itself when done.
pid=${p.pid}
app=${shq(p.app)}
staged=${shq(p.staged)}
staging=${shq(p.stagingDir)}
trash=${shq(p.trashPath)}
status=${shq(p.statusFile)}
exec >>${shq(p.logFile)} 2>&1
say() { echo "$(/bin/date '+%Y-%m-%dT%H:%M:%S') update-helper: $*"; }
fail() { say "failed: $1"; printf '%s\\n' "failed: $1" > "$status"; /bin/rm -rf "$staging"; /bin/rm -f "$0"; }
say "waiting for CK Viewer (pid $pid) to quit"
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt ${ticks} ]; then fail "CK Viewer did not quit, so the update was not installed."; exit 1; fi
  /bin/sleep 0.2
done
/bin/mkdir -p ${shq(trashDir)}
if ! /bin/mv "$app" "$trash"; then
  fail "The current app could not be moved to the Trash, so the update was not installed."
  ${open} "$app"; exit 1
fi
if ! /bin/mv "$staged" "$app"; then
  if /bin/mv "$trash" "$app"; then
    fail "The new version could not be moved into place; the installed version was kept."
    ${open} "$app"
  else
    fail "The new version could not be moved into place, and the previous app is in the Trash as $trash: put it back from the Trash."
  fi
  exit 1
fi
/bin/rm -rf "$staging"
printf '%s\\n' ${shq(`ok ${p.version}`)} > "$status"
say ${shq(`installed ${p.version}; previous app moved to the Trash`)}
${open} "$app"
/bin/rm -f "$0"
`
}

/** Unique Trash name for the replaced bundle, e.g. `CK Viewer 0.1.0 (replaced 2026-11-17 093012).app`. */
export function trashName(version: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `CK Viewer ${version.replaceAll('/', '-')} (replaced ${stamp}).app`
}

import { app, dialog, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, constants, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import {
  APP_BUNDLE_NAME,
  bundleOfExe,
  compareVersions,
  findAppBundle,
  helperScript,
  parseCodesignDetails,
  parseMountPoints,
  parseSpctl,
  plistStrings,
  teamRequirement,
  trashName,
  updatePrompt,
  updateSupport
} from './update-file'
import { log } from '../node/log'

/**
 * "Install Update from File…" (SYS-07, macOS only): no update server and no automatic checks. The user picks a
 * downloaded .dmg/.zip; the app inside is verified against the running app (signature, Team ID, bundle id, version,
 * Gatekeeper) before anything is touched, copied next to the installed bundle, and a detached helper script swaps the
 * bundles once the app has quit (helper and parsers in update-file.ts). Every failure leaves the installed app as is.
 */

/** Failure with a message meant for the user (anything else is reported as unexpected). */
class UpdateError extends Error {}

const STATUS_FILE = 'update-status.txt'

interface Run {
  code: number
  out: string
}

/** Runs a system tool (no shell); `out` is stdout + stderr (codesign / spctl report on stderr). */
function run(cmd: string, args: string[], timeoutMs = 300_000): Promise<Run> {
  const { promise, resolve } = Promise.withResolvers<Run>()
  const child = execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
    const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0
    resolve({ code, out: `${stdout}${stderr}` })
  })
  child.stdin?.end() // hdiutil would otherwise wait for a password / licence answer
  return promise
}

const lastLines = (s: string, n = 4) => s.trim().split('\n').slice(-n).join('\n')

async function show(win: BrowserWindow | undefined, opts: MessageBoxOptions): Promise<number> {
  return (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response
}

const writable = (p: string) =>
  access(p, constants.W_OK).then(
    () => true,
    () => false
  )

interface RunningApp {
  bundle: string
  teamId: string
  bundleId: string
  version: string
}

async function readPlist(bundle: string): Promise<Record<string, string>> {
  const r = await run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', join(bundle, 'Contents/Info.plist')], 30_000)
  if (r.code !== 0) throw new UpdateError(`The app's Info.plist could not be read:\n${lastLines(r.out)}`)
  return plistStrings(r.out)
}

/** The installed bundle, checked for what replacing it needs: a Developer ID signature and a writable location. */
async function runningApp(): Promise<RunningApp> {
  const bundle = bundleOfExe(app.getPath('exe'))
  if (!bundle) throw new UpdateError('CK Viewer is not running from an app bundle.')
  if (bundle.includes('/AppTranslocation/'))
    throw new UpdateError(
      'macOS is running this copy of CK Viewer from a temporary, read-only location (App Translocation, used for apps opened straight from a download). Move CK Viewer to the Applications folder, open it from there and try again.'
    )
  if (!(await writable(dirname(bundle))) || !(await writable(bundle)))
    throw new UpdateError(
      `CK Viewer can't replace itself in “${dirname(bundle)}”: your user account can't write there (the folder may belong to an administrator, or be on a read-only disk). Quit CK Viewer and drag the new version into that folder in the Finder instead (it asks for an administrator's password when needed).`
    )
  const sig = parseCodesignDetails((await run('/usr/bin/codesign', ['-dv', '--verbose=4', bundle], 60_000)).out)
  if (!sig.teamId)
    throw new UpdateError(
      'This copy of CK Viewer is not signed with a Developer ID (it is an ad-hoc or unsigned build), so there is no developer identity to check an update against. Install the new version by dragging it to the Applications folder instead.'
    )
  const plist = await readPlist(bundle)
  if (!plist.CFBundleIdentifier) throw new UpdateError('The bundle identifier of this copy of CK Viewer could not be read.')
  return { bundle, teamId: sig.teamId, bundleId: plist.CFBundleIdentifier, version: app.getVersion() }
}

/** Opens the chosen file under `tmp` (DMG attached read-only, or ZIP extracted) and returns the app inside. */
async function openCandidate(file: string, tmp: string, mounts: string[]): Promise<string> {
  const ext = extname(file).toLowerCase()
  let roots: string[]
  if (ext === '.dmg') {
    const mnt = join(tmp, 'mnt')
    await mkdir(mnt)
    log.info('update: attaching disk image', { file })
    const r = await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountrandom', mnt, '-plist', file])
    if (r.code !== 0) throw new UpdateError(`The disk image could not be opened:\n${lastLines(r.out)}`)
    mounts.push(...parseMountPoints(r.out))
    if (!mounts.length) throw new UpdateError('The disk image has no volume that can be opened.')
    roots = [...mounts]
  } else if (ext === '.zip') {
    const out = join(tmp, 'zip')
    log.info('update: extracting archive', { file })
    const r = await run('/usr/bin/ditto', ['-x', '-k', file, out])
    if (r.code !== 0) throw new UpdateError(`The ZIP archive could not be extracted:\n${lastLines(r.out)}`)
    roots = [out]
  } else throw new UpdateError(`Choose the CK Viewer .dmg or .zip file you downloaded (not “${basename(file)}”).`)
  const entries: { name: string; isDir: boolean; root: string }[] = []
  for (const root of roots) for (const d of await readdir(root, { withFileTypes: true })) entries.push({ name: d.name, isDir: d.isDirectory(), root })
  try {
    const name = findAppBundle(entries)
    const hit = entries.find((e) => e.isDir && e.name === name)!
    return join(hit.root, name)
  } catch (err) {
    throw new UpdateError((err as Error).message)
  }
}

interface Verified {
  version: string
  order: -1 | 0 | 1
  signer: string
  gatekeeper: string
}

/** Every check before anything is touched: signature, Team ID (Apple-anchored), bundle id, version, Gatekeeper. */
async function verify(candidate: string, current: RunningApp): Promise<Verified> {
  log.info('update: verifying', { candidate })
  const deep = await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate])
  if (deep.code !== 0) throw new UpdateError(`The app in this file failed the code signature check (it may be damaged or modified):\n${lastLines(deep.out)}`)
  const sig = parseCodesignDetails((await run('/usr/bin/codesign', ['-dv', '--verbose=4', candidate], 60_000)).out)
  if (!sig.teamId) throw new UpdateError('The app in this file is not signed with a Developer ID.')
  if (sig.teamId !== current.teamId)
    throw new UpdateError(
      `The app in this file is signed by a different developer (Team ID ${sig.teamId}) than this copy of CK Viewer (Team ID ${current.teamId}).`
    )
  const anchored = await run('/usr/bin/codesign', ['--verify', '--strict', '-R', teamRequirement(current.teamId), candidate])
  if (anchored.code !== 0) throw new UpdateError(`The app in this file is not signed with an Apple-issued certificate of team ${current.teamId}.`)
  const plist = await readPlist(candidate)
  if (plist.CFBundleIdentifier !== current.bundleId)
    throw new UpdateError(`The file contains a different app (${plist.CFBundleIdentifier ?? 'no bundle identifier'}), not CK Viewer (${current.bundleId}).`)
  const version = plist.CFBundleShortVersionString ?? ''
  const order = compareVersions(version, current.version)
  if (order === null) throw new UpdateError(`The version of the app in this file (“${version}”) could not be read.`)
  const gk = await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', candidate], 120_000)
  const verdict = parseSpctl(gk.out, gk.code)
  if (!verdict.accepted) throw new UpdateError(`macOS Gatekeeper rejects the app in this file: ${verdict.reason}.`)
  log.info('update: verified', { version, current: current.version, team: sig.teamId, gatekeeper: verdict.source })
  return { version, order, signer: sig.authorities[0] ?? `Team ID ${sig.teamId}`, gatekeeper: verdict.reason }
}

/** Trash for `dir`: the user's (`~/.Trash`), or the volume's `.Trashes/<uid>` when the app lives on another volume. */
async function trashDirFor(dir: string): Promise<string> {
  const home = join(homedir(), '.Trash')
  const dev = (await stat(dir)).dev
  if (dev === (await stat(homedir())).dev) return home
  let root = dir
  while (dirname(root) !== root && (await stat(dirname(root))).dev === dev) root = dirname(root)
  const volumeTrash = join(root, '.Trashes', String(userInfo().uid))
  return (await writable(volumeTrash)) ? volumeTrash : home // mv copies across volumes when it has to
}

let busy = false

/** Menu / Settings › About entry point. All outcomes are reported with native dialogs. */
export async function installUpdateFromFile(win?: BrowserWindow): Promise<void> {
  const support = updateSupport(process.platform, app.isPackaged)
  if (!support || busy) return
  if (support.disabled) {
    await show(win, { type: 'info', message: 'Install Update from File is not available', detail: support.disabled })
    return
  }
  busy = true
  let tmp: string | null = null
  const mounts: string[] = []
  let staging: string | null = null
  const cleanUp = async () => {
    for (const m of mounts.splice(0)) {
      const r = await run('/usr/bin/hdiutil', ['detach', m], 60_000)
      if (r.code !== 0 && (await run('/usr/bin/hdiutil', ['detach', '-force', m], 60_000)).code !== 0)
        log.warn('update: could not detach disk image', { mount: m, out: lastLines(r.out) })
    }
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch((err: unknown) => log.warn('update: temp cleanup failed', { tmp, err: String(err) }))
    tmp = null
  }
  try {
    const current = await runningApp()
    const pickOpts: OpenDialogOptions = {
      title: 'Install CK Viewer Update from File',
      message: 'Choose the CK Viewer .dmg or .zip file you downloaded.',
      defaultPath: app.getPath('downloads'),
      filters: [{ name: 'CK Viewer update (.dmg, .zip)', extensions: ['dmg', 'zip'] }],
      properties: ['openFile']
    }
    const pick = win ? await dialog.showOpenDialog(win, pickOpts) : await dialog.showOpenDialog(pickOpts)
    const file = pick.filePaths[0]
    if (pick.canceled || !file) return
    log.info('update: file chosen', { file, current: current.version, bundle: current.bundle })
    tmp = await mkdtemp(join(tmpdir(), 'ck-update-'))
    const candidate = await openCandidate(file, tmp, mounts)
    const v = await verify(candidate, current)
    const prompt = updatePrompt({
      current: current.version,
      next: v.version,
      order: v.order,
      signer: v.signer,
      gatekeeper: v.gatekeeper,
      bundle: current.bundle
    })
    const choice = await show(win, {
      type: prompt.type,
      message: prompt.message,
      detail: prompt.detail,
      buttons: prompt.buttons,
      defaultId: prompt.defaultId,
      cancelId: prompt.cancelId
    })
    if (choice !== prompt.installId) {
      log.info('update: cancelled by the user', { version: v.version })
      return
    }

    // Stage next to the installed bundle (same volume: the helper only renames), then check the copy we will install.
    staging = join(dirname(current.bundle), `.ck-viewer-update-${randomUUID().slice(0, 8)}`)
    await mkdir(staging)
    const staged = join(staging, APP_BUNDLE_NAME)
    log.info('update: copying the new version', { staged })
    const copy = await run('/usr/bin/ditto', [candidate, staged])
    if (copy.code !== 0) throw new UpdateError(`The new version could not be copied next to the installed app:\n${lastLines(copy.out)}`)
    const recheck = await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', teamRequirement(current.teamId), staged])
    if (recheck.code !== 0) throw new UpdateError(`The copied app failed the code signature check:\n${lastLines(recheck.out)}`)
    await cleanUp()

    const userData = app.getPath('userData')
    const trashPath = join(await trashDirFor(dirname(current.bundle)), trashName(current.version, new Date()))
    const script = join(tmpdir(), `ck-update-helper-${randomUUID().slice(0, 8)}.sh`)
    await rm(join(userData, STATUS_FILE), { force: true })
    await writeFile(
      script,
      helperScript({
        pid: process.pid,
        app: current.bundle,
        staged,
        stagingDir: staging,
        trashPath,
        statusFile: join(userData, STATUS_FILE),
        logFile: join(userData, 'logs', 'update-helper.log'),
        version: v.version
      }),
      { mode: 0o700 }
    )
    const helper = spawn('/bin/sh', [script], {
      detached: true,
      stdio: 'ignore',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir() }
    })
    await once(helper, 'spawn')
    helper.unref()
    staging = null // the helper owns it now
    log.info('update: quitting to install', { from: current.version, to: v.version, trashPath })
    app.quit()
  } catch (err) {
    const expected = err instanceof UpdateError
    log.warn('update: not installed', { err: String(err), expected })
    await show(win, {
      type: 'warning',
      message: 'The update was not installed',
      detail: err instanceof UpdateError ? err.message : `Something unexpected went wrong: ${String(err)}\n\nThe installed app was not changed.`
    })
  } finally {
    await cleanUp()
    if (staging)
      await rm(staging, { recursive: true, force: true }).catch((err: unknown) => log.warn('update: staging cleanup failed', { staging, err: String(err) }))
    busy = false
  }
}

/** At launch: report what the update helper left behind (failures as a dialog), once. */
export async function reportUpdateResult(): Promise<void> {
  if (process.platform !== 'darwin') return
  const file = join(app.getPath('userData'), STATUS_FILE)
  const status = await readFile(file, 'utf8').catch(() => null)
  if (status === null) return
  await rm(file, { force: true })
  const line = status.trim()
  if (line.startsWith('failed: ')) {
    log.warn('update: helper failed', { status: line })
    await show(undefined, { type: 'warning', message: 'The update was not installed', detail: line.slice('failed: '.length) })
  } else log.info('update: installed', { status: line, version: app.getVersion() })
}

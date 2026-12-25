import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bundleOfExe,
  compareVersions,
  findAppBundle,
  helperScript,
  parseCodesignDetails,
  parseMountPoints,
  parseSpctl,
  plistStrings,
  shq,
  teamRequirement,
  trashName,
  updatePrompt,
  updateSupport,
  type HelperPlan
} from '../src/main/update-file'

// Real `codesign -dv --verbose=4` output of a `pnpm dist:mac` build (Developer ID, notarized) and of an ad-hoc build.
const DEVELOPER_ID = `Executable=/Volumes/CK Viewer/CK Viewer.app/Contents/MacOS/CK Viewer
Identifier=app.ckviewer.desktop
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=448 flags=0x10000(runtime) hashes=3+7 location=embedded
Hash type=sha256 size=32
CDHash=347d00b5f51c77d680900260db438285cddb98ca
Signature size=9066
Authority=Developer ID Application: Caner KÖROĞLU / ' ' * (88V446ZU9A)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=15 Nov 2026 at 20:10:46
Notarization Ticket=stapled
Info.plist entries=38
TeamIdentifier=88V446ZU9A
Runtime Version=26.5.0
Sealed Resources version=2 rules=13 files=447
Internal requirements count=1 size=180
`
const AD_HOC = `Executable=/Applications/CK Viewer.app/Contents/MacOS/CK Viewer
Identifier=Electron
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=392 flags=0x20002(adhoc,linker-signed) hashes=9+0 location=embedded
CDHash=b1c63b9cb460774b322e3ced2e803c05e24e1a40
Signature=adhoc
Info.plist=not bound
TeamIdentifier=not set
Sealed Resources=none
Internal requirements=none
`

const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>CK Viewer</string>
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Folder</string>
			<key>CFBundleIdentifier</key>
			<string>nested.should.be.ignored</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.folder</string>
			</array>
		</dict>
	</array>
	<key>CFBundleIdentifier</key>
	<string>app.ckviewer.desktop</string>
	<key>CFBundleName</key>
	<string>CK &amp; Viewer</string>
	<key>CFBundleShortVersionString</key>
	<string>0.2.0</string>
	<key>ElectronAsarIntegrity</key>
	<dict>
		<key>Resources/app.asar</key>
		<dict>
			<key>algorithm</key>
			<string>SHA256</string>
		</dict>
	</dict>
	<key>LSEnvironment</key>
	<dict/>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSPrincipalClass</key>
	<string>AtomApplication</string>
</dict>
</plist>
`

const HDIUTIL_ATTACH = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>system-entities</key>
	<array>
		<dict>
			<key>content-hint</key>
			<string>Apple_HFS</string>
			<key>dev-entry</key>
			<string>/dev/disk17s1</string>
			<key>mount-point</key>
			<string>/private/var/folders/lh/T/ck-update-x/mnt/dmg.mQ4fce</string>
			<key>volume-kind</key>
			<string>hfs</string>
		</dict>
		<dict>
			<key>content-hint</key>
			<string>GUID_partition_scheme</string>
			<key>dev-entry</key>
			<string>/dev/disk17</string>
		</dict>
	</array>
</dict>
</plist>
`

describe('updateSupport', () => {
  it('is macOS only and disabled with a reason when unpackaged', () => {
    expect(updateSupport('win32', true)).toBeNull()
    expect(updateSupport('linux', true)).toBeNull()
    expect(updateSupport('darwin', true)).toEqual({ disabled: null })
    expect(updateSupport('darwin', false)?.disabled).toMatch(/development build/)
  })
})

describe('compareVersions', () => {
  it('orders newer / equal / older', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBe(1)
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1) // numeric, not lexical
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1)
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('v0.1.0', '0.1.0+build.7')).toBe(0) // build metadata ignored
    expect(compareVersions('0.1.0', '0.2.0')).toBe(-1)
  })

  it('follows semver pre-release precedence', () => {
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBe(1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1)
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta')).toBe(-1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.11')).toBe(-1)
    expect(compareVersions('1.0.0-rc.1', '1.0.0-beta.11')).toBe(1)
  })

  it('returns null for non-semver input', () => {
    expect(compareVersions('', '0.1.0')).toBeNull()
    expect(compareVersions('0.1', '0.1.0')).toBeNull()
    expect(compareVersions('0.1.0', 'latest')).toBeNull()
  })
})

describe('codesign / spctl / plist / hdiutil parsing', () => {
  it('reads the Team ID, identifier and authorities of a Developer ID build', () => {
    expect(parseCodesignDetails(DEVELOPER_ID)).toEqual({
      identifier: 'app.ckviewer.desktop',
      teamId: '88V446ZU9A',
      authorities: ["Developer ID Application: Caner KÖROĞLU / ' ' * (88V446ZU9A)", 'Developer ID Certification Authority', 'Apple Root CA'],
      adhoc: false
    })
  })

  it('reports ad-hoc builds without a Team ID', () => {
    const sig = parseCodesignDetails(AD_HOC)
    expect(sig.adhoc).toBe(true)
    expect(sig.teamId).toBeNull()
    expect(sig.authorities).toEqual([])
    // An ad-hoc flag wins even if some other line looked like a team.
    expect(parseCodesignDetails(`CodeDirectory v=20400 size=392 flags=0x2(adhoc) hashes=9+0\nTeamIdentifier=88V446ZU9A`).teamId).toBeNull()
    expect(parseCodesignDetails('TeamIdentifier=bogus').teamId).toBeNull()
  })

  it('builds an Apple-anchored team requirement only for valid Team IDs', () => {
    expect(teamRequirement('88V446ZU9A')).toBe('=anchor apple generic and certificate leaf[subject.OU] = "88V446ZU9A"')
    expect(() => teamRequirement('88V446ZU9A" or true')).toThrow('invalid team id')
  })

  it('reads top-level plist strings only', () => {
    const p = plistStrings(INFO_PLIST)
    expect(p.CFBundleIdentifier).toBe('app.ckviewer.desktop')
    expect(p.CFBundleShortVersionString).toBe('0.2.0')
    expect(p.CFBundleName).toBe('CK & Viewer')
    expect(p.NSPrincipalClass).toBe('AtomApplication')
    expect(p.CFBundleTypeName).toBeUndefined()
    expect(p.algorithm).toBeUndefined()
  })

  it('reads mount points from hdiutil attach -plist', () => {
    expect(parseMountPoints(HDIUTIL_ATTACH)).toEqual(['/private/var/folders/lh/T/ck-update-x/mnt/dmg.mQ4fce'])
    expect(parseMountPoints('<plist><dict/></plist>')).toEqual([])
  })

  it('explains Gatekeeper verdicts', () => {
    expect(parseSpctl('/tmp/x/CK Viewer.app: accepted\nsource=Notarized Developer ID\n', 0)).toEqual({
      accepted: true,
      source: 'Notarized Developer ID',
      reason: 'Notarized Developer ID'
    })
    const unnotarized = parseSpctl('/tmp/x/CK Viewer.app: rejected\nsource=Unnotarized Developer ID\n', 3)
    expect(unnotarized.accepted).toBe(false)
    expect(unnotarized.reason).toMatch(/not notarized/)
    expect(parseSpctl('/tmp/copy.app: rejected\nsource=no usable signature\n', 3).reason).toMatch(/no usable code signature/)
    expect(parseSpctl('/tmp/x.app: code has no resources but signature indicates they must be present\n', 1)).toMatchObject({
      accepted: false,
      reason: '/tmp/x.app: code has no resources but signature indicates they must be present'
    })
  })
})

describe('bundles', () => {
  it('finds the single CK Viewer.app (DMG: Applications symlink and dotfiles alongside)', () => {
    const dmg = [
      { name: '.DS_Store', isDir: false },
      { name: '.background.tiff', isDir: false },
      { name: 'Applications', isDir: false },
      { name: 'CK Viewer.app', isDir: true }
    ]
    expect(findAppBundle(dmg)).toBe('CK Viewer.app')
    expect(() => findAppBundle([{ name: '__MACOSX', isDir: true }])).toThrow(/no app/)
    expect(() => findAppBundle([...dmg, { name: 'Other.app', isDir: true }])).toThrow(/2 apps/)
    expect(() => findAppBundle([{ name: 'Other.app', isDir: true }])).toThrow(/“Other.app”, not “CK Viewer.app”/)
    expect(() => findAppBundle([{ name: 'CK Viewer.app', isDir: false }])).toThrow(/no app/) // symlink / file
  })

  it('derives the bundle from the running executable', () => {
    expect(bundleOfExe('/Applications/CK Viewer.app/Contents/MacOS/CK Viewer')).toBe('/Applications/CK Viewer.app')
    expect(bundleOfExe('/Users/me/My Apps/CK Viewer 2.app/Contents/MacOS/CK Viewer')).toBe('/Users/me/My Apps/CK Viewer 2.app')
    expect(bundleOfExe('/repo/node_modules/electron/dist/Electron')).toBeNull()
  })

  it('names the Trash copy uniquely per version and time', () => {
    expect(trashName('0.1.0', new Date(2026, 10, 17, 9, 30, 12))).toBe('CK Viewer 0.1.0 (replaced 2026-11-17 093012).app')
  })
})

describe('updatePrompt', () => {
  const base = {
    current: '0.1.0',
    signer: 'Developer ID Application: CK (88V446ZU9A)',
    gatekeeper: 'Notarized Developer ID',
    bundle: '/Applications/CK Viewer.app'
  }

  it('offers Install for newer, Reinstall for equal and an explicit Downgrade for older', () => {
    const up = updatePrompt({ ...base, next: '0.2.0', order: 1 })
    expect(up.message).toBe('Update CK Viewer from 0.1.0 to 0.2.0?')
    expect(up.buttons[up.installId]).toBe('Install Update')
    expect(up.detail).toContain('Signed by Developer ID Application: CK (88V446ZU9A)')
    expect(up.detail).toContain('“/Applications/CK Viewer.app”')

    const same = updatePrompt({ ...base, next: '0.1.0', order: 0 })
    expect(same.buttons[same.installId]).toBe('Reinstall')
    expect(same.defaultId).toBe(same.cancelId)

    const down = updatePrompt({ ...base, next: '0.0.9', order: -1 })
    expect(down.type).toBe('warning')
    expect(down.buttons[down.installId]).toBe('Downgrade to 0.0.9')
    expect(down.defaultId).toBe(down.cancelId) // Return does not downgrade
    expect(down.buttons[down.cancelId]).toBe('Cancel')
  })
})

describe('helper script', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('single-quotes every path (spaces, quotes, $, backticks)', () => {
    expect(shq("/Users/me/It's $HOME `x`/CK Viewer.app")).toBe(`'/Users/me/It'\\''s $HOME \`x\`/CK Viewer.app'`)
    const script = helperScript({
      pid: 4242,
      app: '/Users/me/My Apps/CK Viewer.app',
      staged: '/Users/me/My Apps/.ck-viewer-update-1/CK Viewer.app',
      stagingDir: '/Users/me/My Apps/.ck-viewer-update-1',
      trashPath: '/Users/me/.Trash/CK Viewer 0.1.0 (replaced 2026-11-17 093012).app',
      statusFile: '/Users/me/Library/Application Support/CK Viewer/update-status.txt',
      logFile: '/Users/me/Library/Application Support/CK Viewer/logs/update-helper.log',
      version: '0.2.0'
    })
    expect(script.startsWith('#!/bin/sh\n')).toBe(true)
    expect(script).toContain('pid=4242\n')
    expect(script).toContain("app='/Users/me/My Apps/CK Viewer.app'\n")
    expect(script).toContain("trash='/Users/me/.Trash/CK Viewer 0.1.0 (replaced 2026-11-17 093012).app'\n")
    expect(script).toContain("/bin/mkdir -p '/Users/me/.Trash'\n")
    expect(script).toContain('\'/usr/bin/open\' "$app"')
    expect(script).not.toMatch(/xattr|quarantine/) // notarized builds keep their quarantine flag
    // The helper runs on macOS only; Windows has no /bin/sh to check it with.
    if (posix) expect(spawnSync('/bin/sh', ['-n'], { input: script }).status).toBe(0)
  })

  const posix = process.platform !== 'win32'

  /** A fake install under a folder whose name needs quoting; the helper waits on an already-exited pid. */
  function fakeInstall(): { plan: HelperPlan; root: string } {
    const root = mkdtempSync(join(tmpdir(), "ck upd 'test' $x "))
    dirs.push(root)
    const apps = join(root, 'My Apps')
    const app = join(apps, 'CK Viewer.app')
    const stagingDir = join(apps, '.ck-viewer-update-ab12')
    const staged = join(stagingDir, 'CK Viewer.app')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'version'), 'old')
    mkdirSync(join(staged, 'Contents'), { recursive: true })
    writeFileSync(join(staged, 'Contents', 'version'), 'new')
    mkdirSync(join(root, 'logs'))
    const pid = spawnSync('/usr/bin/true').pid! // already exited
    const plan: HelperPlan = {
      pid,
      app,
      staged,
      stagingDir,
      trashPath: join(root, 'Trash dir', 'CK Viewer 0.1.0 (replaced 2026-11-17 093012).app'),
      statusFile: join(root, 'update-status.txt'),
      logFile: join(root, 'logs', 'update-helper.log'),
      version: '0.2.0',
      opener: '/usr/bin/true',
      waitSeconds: 2
    }
    return { plan, root }
  }

  const runScript = (plan: HelperPlan, root: string) => {
    const file = join(root, 'helper.sh')
    writeFileSync(file, helperScript(plan), { mode: 0o700 })
    return { status: spawnSync('/bin/sh', [file]).status, file }
  }

  it.runIf(posix)('swaps the bundles, trashes the old one and records success', () => {
    const { plan, root } = fakeInstall()
    const { status, file } = runScript(plan, root)
    expect(status).toBe(0)
    expect(readFileSync(join(plan.app, 'Contents', 'version'), 'utf8')).toBe('new')
    expect(readFileSync(join(plan.trashPath, 'Contents', 'version'), 'utf8')).toBe('old')
    expect(existsSync(plan.stagingDir)).toBe(false)
    expect(readFileSync(plan.statusFile, 'utf8')).toBe('ok 0.2.0\n')
    expect(readFileSync(plan.logFile, 'utf8')).toContain('installed 0.2.0')
    expect(existsSync(file)).toBe(false) // removes itself
  })

  it.runIf(posix)('keeps the installed app when the new one cannot be moved into place', () => {
    const { plan, root } = fakeInstall()
    rmSync(plan.stagingDir, { recursive: true })
    expect(runScript(plan, root).status).toBe(1)
    expect(readFileSync(join(plan.app, 'Contents', 'version'), 'utf8')).toBe('old')
    expect(existsSync(plan.trashPath)).toBe(false)
    expect(readFileSync(plan.statusFile, 'utf8')).toMatch(/^failed: The new version could not be moved into place; the installed version was kept\./)
  })

  it.runIf(posix)('gives up without touching anything when the app does not quit', () => {
    const { plan, root } = fakeInstall()
    expect(runScript({ ...plan, pid: process.pid, waitSeconds: 0.4 }, root).status).toBe(1)
    expect(readFileSync(join(plan.app, 'Contents', 'version'), 'utf8')).toBe('old')
    expect(existsSync(plan.stagingDir)).toBe(false)
    expect(readFileSync(plan.statusFile, 'utf8')).toMatch(/^failed: CK Viewer did not quit/)
  })
})

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { QuickActionInfo } from '@shared/native'
import { log } from '../node/log'

/**
 * Finder Quick Action "Open in CK Viewer" (right-click ▸ Quick Actions, and Services): a bundled Automator workflow
 * (resources/finder) that runs `open -b app.ckviewer.desktop <items>`, so the items arrive like Open With (the app's
 * `open-file` handling shows a catalogued folder/photo or offers to add the folder). Installed only when the user
 * asks, into ~/Library/Services, where it can also be removed from Finder's Extensions settings.
 */

const NAME = 'Open in CK Viewer.workflow'
let bundled: string | null = null

const installedPath = () => join(homedir(), 'Library', 'Services', NAME)

export function initFinder(resourcesDir: string): void {
  const p = join(resourcesDir, 'finder', NAME)
  bundled = process.platform === 'darwin' && existsSync(p) ? p : null
}

/** Let Finder pick up the change without a logout (best effort). */
function refreshServices(): Promise<void> {
  return new Promise((resolve) => {
    execFile('/System/Library/CoreServices/pbs', ['-update'], { timeout: 15000 }, (err) => {
      if (err) log.debug('pbs -update failed', String(err))
      resolve()
    })
  })
}

export function quickActionInfo(): QuickActionInfo {
  return { available: !!bundled, installed: existsSync(installedPath()) }
}

export async function installQuickAction(): Promise<QuickActionInfo> {
  if (!bundled) throw new Error('Quick Action not bundled')
  await mkdir(join(homedir(), 'Library', 'Services'), { recursive: true })
  await rm(installedPath(), { recursive: true, force: true })
  await cp(bundled, installedPath(), { recursive: true })
  await refreshServices()
  log.info('finder quick action installed')
  return quickActionInfo()
}

export async function removeQuickAction(): Promise<QuickActionInfo> {
  await rm(installedPath(), { recursive: true, force: true })
  await refreshServices()
  log.info('finder quick action removed')
  return quickActionInfo()
}

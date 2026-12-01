import { execFile } from 'node:child_process'
import { existsSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import type { CardInfo } from '@shared/native'
import { issueToken } from './path-tokens'
import { log } from '../node/log'

/**
 * Memory cards and cameras for File › Import from Card or Folder: mounted volumes under /Volumes with a DCIM folder.
 * A card that appears while the app runs is announced to the windows (`card-detected`); the import sheet lists them
 * with fresh path tokens. Eject runs `diskutil eject` on the volume's mount point.
 */

const VOLUMES = '/Volumes'
const known = new Map<string, string>()
let watcher: FSWatcher | null = null
let timer: NodeJS.Timeout | undefined

function hasDcim(mount: string): boolean {
  try {
    return readdirSync(mount).some((n) => n.toUpperCase() === 'DCIM' && statSync(join(mount, n)).isDirectory())
  } catch {
    return false
  }
}

function scan(): string[] {
  if (!existsSync(VOLUMES)) return []
  let names: string[] = []
  try {
    names = readdirSync(VOLUMES)
  } catch {
    return []
  }
  return names.map((n) => join(VOLUMES, n)).filter(hasDcim)
}

function refresh(announce: boolean): void {
  const now = new Set(scan())
  const added = [...now].filter((p) => !known.has(p))
  for (const p of [...known.keys()]) if (!now.has(p)) known.delete(p)
  for (const p of added) known.set(p, p.slice(VOLUMES.length + 1))
  if (announce && added.length) {
    log.info('card detected', { count: added.length })
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ck:command', 'card-detected')
  }
}

export function initCards(): void {
  if (process.platform !== 'darwin') return
  refresh(false)
  try {
    watcher = watch(VOLUMES, () => {
      clearTimeout(timer)
      // Mounting takes a moment before DCIM is readable.
      timer = setTimeout(() => refresh(true), 1500)
    })
    watcher.on('error', (err) => log.warn('volumes watch failed', { err: String(err) }))
  } catch (err) {
    log.warn('volumes watch unavailable', { err: String(err) })
  }
}

export function listCards(): CardInfo[] {
  refresh(false)
  return [...known].map(([path, name]) => ({ id: path, name, token: issueToken(path, true) }))
}

export function ejectCard(id: string): Promise<boolean> {
  if (!known.has(id)) return Promise.resolve(false)
  return new Promise((resolve) => {
    execFile('/usr/sbin/diskutil', ['eject', id], { timeout: 60000 }, (err) => {
      if (err) log.warn('eject failed', { err: String(err) })
      else known.delete(id)
      resolve(!err)
    })
  })
}

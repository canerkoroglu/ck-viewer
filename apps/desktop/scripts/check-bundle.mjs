/**
 * electron-builder `afterPack` hook (runs before signing and notarization): fail the build when app.asar holds
 * anything besides the built app, its package.json and production node_modules — e.g. the dev caches (.cache with model
 * weights and fixtures), dist/ or sources, which an exclude-only `files` list would pack.
 */
import { closeSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

const ALLOWED = new Set(['out', 'package.json', 'node_modules'])

/** Top-level entries of an asar archive (header: 4-byte size pickle, then a JSON header pickle). */
function asarTopLevel(file) {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const json = Buffer.alloc(head.readUInt32LE(12))
    readSync(fd, json, 0, json.length, 16)
    return Object.keys(JSON.parse(json.toString('utf8')).files)
  } finally {
    closeSync(fd)
  }
}

export default async function checkBundle(context) {
  const { appOutDir, electronPlatformName, packager } = context
  const asar =
    electronPlatformName === 'darwin' || electronPlatformName === 'mas'
      ? join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app.asar')
      : join(appOutDir, 'resources', 'app.asar')
  const extra = asarTopLevel(asar).filter((name) => !ALLOWED.has(name))
  if (extra.length) throw new Error(`[check-bundle] app.asar contains unexpected entries: ${extra.join(', ')} (check the "files" patterns)`)
  console.log(`[check-bundle] app.asar ok (${[...ALLOWED].join(', ')})`)
}

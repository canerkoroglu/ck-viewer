#!/usr/bin/env node
/**
 * macOS arm64 release build with the best available signing identity (ADR-020):
 *   1. "Developer ID Application" → signed with hardened runtime, notarized + stapled (needs the
 *      `ck-notary` notarytool Keychain profile, or APPLE_KEYCHAIN_PROFILE / APPLE_API_KEY env vars).
 *   2. "Apple Development" → signed with hardened runtime (runs on this Mac; stable identity, so Keychain
 *      "Always Allow" survives rebuilds), not notarized.
 *   3. Nothing → ad-hoc signature.
 * Usage: node scripts/dist-mac.mjs [--no-notarize] [--dir]
 */
import { execFileSync, spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const wantNotarize = !args.includes('--no-notarize')
const dirOnly = args.includes('--dir')

function identities() {
  const out = spawnSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).stdout ?? ''
  return [...out.matchAll(/"([^"]+)"/g)].map((m) => m[1])
}

function notaryProfile() {
  if (process.env.APPLE_KEYCHAIN_PROFILE || process.env.APPLE_API_KEY || process.env.APPLE_APP_SPECIFIC_PASSWORD) return 'env'
  const r = spawnSync('/usr/bin/xcrun', ['notarytool', 'history', '--keychain-profile', 'ck-notary', '--output-format', 'json'], { encoding: 'utf8' })
  return r.status === 0 ? 'ck-notary' : null
}

const ids = identities()
const developerId = ids.find((n) => n.startsWith('Developer ID Application:'))
const development = ids.find((n) => n.startsWith('Apple Development:'))
const env = { ...process.env }
const cfg = []
let mode

if (developerId) {
  // electron-builder wants the name without the "Developer ID Application: " prefix.
  cfg.push(`-c.mac.identity=${developerId.replace(/^Developer ID Application:\s*/, '')}`)
  const profile = wantNotarize ? notaryProfile() : null
  if (profile) {
    if (profile === 'ck-notary') env.APPLE_KEYCHAIN_PROFILE = 'ck-notary'
    cfg.push('-c.mac.notarize=true')
    mode = `Developer ID (${developerId}) + notarization`
  } else {
    cfg.push('-c.mac.notarize=false')
    mode = `Developer ID (${developerId}), NOT notarized${wantNotarize ? ' — run `xcrun notarytool store-credentials ck-notary …`' : ''}`
  }
} else if (development) {
  env.CSC_NAME = development
  cfg.push(`-c.mac.identity=${development.replace(/^Apple Development:\s*/, '')}`, '-c.mac.type=development', '-c.mac.notarize=false')
  mode = `Apple Development (${development}) — runs on this Mac only`
} else {
  cfg.push('-c.mac.identity=-', '-c.mac.hardenedRuntime=false', '-c.mac.notarize=false')
  mode = 'ad-hoc (no signing identity found)'
}

console.log(`[dist-mac] signing: ${mode}`)
const run = (cmd, a) => execFileSync(cmd, a, { stdio: 'inherit', env })
run('node', ['scripts/build-imageio.mjs', '--force'])
run('node', ['scripts/gen-notices.mjs'])
run('npx', ['electron-vite', 'build'])
run('npx', ['electron-builder', '--mac', '--arm64', ...(dirOnly ? ['--dir'] : []), '--publish', 'never', ...cfg])

const app = 'dist/mac-arm64/CK Viewer.app'
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=1', app])
const sp = spawnSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app], { encoding: 'utf8' })
console.log(`[dist-mac] Gatekeeper: ${(sp.stderr || sp.stdout).trim()}`)

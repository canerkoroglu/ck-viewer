#!/usr/bin/env node
/**
 * Drives the built app with Playwright's Electron support: isolated profile, stubbed folder dialog,
 * adds the fixture library, waits for indexing, saves screenshots.
 *   node scripts/drive.mjs [--root <dir>] [--shots <dir>] [--wait <sec>] [--keep]
 * Extra steps: --eval "<js run in renderer>" (repeatable) runs after indexing; each takes a screenshot.
 */
import { _electron as electron } from 'playwright'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(k)
  return i >= 0 ? args[i + 1] : d
}
const evals = args.flatMap((a, i) => (a === '--eval' ? [args[i + 1]] : []))
const root = resolve(opt('--root', '.cache/fixtures/library'))
const shots = resolve(opt('--shots', '.cache/shots'))
const wait = Number(opt('--wait', '25'))
const profile = opt('--profile', null) ?? (await mkdtemp(join(tmpdir(), 'ck-profile-')))
await mkdir(shots, { recursive: true })

const app = await electron.launch({
  args: ['out/main/index.js'],
  env: { ...process.env, CK_USER_DATA_DIR: profile, CK_LOG_LEVEL: 'info' }
})
app.process().stderr?.on('data', (d) => process.stderr.write(d))
const win = await app.firstWindow()
win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log(`[renderer ${m.type()}]`, m.text()))
win.on('pageerror', (e) => console.log('[renderer pageerror]', e.message))
await app.evaluate(({ dialog }, dir) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
}, root)
await win.waitForLoadState('domcontentloaded')
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined)
await win.waitForTimeout(1500)
await win.screenshot({ path: join(shots, '00-start.png') })

const status = await win.evaluate(() => window.ck.rpc('core.status', {}))
console.log('core.status', JSON.stringify(status))
const roots = await win.evaluate(() => window.ck.rpc('library.listRoots', {}))
if (!roots.length) {
  const token = await win.evaluate(() => window.ck.native('dialog.addFolder', {}))
  const added = await win.evaluate((t) => window.ck.rpc('library.addRoot', { pathToken: t }), token.token)
  console.log('added root', added.path)
  await win.evaluate(() => window.ck.rpc('settings.set', { key: 'app.firstRunDone', value: true }))
}
await win.reload()
for (let t = 0; t < wait; t += 5) {
  await win.waitForTimeout(5000)
  const jobs = await win.evaluate(() => window.ck.rpc('jobs.list', {}))
  console.log(`t+${t + 5}s jobs:`, jobs.map((j) => `${j.kind} ${j.done}/${j.total}${j.failed ? ` failed ${j.failed}` : ''}`).join(', ') || 'idle')
  if (!jobs.length && t > 5) break
}
await win.screenshot({ path: join(shots, '01-grid.png') })
let k = 2
for (const code of evals) {
  // `key:Shift+F` presses real keys (Playwright keyboard) instead of evaluating code.
  const r = code.startsWith('key:')
    ? await win.keyboard.press(code.slice(4)).then(() => code)
    : await win.evaluate(code).catch((e) => `ERR ${e.message}`)
  if (r !== undefined) console.log(`eval ${k}:`, typeof r === 'string' ? r : JSON.stringify(r).slice(0, 2000))
  await win.waitForTimeout(2500)
  await win.screenshot({ path: join(shots, `${String(k).padStart(2, '0')}-step.png`) })
  k++
}
const failed = await win.evaluate(() => window.ck.rpc('jobs.failed', { limit: 20 }))
if (failed.length) console.log('failed items:', JSON.stringify(failed, null, 1))
console.log('profile', profile)
if (!args.includes('--keep')) await app.close()

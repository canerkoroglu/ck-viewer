#!/usr/bin/env node
/**
 * Drives the built app with Playwright's Electron support (shared launcher: tests/e2e/harness.ts — isolated
 * profile, stubbed folder dialog), adds the fixture library, waits for indexing, saves screenshots.
 *   node scripts/drive.mjs [--root <dir>] [--shots <dir>] [--wait <sec>] [--profile <dir>] [--keep]
 * Extra steps: --eval "<js run in renderer>" (repeatable) runs after indexing; each takes a screenshot.
 * The automated suite with assertions is `pnpm test:e2e`.
 */
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { launch } from '../tests/e2e/harness.ts'

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(k)
  return i >= 0 ? args[i + 1] : d
}
const evals = args.flatMap((a, i) => (a === '--eval' ? [args[i + 1]] : []))
const root = resolve(opt('--root', '.cache/fixtures/library'))
const shots = resolve(opt('--shots', '.cache/shots'))
const wait = Number(opt('--wait', '25'))
await mkdir(shots, { recursive: true })

const ck = await launch({ library: root, profile: opt('--profile', undefined), verbose: true })
const { win, rpc } = ck
win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log(`[renderer ${m.type()}]`, m.text()))
win.on('pageerror', (e) => console.log('[renderer pageerror]', e.message))
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined) // Electron windows may refuse; the default size is fine
await win.waitForTimeout(1500)
await win.screenshot({ path: join(shots, '00-start.png') })

console.log('core.status', JSON.stringify(await rpc('core.status', {})))
if (!(await rpc('library.listRoots', {})).length) {
  const token = await ck.native('dialog.addFolder', {})
  const added = await rpc('library.addRoot', { pathToken: token.token })
  console.log('added root', added.path)
  await rpc('settings.set', { key: 'app.firstRunDone', value: true })
}
await win.reload()
for (let t = 0; t < wait; t += 5) {
  await win.waitForTimeout(5000)
  const jobs = await rpc('jobs.list', {})
  console.log(`t+${t + 5}s jobs:`, jobs.map((j) => `${j.kind} ${j.done}/${j.total}${j.failed ? ` failed ${j.failed}` : ''}`).join(', ') || 'idle')
  if (!jobs.length && t > 5) break
}
await win.screenshot({ path: join(shots, '01-grid.png') })
let k = 2
for (const code of evals) {
  // `key:Shift+F` presses real keys (Playwright keyboard) instead of evaluating code.
  const r = code.startsWith('key:') ? await win.keyboard.press(code.slice(4)).then(() => code) : await win.evaluate(code).catch((e) => `ERR ${e.message}`)
  if (r !== undefined) console.log(`eval ${k}:`, typeof r === 'string' ? r : JSON.stringify(r).slice(0, 2000))
  await win.waitForTimeout(2500)
  await win.screenshot({ path: join(shots, `${String(k).padStart(2, '0')}-step.png`) })
  k++
}
const failed = await rpc('jobs.failed', { limit: 20 })
if (failed.length) console.log('failed items:', JSON.stringify(failed, null, 1))
console.log('profile', ck.profile)
if (!args.includes('--keep')) await ck.close()

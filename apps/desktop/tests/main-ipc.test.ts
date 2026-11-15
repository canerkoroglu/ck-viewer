import { describe, expect, it, vi } from 'vitest'
import { accentHex, buildMenu, checkNativeOp, isNativeOp, NATIVE_SCHEMAS, parseNativeArgs, trashPrompt } from '../src/main/native-ops'
import { issueToken, resolvePathToken } from '../src/main/path-tokens'
import { appUrlMatcher } from '../src/main/scheme'

const isAppUrl = appUrlMatcher(undefined)
const APP = 'app://ckviewer/index.html'

describe('ck:invoke gate', () => {
  it('rejects senders that are not the app frame', () => {
    for (const url of [undefined, null, '', 'https://evil.example/', 'app://other/index.html', 'file:///tmp/x.html', 'data:text/html,hi'])
      expect(() => checkNativeOp(url, isAppUrl, 'app.info')).toThrow('forbidden sender')
  })

  it('checks the sender before the op (no allowlist probing from foreign frames)', () => {
    expect(() => checkNativeOp('https://evil.example/', isAppUrl, 'nope')).toThrow('forbidden sender')
  })

  it('rejects unknown ops, including inherited object keys', () => {
    for (const op of ['nope', 'fs.readFile', 'toString', 'constructor', '__proto__', 'hasOwnProperty', 42, null, undefined, { op: 'app.info' }])
      expect(() => checkNativeOp(APP, isAppUrl, op)).toThrow('unknown op')
    expect(isNativeOp('toString')).toBe(false)
  })

  it('accepts every allowlisted op from the app frame', () => {
    for (const op of Object.keys(NATIVE_SCHEMAS)) expect(checkNativeOp(APP, isAppUrl, op)).toBe(op)
  })
})

describe('native op arguments', () => {
  it('missing args mean {}', () => {
    expect(parseNativeArgs('app.info', undefined)).toEqual({})
    expect(parseNativeArgs('dialog.addFolder', null)).toEqual({})
  })

  it('rejects unknown keys (strict schemas)', () => {
    expect(() => parseNativeArgs('app.info', { extra: 1 })).toThrow('invalid args for app.info')
    expect(() => parseNativeArgs('shell.reveal', { id: 1, path: '/etc/passwd' })).toThrow('invalid args for shell.reveal')
  })

  it('rejects wrong types and out-of-range values', () => {
    expect(() => parseNativeArgs('shell.reveal', { id: '1' })).toThrow('invalid args')
    expect(() => parseNativeArgs('shell.reveal', { id: 0 })).toThrow('invalid args')
    expect(() => parseNativeArgs('shell.reveal', { id: 1.5 })).toThrow('invalid args')
    expect(() => parseNativeArgs('shell.trash', { ids: [] })).toThrow('invalid args')
    expect(() => parseNativeArgs('drag.start', { ids: Array.from({ length: 2001 }, (_, i) => i + 1) })).toThrow('invalid args')
    expect(() => parseNativeArgs('drop.token', { path: '' })).toThrow('invalid args')
    expect(() => parseNativeArgs('shell.openExternal', { url: 'not a url' })).toThrow('invalid args')
    expect(() => parseNativeArgs('app.setTheme', { mode: 'sepia' })).toThrow('invalid args')
    expect(() => parseNativeArgs('dialog.confirm', { message: 'x'.repeat(501) })).toThrow('invalid args')
    expect(() => parseNativeArgs('dialog.confirm', { message: 'ok', buttons: ['a', 'b', 'c', 'd', 'e'] })).toThrow('invalid args')
  })

  it('validates nested menu items', () => {
    const items = [{ id: 'a', label: 'A' }, { type: 'separator' }, { label: 'More', submenu: [{ id: 'b', label: 'B', type: 'checkbox', checked: true }] }]
    expect(parseNativeArgs('menu.popup', { items })).toEqual({ items })
    expect(() => parseNativeArgs('menu.popup', { items: [{ label: 'x', click: 'alert(1)' }] })).toThrow('invalid args')
    expect(() => parseNativeArgs('menu.popup', { items: [{ submenu: [{ role: 'quit' }] }] })).toThrow('invalid args')
  })

  it('passes valid args through', () => {
    expect(parseNativeArgs('shell.trash', { ids: [1, 2, 3] })).toEqual({ ids: [1, 2, 3] })
    expect(parseNativeArgs('drag.start', { ids: [5], resized: true })).toEqual({ ids: [5], resized: true })
  })
})

describe('menu building', () => {
  it('maps specs to Electron items and reports the clicked id', () => {
    const pick = vi.fn<(id: string) => void>()
    const tpl = buildMenu(
      [{ id: 'open', label: 'Open', accelerator: 'Enter' }, { type: 'separator' }, { label: 'Sub', enabled: false, submenu: [{ id: 'x', label: 'X' }] }],
      pick
    )
    expect(tpl[0]).toMatchObject({ label: 'Open', type: 'normal', enabled: true, accelerator: 'Enter', registerAccelerator: false })
    expect(tpl[1]).toEqual({ type: 'separator' })
    expect(tpl[2]).toMatchObject({ label: 'Sub', enabled: false, click: undefined })
    const sub = tpl[2].submenu
    expect(Array.isArray(sub) && sub[0].label).toBe('X')
    const click = tpl[0].click
    expect(click).toBeTypeOf('function')
    if (click) Reflect.apply(click, undefined, [])
    expect(pick).toHaveBeenCalledWith('open')
  })
})

describe('trash confirmation text', () => {
  it('counts, sizes and samples six names', () => {
    const paths = Array.from({ length: 8 }, (_, i) => ({ path: `/Photos/2024/IMG_${i}.JPG`, size: 2_500_000 }))
    const p = trashPrompt(paths)
    expect(p.message).toBe('Move 8 files (20.0 MB) to the Trash?')
    expect(p.detail.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(6)
    expect(p.detail).toContain('… and 2 more')
    expect(p.detail).not.toContain('/Photos/2024')
    expect(trashPrompt([{ path: '/a/b.jpg', size: 10 }]).message).toBe('Move 1 file (1 KB) to the Trash?')
    expect(trashPrompt([{ path: '/a/b.mov', size: 3e9 }]).message).toBe('Move 1 file (3.0 GB) to the Trash?')
  })
})

describe('path tokens', () => {
  it('are single-use and expire after a minute', () => {
    vi.useFakeTimers()
    try {
      const t = issueToken('/Users/me/Pictures', true)
      expect(t).toMatchObject({ path: '/Users/me/Pictures', isDir: true })
      expect(t.token).toMatch(/^[0-9a-f]{32}$/)
      expect(resolvePathToken(t.token)).toBe('/Users/me/Pictures')
      expect(resolvePathToken(t.token)).toBeNull()
      const late = issueToken('/tmp/x', false)
      vi.advanceTimersByTime(60_001)
      expect(resolvePathToken(late.token)).toBeNull()
      expect(resolvePathToken('forged')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('accent colour', () => {
  it('rrggbbaa → #rrggbb', () => {
    expect(accentHex('0A84FFff')).toBe('#0a84ff')
    expect(accentHex('zzzzzz')).toBeNull()
    expect(accentHex('')).toBeNull()
  })
})

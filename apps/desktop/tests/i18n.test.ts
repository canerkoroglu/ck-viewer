import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { IntlMessageFormat } from 'intl-messageformat'
import { parseAst } from 'vite'
import { describe, expect, it } from 'vitest'
import { catalogKeys, resolveLocale, setLocale, t, type MessageKey } from '@shared/i18n'
import { en } from '@shared/i18n/en'

const RENDERER = join(__dirname, '../src/renderer/src')

describe('message catalog', () => {
  it('every English pattern is valid ICU MessageFormat', () => {
    for (const key of catalogKeys()) {
      const pattern = key.split('.').reduce<unknown>((n, k) => (n as Record<string, unknown>)[k], en) as string
      expect(() => new IntlMessageFormat(pattern, 'en'), key).not.toThrow()
    }
  })

  it('formats plurals and falls back to English for unsupported locales', () => {
    setLocale('en')
    expect(t('common.photos', { count: 1 })).toBe('1 photo')
    expect(t('common.photos', { count: 1234 })).toBe('1,234 photos')
    expect(resolveLocale('en-GB')).toBe('en')
    expect(resolveLocale('xx-YY')).toBe('en')
    expect(resolveLocale(undefined)).toBe('en')
    expect(t('common.cancel' satisfies MessageKey)).toBe('Cancel')
  })
})

// --- No hard-coded UI text in the renderer -------------------------------------------------------------------------

const TEXT_ATTRS: Record<string, true> = { title: true, placeholder: true, 'aria-label': true, 'aria-description': true, alt: true, label: true }
/** Not translatable: all-caps abbreviations and format names (RAW, GPS, ISO, JPEG, XMP…). */
const isText = (s: string) => /\p{Ll}/u.test(s) && /\p{L}{2,}/u.test(s)

interface Node {
  type: string
  [k: string]: unknown
}

function* walk(n: unknown): Generator<Node> {
  if (!n || typeof n !== 'object') return
  if (Array.isArray(n)) {
    for (const c of n) yield* walk(c)
    return
  }
  const node = n as Node
  if (typeof node.type === 'string') yield node
  for (const [k, v] of Object.entries(node)) if (k !== 'parent' && v && typeof v === 'object') yield* walk(v)
}

function literalOffenses(file: string): string[] {
  const src = readFileSync(file, 'utf8')
  const ast = parseAst(src, { lang: 'tsx' })
  const out: string[] = []
  const line = (pos: number) => src.slice(0, pos).split('\n').length
  for (const n of walk(ast)) {
    if (n.type === 'JSXText') {
      const text = String(n.value).trim()
      if (isText(text)) out.push(`${line(n.start as number)}: ${text.slice(0, 60)}`)
    } else if (n.type === 'JSXAttribute') {
      const name = (n.name as Node).name
      const v = n.value as Node | null
      if (typeof name === 'string' && TEXT_ATTRS[name] && v?.type === 'Literal' && typeof v.value === 'string' && isText(v.value))
        out.push(`${line(n.start as number)}: ${name}="${v.value.slice(0, 60)}"`)
    } else if (n.type === 'JSXExpressionContainer') {
      const e = n.expression as Node
      if (e?.type === 'Literal' && typeof e.value === 'string' && isText(e.value)) out.push(`${line(n.start as number)}: {'${e.value.slice(0, 60)}'}`)
    }
  }
  return out
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? tsxFiles(join(dir, d.name)) : d.name.endsWith('.tsx') ? [join(dir, d.name)] : []
  )
}

describe('renderer text', () => {
  it('has no hard-coded user-visible strings in JSX (use t() from @shared/i18n)', () => {
    const offenses = tsxFiles(RENDERER).flatMap((f) => literalOffenses(f).map((o) => `${relative(RENDERER, f)}:${o}`))
    expect(offenses).toEqual([])
  })
})

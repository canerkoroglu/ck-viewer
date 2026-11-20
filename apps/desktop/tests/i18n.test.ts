import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { IntlMessageFormat } from 'intl-messageformat'
import { parseAst } from 'vite'
import { describe, expect, it } from 'vitest'
import { catalogKeys, resolveLocale, setLocale, t, type MessageKey } from '@shared/i18n'
import { en } from '@shared/i18n/en'
import { tr } from '@shared/i18n/tr'

type Tree = { readonly [k: string]: string | Tree }
/** Every leaf of a catalog as `dotted.key → pattern`. */
const leaves = (node: Tree, prefix = ''): Map<string, string> =>
  new Map(Object.entries(node).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as const] : [...leaves(v, `${prefix}${k}.`)])))
interface IcuNode {
  type: number
  value?: string
  options?: Record<string, { value: IcuNode[] }>
  children?: IcuNode[]
}
// @formatjs element types: 1 argument, 2 number, 3 date, 4 time, 5 select, 6 plural, 8 tag.
const ARG_TYPES: Record<number, true> = { 1: true, 2: true, 3: true, 4: true, 5: true, 6: true }
/**
 * What callers depend on: argument names, rich-text tags and select keys (the values code passes). Plural keys may
 * differ by language (Turkish needs no `one`), so they are not compared.
 */
function slots(pattern: string, locale: string): string {
  const out = new Set<string>()
  const walk = (nodes: IcuNode[]) => {
    for (const n of nodes) {
      if (ARG_TYPES[n.type] && n.value) out.add(n.value)
      if (n.type === 8 && n.value) out.add(`<${n.value}>`)
      if (n.type === 5 && n.options) for (const k of Object.keys(n.options)) out.add(`${n.value}=${k}`)
      for (const o of Object.values(n.options ?? {})) walk(o.value)
      if (n.children) walk(n.children)
    }
  }
  walk(new IntlMessageFormat(pattern, locale).getAst() as IcuNode[])
  return [...out].sort().join(' ')
}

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

describe('Turkish catalog', () => {
  const english = leaves(en)
  const turkish = leaves(tr)

  it('translates every English key and only those', () => {
    expect([...turkish.keys()].filter((k) => !english.has(k))).toEqual([])
    expect([...english.keys()].filter((k) => !turkish.has(k))).toEqual([])
  })

  it('every pattern parses and takes the same arguments and tags as English', () => {
    const mismatched: string[] = []
    for (const [key, pattern] of turkish) {
      expect(() => new IntlMessageFormat(pattern, 'tr'), key).not.toThrow()
      const want = slots(english.get(key) ?? '', 'en')
      const got = slots(pattern, 'tr')
      if (got !== want) mismatched.push(`${key}: ${want} → ${got}`)
    }
    expect(mismatched).toEqual([])
  })

  it('is used for Turkish system languages', () => {
    expect(resolveLocale('tr-TR')).toBe('tr')
    setLocale('tr')
    expect(t('common.cancel')).toBe('Vazgeç')
    expect(t('common.photos', { count: 1234 })).toBe('1.234 fotoğraf')
    setLocale('en')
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

import { IntlMessageFormat } from 'intl-messageformat'
import { en } from './en'
import { tr } from './tr'

/**
 * Localization (SYS-06). Every user-visible string lives in a message catalog (`./en/*.ts`, one module per
 * namespace) as an ICU MessageFormat pattern and is rendered with `t('namespace.key', values)` in every process
 * (renderer, main, Core, media, AI). Keys are type-checked against the English catalog, which is the source of truth;
 * other locales may be partial and fall back to English per key.
 *
 * The active locale is fixed per launch: main resolves it from Settings › General › Language (boot prefs) or the OS
 * preference, passes it to the renderer (`--ck-locale`) and the utility processes (`CK_LOCALE`), and each process calls
 * `setLocale` once at startup. Changing the language asks for a restart.
 */

type Catalog = { readonly [k: string]: string | Catalog }
type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>
}[keyof T & string]
type DeepPartial<T> = { readonly [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> }

export type Messages = typeof en
export type MessageKey = Leaves<Messages>
export type MessageValues = Record<string, string | number | boolean | Date | null | undefined>
/**
 * Shape of a translated namespace, e.g. `export const shell = { … } as const satisfies Translation<'shell'>`: same keys
 * as English, any subset (missing keys fall back to English).
 */
export type Translation<NS extends keyof Messages> = DeepPartial<Messages[NS]>

/** Locales with a catalog, in display order. English is complete by construction; Turkish falls back per key. */
const CATALOGS: Record<string, DeepPartial<Messages>> = { en, tr }
export const LOCALES = Object.keys(CATALOGS)
export const FALLBACK_LOCALE = 'en'

let locale = FALLBACK_LOCALE
const cache = new Map<string, IntlMessageFormat>()

/** Best supported catalog for a BCP 47 tag: exact (`pt-BR`), then base language (`pt`), then English. */
export function resolveLocale(tag: string | null | undefined): string {
  if (!tag) return FALLBACK_LOCALE
  const norm = tag.replace('_', '-')
  const exact = LOCALES.find((l) => l.toLowerCase() === norm.toLowerCase())
  if (exact) return exact
  const base = norm.split('-')[0].toLowerCase()
  return LOCALES.find((l) => l.toLowerCase() === base) ?? FALLBACK_LOCALE
}

export function setLocale(tag: string | null | undefined): string {
  locale = resolveLocale(tag)
  cache.clear()
  return locale
}

export function getLocale(): string {
  return locale
}

function lookup(cat: DeepPartial<Messages> | undefined, key: string): string | undefined {
  let node: unknown = cat
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined
    node = (node as Catalog)[part]
  }
  return typeof node === 'string' ? node : undefined
}

function formatter(key: MessageKey): IntlMessageFormat | null {
  const own = lookup(CATALOGS[locale], key)
  const pattern = own ?? lookup(en, key)
  if (pattern === undefined) return null
  const lang = own === undefined ? FALLBACK_LOCALE : locale
  const id = `${lang}\u0000${key}`
  let fmt = cache.get(id)
  if (!fmt) {
    fmt = new IntlMessageFormat(pattern, lang)
    cache.set(id, fmt)
  }
  return fmt
}

/** Formats a message; a key missing from the active locale falls back to English. */
export function t(key: MessageKey, values?: MessageValues): string {
  const out = formatter(key)?.format(values) ?? key
  return typeof out === 'string' ? out : String(out)
}

/**
 * Rich text: ICU tags (`Press <kbd>⌘K</kbd> to search`) map to callbacks that wrap their content, and values may be
 * non-strings (React elements). Returns the parts in order, ready to render as children.
 */
export function tRich<T>(key: MessageKey, values: Record<string, T | string | number | ((chunks: (T | string)[]) => T)>): (T | string)[] {
  const out = formatter(key)?.format<T>(values) ?? key
  return Array.isArray(out) ? out : [out as T | string]
}

/** A plain message's text in every catalog (English where a locale lacks it): recognizes labels saved under another language. */
export function translations(key: MessageKey): string[] {
  return [...new Set(LOCALES.map((l) => lookup(CATALOGS[l], key) ?? lookup(en, key) ?? key))]
}

/** Every key of the English catalog (tests: each pattern parses, other catalogs only use known keys). */
export function catalogKeys(cat: Catalog = en, prefix = ''): string[] {
  return Object.entries(cat).flatMap(([k, v]) => (typeof v === 'string' ? [`${prefix}${k}`] : catalogKeys(v, `${prefix}${k}.`)))
}

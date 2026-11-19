import { Fragment, type ReactNode } from 'react'
import { tRich, type MessageKey } from '@shared/i18n'

/**
 * Rich-text tag renderers for `rich()`. They live at module level (factories parameterised by value, never closures
 * defined during render), so no component is re-created on each render.
 */
export type RichTag = (chunks: ReactNode[]) => ReactNode

/** `<code>…</code>` */
export const code: RichTag = (chunks) => <code>{chunks}</code>

/** A `<span>` with `className` around the tag content (e.g. `<muted>…</muted>`). */
export const span =
  (className: string): RichTag =>
  (chunks) => <span className={className}>{chunks}</span>

/** Renders the tag as nothing (an optional part whose data is missing). */
export const empty: RichTag = () => ''

/** A rich message as React children: each part is keyed by its position, so tag renderers need no keys. */
export function rich(key: MessageKey, values: Record<string, ReactNode | RichTag>): ReactNode[] {
  return tRich<ReactNode>(key, values).map((part, i) => <Fragment key={i}>{part}</Fragment>)
}

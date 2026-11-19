import { useId, type ReactNode } from 'react'
import { HEADING, cx } from '../../components/ui'
import { native } from '../../lib/rpc'
import type { RichTag } from '../../lib/rich'

/** Layout primitives for settings panels (label + help on the left, control on the right). */

export function Group({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="mb-6" aria-label={title}>
      {(title || right) && (
        <div className="mb-2 flex items-center">
          {title && <h3 className={cx('flex-1', HEADING)}>{title}</h3>}
          {right}
        </div>
      )}
      <div className="divide-y divide-line rounded-lg border border-line bg-panel">{children}</div>
    </section>
  )
}

export function Field({ label, description, children }: { label: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-6 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-fg">{label}</div>
        {description && <div className="mt-0.5 text-[12px] leading-[1.45] text-muted">{description}</div>}
      </div>
      {children !== undefined && <div className="flex shrink-0 items-center gap-2 pt-px">{children}</div>}
    </div>
  )
}

/** Radio group rendered as selectable rows (write policy, sidecar naming, theme). */
export function Choice<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled
}: {
  label: string
  value: T
  onChange: (v: T) => void
  options: { id: T; title: ReactNode; description?: ReactNode }[]
  disabled?: boolean
}) {
  const name = useId()
  return (
    <div role="radiogroup" aria-label={label} aria-disabled={disabled} className={cx(disabled && 'opacity-50')}>
      {options.map((o) => (
        <label key={o.id} className={cx('flex cursor-default items-start gap-3 px-4 py-3', !disabled && 'hover:bg-elev/40')}>
          <input
            type="radio"
            name={name}
            checked={value === o.id}
            disabled={disabled}
            onChange={() => onChange(o.id)}
            className="mt-[3px] accent-[var(--ck-accent)]"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] text-fg">{o.title}</span>
            {o.description && <span className="mt-0.5 block text-[12px] leading-[1.45] text-muted">{o.description}</span>}
          </span>
        </label>
      ))}
    </div>
  )
}

export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'err' | 'accent' }) {
  return (
    <span
      className={cx(
        'inline-flex h-[18px] items-center rounded px-1.5 text-[10px] font-semibold uppercase tracking-wide',
        tone === 'muted' && 'bg-elev text-muted',
        tone === 'ok' && 'bg-ok/15 text-ok',
        tone === 'warn' && 'bg-warn/15 text-warn',
        tone === 'err' && 'bg-err/15 text-err',
        tone === 'accent' && 'bg-accent/15 text-accent'
      )}
    >
      {children}
    </span>
  )
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        void native('shell.openExternal', { url: href })
      }}
      className="text-accent hover:underline"
    >
      {children}
    </a>
  )
}

/** Rich-text tag renderer for `rich()`: wraps the tag content (`<link>…</link>`) in an `ExternalLink` to `href`. */
export const externalLink =
  (href: string): RichTag =>
  (chunks) => <ExternalLink href={href}>{chunks}</ExternalLink>

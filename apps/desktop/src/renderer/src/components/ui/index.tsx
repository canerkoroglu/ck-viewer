import { clsx } from 'clsx'
import { ChevronDown, ChevronRight, Heart, Star, X } from 'lucide-react'
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import type { ColorLabel } from '@shared/types'
import { t } from '@shared/i18n'

/** Desktop-density UI primitives (UI_UX §6). */

export const cx = clsx

/** Section heading text (inspector, sidebar, sheets): macOS-style title case, secondary colour. */
export const HEADING = 'text-[11px] font-semibold text-muted'

export function Button({
  variant = 'default',
  size = 'md',
  className,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger'; size?: 'sm' | 'md' }) {
  return (
    <button
      {...p}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors disabled:opacity-40 disabled:pointer-events-none',
        size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7 px-3 text-[13px]',
        variant === 'primary' && 'bg-accent text-white hover:brightness-110',
        variant === 'default' && 'bg-elev text-fg hover:bg-line border border-line',
        variant === 'ghost' && 'text-muted hover:text-fg hover:bg-elev',
        variant === 'danger' && 'bg-err/90 text-white hover:bg-err',
        className
      )}
    />
  )
}

export function IconButton({ active, className, label, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      {...p}
      className={cx(
        'no-drag inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors disabled:opacity-40',
        active ? 'bg-elev text-fg' : 'text-muted hover:text-fg hover:bg-elev',
        className
      )}
    />
  )
}

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...p}
      className={cx('h-7 rounded-md border border-line bg-bg px-2 text-[13px] text-fg placeholder:text-faint outline-none focus:border-accent', className)}
    />
  )
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx('relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:opacity-40', checked ? 'bg-accent' : 'bg-line')}
    >
      {/* On the pastel fill a white knob would vanish: it takes the deep tone of the accent. */}
      <span className={cx('absolute top-[2px] h-[14px] w-[14px] rounded-full transition-all', checked ? 'left-[16px] bg-accent-fg' : 'left-[2px] bg-white')} />
    </button>
  )
}

/**
 * Collapsible inspector section. The title shares the body's left edge (px-3); the disclosure chevron sits at the
 * right end, after any `right` actions, so it never shifts the title off the content column.
 */
export function Section({ title, children, defaultOpen = true, right }: { title: string; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const key = `ck.section.${title}`
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (defaultOpen ? '1' : '0')) === '1')
  const toggle = () => {
    localStorage.setItem(key, open ? '0' : '1')
    setOpen(!open)
  }
  return (
    <section className="group/section border-b border-line">
      <div className="flex h-8 items-center gap-2 px-3">
        <button className={cx('min-w-0 flex-1 truncate text-left hover:text-fg', HEADING)} aria-expanded={open} onClick={toggle}>
          {title}
        </button>
        {right}
        <button tabIndex={-1} aria-hidden onClick={toggle} className={cx('text-faint hover:text-fg', open && 'opacity-0 group-hover/section:opacity-100')}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      </div>
      {open && <div className="px-3 pb-3">{children}</div>}
    </section>
  )
}

export function Stars({ value, onChange, size = 14 }: { value: number; onChange?: (n: number) => void; size?: number }) {
  return (
    <div className="flex items-center gap-0.5" role="radiogroup" aria-label={t('shell.ui.rating')}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          role="radio"
          aria-checked={value === n}
          aria-label={t('shell.ui.stars', { n })}
          disabled={!onChange}
          onClick={() => onChange?.(value === n ? 0 : n)}
          className={cx('disabled:cursor-default', n <= value ? 'text-[#f5c518]' : 'text-faint hover:text-muted')}
        >
          <Star size={size} fill={n <= value ? 'currentColor' : 'none'} strokeWidth={1.6} />
        </button>
      ))}
    </div>
  )
}

export const LABEL_COLORS: Record<ColorLabel, string> = {
  red: '#E5484D',
  yellow: '#F5D90A',
  green: '#46A758',
  blue: '#0090FF',
  purple: '#8E4EC6'
}

/** Color labels in display order (keys of LABEL_COLORS). */
export const COLOR_LABELS: readonly ColorLabel[] = ['red', 'yellow', 'green', 'blue', 'purple']

/** Colour label swatches; `names` = the `metadata.labelNames` setting (RATE-02) shown as tooltips. */
export function LabelPicker({
  value,
  onChange,
  names
}: {
  value: ColorLabel | null
  onChange: (v: ColorLabel | null) => void
  names?: Record<ColorLabel, string>
}) {
  return (
    <div className="flex items-center gap-1.5">
      {COLOR_LABELS.map((l) => (
        <button
          key={l}
          title={names?.[l] ?? t(`shell.ui.color.${l}`)}
          aria-label={t('shell.ui.colorLabel', { name: names?.[l] ?? l })}
          aria-pressed={value === l}
          onClick={() => onChange(value === l ? null : l)}
          className={cx('h-4 w-4 rounded-full border-2 transition-transform', value === l ? 'scale-110 border-fg' : 'border-transparent')}
          style={{ background: LABEL_COLORS[l] }}
        />
      ))}
    </div>
  )
}

export function FavButton({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      aria-label={t('shell.ui.favorite')}
      aria-pressed={value}
      onClick={() => onChange(!value)}
      className={value ? 'text-[#ff375f]' : 'text-faint hover:text-muted'}
    >
      <Heart size={15} fill={value ? 'currentColor' : 'none'} />
    </button>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-elev px-1 font-mono text-[10px] text-muted">{children}</kbd>
}

/** Modal sheet (smart album editor, confirmations rendered in-app). */
export function Sheet({
  title,
  onClose,
  children,
  footer,
  width = 560
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      prev?.focus?.()
    }
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-label={title}
        className="flex max-h-[80vh] flex-col rounded-xl border border-line bg-panel shadow-2xl outline-none"
        style={{ width }}
      >
        <div className="flex h-10 items-center border-b border-line px-4">
          <h2 className="flex-1 text-[13px] font-semibold">{title}</h2>
          <IconButton label={t('common.close')} onClick={onClose}>
            <X size={14} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  )
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <div className="text-[15px] font-medium text-fg">{title}</div>
      {children && <div className="max-w-md text-muted">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: ReactNode }[] }) {
  return (
    <div className="flex gap-1 rounded-md bg-bg p-0.5" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={value === tab.id}
          onClick={() => onChange(tab.id)}
          className={cx('h-6 rounded px-2.5 text-xs', value === tab.id ? 'bg-elev text-fg shadow' : 'text-muted hover:text-fg')}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="h-1 w-full overflow-hidden rounded bg-line">
      <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </div>
  )
}

export function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex gap-2 py-[2px]">
      <div className="w-24 shrink-0 text-muted">{k}</div>
      <div className="min-w-0 flex-1 truncate tabular" title={typeof v === 'string' ? v : undefined}>
        {v ?? '—'}
      </div>
    </div>
  )
}

import type { ReactNode, SelectHTMLAttributes } from 'react'
import { getLocale } from '@shared/i18n'
import { Toggle, cx } from '../../components/ui'

/** Small form primitives shared by the file-operation and AI-provider sheets. */

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('mb-3 block', className)}>
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-faint">{hint}</span>}
    </label>
  )
}

export function Select({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...p}
      className={cx('h-7 rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent disabled:opacity-40', className)}
    />
  )
}

export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px]">{label}</div>
        {hint && <div className="text-[11px] text-faint">{hint}</div>}
      </div>
      <div className="mt-0.5">
        <Toggle checked={checked} onChange={onChange} label={label} disabled={disabled} />
      </div>
    </div>
  )
}

export const fmtDate = (ms: number) => new Date(ms).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })

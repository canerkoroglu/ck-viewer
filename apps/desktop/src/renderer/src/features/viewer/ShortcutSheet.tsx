import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { isMac } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { IconButton } from '../../components/ui'
import { SHORTCUTS, keyLabel } from './shortcuts'

/** Shortcut cheat sheet (`?`, UI_UX §7). */
export function ShortcutSheet() {
  const ref = useRef<HTMLDivElement>(null)
  const close = () => useApp.getState().set('shortcuts', false)

  useEffect(() => {
    const prev = document.activeElement
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) return
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault()
        e.stopPropagation()
        useApp.getState().set('shortcuts', false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (prev instanceof HTMLElement) prev.focus()
    }
  }, [])

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal
        aria-label="Keyboard shortcuts"
        className="flex max-h-[86vh] w-[860px] max-w-[94vw] flex-col rounded-xl border border-line bg-panel text-fg shadow-2xl outline-none"
      >
        <div className="flex h-11 shrink-0 items-center border-b border-line px-4">
          <h2 className="flex-1 text-[14px] font-semibold">Keyboard Shortcuts</h2>
          <span className="mr-2 text-[11px] text-faint">Single-letter shortcuts are disabled while typing in a text field.</span>
          <IconButton label="Close (Esc)" onClick={close}>
            <X size={14} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 columns-2 gap-8 overflow-y-auto p-5">
          {SHORTCUTS.map((g) => (
            <section key={g.scope} className="mb-5 break-inside-avoid" aria-label={g.scope}>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{g.scope}</h3>
              <dl className="text-[12px]">
                {g.items.map((s) => (
                  <div key={s.action} className="flex items-baseline gap-3 py-[3px]">
                    <dt className="flex w-[150px] shrink-0 flex-wrap gap-1">
                      {s.keys.map((k, i) =>
                        k === '–' ? (
                          <span key={i} className="text-faint">
                            –
                          </span>
                        ) : (
                          <kbd key={i} className="rounded border border-line bg-elev px-1.5 font-mono text-[11px] text-fg">
                            {keyLabel(k, isMac)}
                          </kbd>
                        )
                      )}
                    </dt>
                    <dd className="min-w-0 flex-1 text-muted">{s.action}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

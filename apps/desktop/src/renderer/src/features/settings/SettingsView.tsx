import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useApp } from '../../stores/app'
import { settingsSections } from '../index'
import { cx } from '../../components/ui'
import { t } from '@shared/i18n'

/**
 * Settings view (UI_UX §4.12): section list on the left, the selected panel on the right. Sections come from every
 * feature module's `settings` registrations (this feature contributes General … About). Deep link with
 * `go({ view: 'settings', params: { section: 'AI Models' } })`.
 */

const LAST_KEY = 'ck.settings.section'

export function SettingsView() {
  const params = useApp((s) => s.nav.params)
  const sections = settingsSections()
  const wanted = typeof params?.section === 'string' ? params.section : null
  const [current, setCurrent] = useState<string>(() => wanted ?? localStorage.getItem(LAST_KEY) ?? sections[0]?.title ?? '')
  const navRef = useRef<HTMLDivElement>(null)

  // A new deep link (`params.section`) selects its section; the initial one is already in `current`.
  const [linked, setLinked] = useState(wanted)
  if (wanted !== linked) {
    setLinked(wanted)
    if (wanted) setCurrent(wanted)
  }
  useEffect(() => localStorage.setItem(LAST_KEY, current), [current])

  const active = sections.find((s) => s.title === current) ?? sections[0]
  const Panel = active?.Component
  const idx = active ? sections.indexOf(active) : 0

  const onNavKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!d && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    e.stopPropagation()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? sections.length - 1 : Math.max(0, Math.min(sections.length - 1, idx + d))
    setCurrent(sections[next].title)
    navRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return (
    <div className="flex h-full">
      <nav className="w-[200px] shrink-0 overflow-y-auto border-r border-line bg-panel py-3" aria-label={t('settings.view.sectionsLabel')}>
        <div ref={navRef} role="tablist" aria-orientation="vertical">
          {sections.map((s) => (
            <button
              key={s.title}
              role="tab"
              id={`ck-settings-tab-${s.title}`}
              aria-selected={s === active}
              aria-controls="ck-settings-panel"
              tabIndex={s === active ? 0 : -1}
              onClick={() => setCurrent(s.title)}
              onKeyDown={onNavKey}
              className={cx(
                'mx-2 flex h-7 w-[calc(100%-16px)] items-center rounded-md px-2.5 text-left text-[13px]',
                s === active ? 'bg-accent text-white' : 'text-fg hover:bg-elev'
              )}
            >
              {t(s.label)}
            </button>
          ))}
        </div>
      </nav>
      <section
        id="ck-settings-panel"
        role="tabpanel"
        aria-labelledby={active ? `ck-settings-tab-${active.title}` : undefined}
        className="min-w-0 flex-1 overflow-y-auto select-none"
      >
        <div className="mx-auto max-w-[760px] px-8 py-6">
          <h1 className="mb-5 text-[20px] font-semibold">{active && t(active.label)}</h1>
          {Panel && <Panel key={active?.title} />}
        </div>
      </section>
    </div>
  )
}

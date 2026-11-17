import { useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { SavedSearch } from './saved'

/** Inline rename of a saved search: Enter commits, Escape / blur-without-change cancels. */
export function RenameInput({ entry, onDone }: { entry: SavedSearch; onDone: (name: string | null) => void }) {
  const [v, setV] = useState(entry.name)
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      autoFocus
      value={v}
      aria-label={t('goto.renameLabel')}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(v.trim() && v.trim() !== entry.name ? v : null)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') return void (e.preventDefault(), finish(v))
        if (e.key === 'Escape') return void (e.preventDefault(), finish(null))
      }}
      maxLength={200}
      className="h-5 w-full rounded border border-white/40 bg-black/30 px-1 text-[13px] text-white outline-none"
    />
  )
}

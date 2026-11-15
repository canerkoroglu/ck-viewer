import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { X } from 'lucide-react'
import { isMac, onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { isTypingTarget } from '../../lib/dom'
import { useApp } from '../../stores/app'
import { Button, cx } from '../../components/ui'

/**
 * First-run tour (~30 s): spotlight steps over the real UI. Shown once after the first folder is added (catalog
 * setting `app.tourDone`), re-opened from Help › Take the Tour. Steps whose target is missing show as a centred card.
 */

interface Step {
  /** CSS selectors tried in order; the first visible match is spotlighted. */
  targets: string[]
  title: string
  body: string
  keys: string[]
}

const mod = isMac ? '⌘' : 'Ctrl+'

export const TOUR_STEPS: Step[] = [
  {
    targets: ['#ck-grid', '[data-zone="center"]'],
    title: 'Look closer',
    body: 'Space opens Quick Look over the grid; Enter or a double-click opens the full viewer. Arrow keys move, ⇧ extends the selection.',
    keys: ['Space', 'Enter', '←↑→↓']
  },
  {
    targets: ['[data-zone="inspector"]', '#ck-grid'],
    title: 'Rate and cull',
    body: '0–5 sets stars, P picks, X rejects, U clears the flag, 6–9 add colour labels — in the grid, Quick Look and the viewer.',
    keys: ['0–5', 'P', 'X', '6–9']
  },
  {
    targets: ['#ck-search'],
    title: 'Search everything',
    body: 'Words, people, places and dates — or rules like rating:>=4 year:2025. Search runs on this Mac.',
    keys: [`${mod}K`]
  },
  {
    targets: ['header [aria-label^="Go to"]', '#ck-sidebar'],
    title: 'Go to any folder',
    body: 'Type part of a folder name or paste a path to jump there. ⌥↑ / ⌥↓ step through folders, ⌥← goes to the enclosing one.',
    keys: [`${mod}G`, '⌥↑', '⌥↓']
  },
  {
    targets: ['#ck-sidebar [data-label="People"]', '#ck-sidebar [data-label="Places"]', '#ck-sidebar'],
    title: 'People and places',
    body: 'Faces are recognised on this Mac and grouped into people; the Map shows where photos were taken.',
    keys: [`${mod}4`]
  },
  {
    targets: ['[data-tour="safety"]'],
    title: 'What’s safe',
    body: 'Sidecars, catalog backups, offline mode and today’s network requests at a glance. Deleted photos stay in Recently Deleted for 30 days.',
    keys: []
  }
]

function findTarget(step: Step): DOMRect | null {
  for (const sel of step.targets) {
    const el = document.querySelector(sel)
    const r = el?.getBoundingClientRect()
    if (r && r.width > 4 && r.height > 4) return r
  }
  return null
}

export async function finishTour(): Promise<void> {
  useApp.getState().set('tour', false)
  await rpc('settings.set', { key: 'app.tourDone', value: true }).catch(logged('tour.done'))
}

const PAD = 6
const CARD_W = 340

function cardPosition(r: DOMRect | null): { left: number; top: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (!r) return { left: (vw - CARD_W) / 2, top: vh / 2 - 110 }
  const clampX = (x: number) => Math.max(12, Math.min(vw - CARD_W - 12, x))
  // Beside tall narrow targets (sidebar, inspector), else below / above.
  if (r.height > vh * 0.5 && r.width < vw * 0.4) {
    const right = r.right + PAD + 14
    return { left: right + CARD_W < vw ? right : clampX(r.left - CARD_W - PAD - 14), top: Math.max(60, Math.min(vh - 240, r.top + 40)) }
  }
  if (r.height > vh * 0.5) return { left: clampX(r.left + r.width / 2 - CARD_W / 2), top: Math.max(60, r.top + r.height / 2 - 110) }
  const below = r.bottom + PAD + 12
  return { left: clampX(r.left + r.width / 2 - CARD_W / 2), top: below + 220 < vh ? below : Math.max(12, r.top - PAD - 232) }
}

export function Tour() {
  const [i, setI] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const step = TOUR_STEPS[i]
  const last = i === TOUR_STEPS.length - 1

  const measure = useCallback(() => setRect(findTarget(TOUR_STEPS[i])), [i])
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- measures the spotlight target in the DOM (external system) before paint
    measure()
    // Targets may mount a frame later (inspector, lazily rendered sidebar sections).
    const t = window.setTimeout(measure, 120)
    window.addEventListener('resize', measure)
    return () => {
      window.clearTimeout(t)
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        void finishTour()
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault()
        if (last) void finishTour()
        else setI(i + 1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setI(Math.max(0, i - 1))
      }
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [i, last])

  const pos = cardPosition(rect)
  return (
    <div className="fixed inset-0 z-[80]" role="dialog" aria-modal aria-label="Tour">
      {rect ? (
        <div
          className="pointer-events-none absolute rounded-lg ring-2 ring-accent transition-all duration-200"
          style={{
            left: rect.left - PAD,
            top: rect.top - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)'
          }}
        />
      ) : (
        <div className="absolute inset-0 bg-black/55" />
      )}
      <div
        className="absolute rounded-xl border border-line bg-panel p-4 text-[13px] text-fg shadow-2xl"
        style={{ left: pos.left, top: pos.top, width: CARD_W }}
        aria-live="polite"
      >
        <div className="mb-1 flex items-start gap-2">
          <h2 className="flex-1 text-[15px] font-semibold">{step.title}</h2>
          <button aria-label="Skip tour" title="Skip tour (Esc)" className="text-faint hover:text-fg" onClick={() => void finishTour()}>
            <X size={14} />
          </button>
        </div>
        <p className="leading-relaxed text-muted">{step.body}</p>
        {step.keys.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {step.keys.map((k) => (
              <kbd key={k} className="rounded border border-line bg-elev px-1.5 py-px font-mono text-[11px] text-fg">
                {k}
              </kbd>
            ))}
          </div>
        )}
        <div className="mt-4 flex items-center">
          <div className="flex flex-1 gap-1.5" aria-label={`Step ${i + 1} of ${TOUR_STEPS.length}`}>
            {TOUR_STEPS.map((_, k) => (
              <span key={k} className={cx('h-1.5 w-1.5 rounded-full', k === i ? 'bg-accent' : 'bg-line')} />
            ))}
          </div>
          {i > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setI(i - 1)}>
              Back
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            className="ml-1.5"
            autoFocus
            onClick={() => {
              if (last) void finishTour()
              else setI(i + 1)
            }}
          >
            {last ? 'Done' : 'Next'}
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Renders the tour when requested, and starts it once on its own: first-run done, at least one folder in the
 * library, tour not yet shown.
 */
export function TourHost() {
  const open = useApp((s) => s.tour)
  const booted = useApp((s) => s.booted)
  useEffect(() => {
    if (!booted) return
    let timer = 0
    let done = false
    const check = async () => {
      if (done) return
      try {
        const s = await rpc('settings.getAll', {})
        if (!s['app.firstRunDone'] || s['app.tourDone']) return
        const roots = await rpc('library.listRoots', {})
        if (!roots.some((r) => r.status !== 'removed')) return
        done = true
        window.clearTimeout(timer)
        // Let the first thumbnails arrive so the spotlight lands on real photos.
        timer = window.setTimeout(() => {
          const st = useApp.getState()
          // Still in the first-run sheet: its "Start" sets app.firstRunDone again, which re-runs this check.
          if (document.querySelector('[data-first-run]')) done = false
          else if (!st.tour && !st.viewerOpen) st.set('tour', true)
        }, 2500)
      } catch {
        /* core not ready: the next library / settings change retries */
      }
    }
    void check()
    const offs = [onEvent('library.changed', () => void check()), onEvent('settings.changed', ({ key }) => key === 'app.firstRunDone' && void check())]
    return () => {
      offs.forEach((o) => o())
      window.clearTimeout(timer)
    }
  }, [booted])
  return open ? <Tour /> : null
}

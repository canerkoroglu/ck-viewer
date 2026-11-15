import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ScanSearch, Sparkles, X } from 'lucide-react'
import { SIMILAR_MIN_SCORE } from '@shared/contract/search'
import type { Source } from '@shared/query'
import { fmtCount } from '../../lib/format'
import { rpc } from '../../lib/rpc'
import { logged, reportError } from '../../lib/report'
import { thumbUrl } from '../../lib/thumb'
import { useApp } from '../../stores/app'
import { Button, cx } from '../../components/ui'
import { useSemanticStatus } from './status'

/**
 * Results header for ranked sources (mounted above the grid by the shell): what was searched, how it was ranked,
 * index coverage, and a relevance/similarity slider that re-runs the query with a new floor.
 */

type Ranked = Extract<Source, { kind: 'semantic' | 'similar' }>

function useFloorSlider(src: Ranked, initial: number): [number, (v: number) => void] {
  const [value, setValue] = useState(initial)
  const timer = useRef<number | undefined>(undefined)
  // A new default floor (status arrived, other mode) moves the slider.
  const [seenInitial, setSeenInitial] = useState(initial)
  if (seenInitial !== initial) {
    setSeenInitial(initial)
    setValue(initial)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const change = (v: number) => {
    setValue(v)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const st = useApp.getState()
      st.go({ view: 'browse', source: { ...src, minScore: v }, label: st.nav.label }, false)
    }, 300)
  }
  return [value, change]
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  hint
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  hint: string
}) {
  return (
    <label className="flex items-center gap-2 text-[12px] text-muted" title={hint}>
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-36 accent-[var(--color-accent)]"
        aria-label={label}
      />
      <span className="w-9 text-right tabular-nums text-fg">{Math.round(value * 100)}%</span>
    </label>
  )
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 border-b border-dashed border-accent/50 bg-accent/5 px-3 py-1.5 text-[13px]">
      {children}
    </div>
  )
}

function Clear() {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="ml-auto"
      onClick={() => useApp.getState().go({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: 'All Photos' })}
    >
      <X size={12} /> Clear
    </Button>
  )
}

function SemanticHeader({ src }: { src: Extract<Source, { kind: 'semantic' }> }) {
  const total = useApp((s) => s.total)
  const status = useSemanticStatus()
  const [value, change] = useFloorSlider(src, src.minScore ?? status?.minScore ?? 0.07)
  const partial = status && status.enabled && status.pending > 0
  return (
    <Frame>
      <span className="flex items-center gap-1.5">
        <Sparkles size={14} className="text-accent" />
        <span className="text-muted">Semantic search</span>
        <span className="font-medium text-fg">“{src.text}”</span>
        <span className="text-muted">· {fmtCount(total)} matches</span>
      </span>
      <Slider
        label="Relevance"
        value={value}
        min={0}
        max={0.25}
        step={0.005}
        onChange={change}
        hint="Hide results below this image–text similarity. Lower shows more, looser matches."
      />
      {partial && (
        <span className="text-[12px] text-warn">
          Indexed {fmtCount(status.indexed)} of {fmtCount(status.total)} photos — results grow as indexing continues
        </span>
      )}
      <Clear />
    </Frame>
  )
}

function SimilarHeader({ src }: { src: Extract<Source, { kind: 'similar' }> }) {
  const total = useApp((s) => s.total)
  const label = useApp((s) => s.queryLabel)
  const refs = useMemo(() => (src.photoIds?.length ? src.photoIds : [src.photoId]), [src.photoIds, src.photoId])
  const [mode, setMode] = useState<'embedding' | 'visual' | null>(null)
  const [tv, setTv] = useState(0)
  useEffect(() => {
    let alive = true
    void rpc('search.status', { photoIds: refs.slice(0, 1000) })
      .then((s) => alive && setMode(s.embeddedOf > 0 ? 'embedding' : 'visual'))
      .catch((e: unknown) => {
        reportError('search.similarStatus', e)
        if (alive) setMode('visual')
      })
    void rpc('photo.detail', { id: refs[0] })
      .then((d) => alive && setTv(d.tv))
      .catch(logged('search.similarDetail'))
    return () => {
      alive = false
    }
  }, [refs])
  const floorDefault = SIMILAR_MIN_SCORE[mode ?? 'embedding']
  const [value, change] = useFloorSlider(src, src.minScore ?? floorDefault)
  return (
    <Frame>
      <span className="flex items-center gap-2">
        <img src={thumbUrl(refs[0], 160, tv)} alt="" className="h-7 w-7 rounded object-cover" />
        <ScanSearch size={14} className="text-accent" />
        <span className="font-medium text-fg">{label ?? (refs.length > 1 ? `Similar to ${refs.length} photos` : 'Similar photos')}</span>
        <span className="text-muted">· {fmtCount(total)} photos</span>
        {mode && (
          <span
            className={cx(
              'flex items-center gap-1 rounded border border-dashed px-1.5 text-[11px]',
              mode === 'embedding' ? 'border-accent/60 text-accent' : 'border-line text-muted'
            )}
            title={
              mode === 'embedding'
                ? 'Ranked by SigLIP 2 image embeddings (content and composition)'
                : 'Ranked by perceptual hash and colour (turn on semantic search for content-aware results)'
            }
          >
            {mode === 'embedding' && <Sparkles size={10} />}
            {mode === 'embedding' ? 'AI similarity' : 'Visual similarity'}
          </span>
        )}
      </span>
      <Slider
        label="Similarity"
        value={value}
        min={mode === 'visual' ? 0.6 : 0.3}
        max={mode === 'visual' ? 1 : 0.99}
        step={0.01}
        onChange={change}
        hint="Hide photos less similar than this."
      />
      <Clear />
    </Frame>
  )
}

/** Header above the grid for semantic / similar results; renders nothing for other sources. */
export function SemanticResultsHeader() {
  const nav = useApp((s) => s.nav)
  if (nav.view !== 'browse') return null
  const src = nav.source
  if (src.kind === 'semantic') return <SemanticHeader key={src.text} src={src} />
  if (src.kind === 'similar') return <SimilarHeader key={`${src.photoId}:${src.photoIds?.length ?? 0}`} src={src} />
  return null
}

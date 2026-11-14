import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Layers, Loader2, Play, RotateCcw, Trash2, X, ZoomIn } from 'lucide-react'
import type { Flag, PhotoDetailDTO, TileDTO } from '@shared/types'
import type { FocusPhotoDTO } from '@shared/contract/people'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { regionUrl, thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { isTypingTarget } from '../../lib/dom'
import { useApp } from '../../stores/app'
import { Button, Empty, Kbd, Progress, Stars, Toggle, cx } from '../../components/ui'
import { fitUrl, hiResUrl } from '../viewer/media'
import { warmAround } from '../viewer/prefetch'
import { EMPTY_CULL, cullProgress, firstUnreviewed, idsWith, sessionKey, stepIndex, type CullProgress, type Mark } from './logic'
import { sessionOf, useCull } from './store'
import { STACK_LABEL } from './stacks'
import { startCull } from './actions'

/**
 * Pick/reject culling mode (view `cull`): one big image of the current photo of the open query (a snapshot of the
 * grid, the selection, or a stack), ↑ pick · ↓ reject · → skip · ← back, 0–5 rate, Z 100 %, face/eye focus crops
 * with sharpness, progress "n of N reviewed" (picked, rejected or skipped in this session), "only unreviewed",
 * auto-advance, Cmd+Z undo (an undone flag makes the photo unreviewed again), finishing screen. The next two photos
 * are pre-loaded. Keys are handled here: App.tsx's rating keys only run in browse-like views.
 */

const DETAIL_CAP = 200
const details = new Map<number, Promise<PhotoDetailDTO | null>>()
const focusData = new Map<number, Promise<FocusPhotoDTO | null>>()
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  onEvent('photo.changed', ({ ids }) => ids.forEach((i) => (details.delete(i), focusData.delete(i))))
  onEvent('people.changed', () => focusData.clear())
  onEvent('library.changed', () => (details.clear(), focusData.clear()))
}

function cap<T>(m: Map<number, T>): void {
  while (m.size > DETAIL_CAP) m.delete(m.keys().next().value!)
}

function detailOf(id: number): Promise<PhotoDetailDTO | null> {
  wire()
  let p = details.get(id)
  if (!p) {
    p = rpc('photo.detail', { id }).catch(() => null)
    details.set(id, p)
    cap(details)
  }
  return p
}

/** Focus rows for `ids`, one request for the ones not cached yet. */
function focusOf(ids: number[]): Promise<(FocusPhotoDTO | null)[]> {
  wire()
  const missing = ids.filter((id) => !focusData.has(id))
  if (missing.length) {
    const batch = rpc('people.focus', { ids: missing }).catch(() => [] as FocusPhotoDTO[])
    for (const id of missing)
      focusData.set(
        id,
        batch.then((rows) => rows.find((r) => r.photoId === id) ?? null)
      )
    cap(focusData)
  }
  return Promise.all(ids.map((id) => focusData.get(id)!))
}

function useAsync<T>(id: number | null, load: (id: number) => Promise<T | null>, rev: number): T | null {
  const [st, setSt] = useState<{ id: number; v: T | null } | null>(null)
  useEffect(() => {
    if (id === null) return
    let live = true
    void load(id).then((v) => live && setSt({ id, v }))
    return () => {
      live = false
    }
  }, [id, rev]) // eslint-disable-line react-hooks/exhaustive-deps
  return st && st.id === id ? st.v : null
}

/** All ids of the open query (≤ 100k ints), refetched when the query changes. */
function useQueryIds(queryId: string | null, total: number): number[] | null {
  const [st, setSt] = useState<{ queryId: string; total: number; ids: number[] } | null>(null)
  useEffect(() => {
    if (!queryId) return
    let live = true
    void rpc('query.ids', { queryId })
      .then((ids) => live && setSt({ queryId, total, ids }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [queryId, total])
  return st && st.queryId === queryId ? st.ids : null
}

interface Ctx {
  key: string
  list: number[]
  index: number
}

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info') => useApp.getState().toast(m, kind)

function moveTo(ctx: Ctx, i: number): void {
  if (i < 0 || i >= ctx.list.length) return
  useApp.getState().select(ctx.list[i], i, 'single')
}

/** Next photo after `from` (only unreviewed when filtered, wrapping to earlier unreviewed ones); none → finishing screen. */
function advance(ctx: Ctx, from = ctx.index): void {
  const marks = sessionOf(ctx.key).marks
  const only = useCull.getState().onlyUnreviewed
  let next = stepIndex(ctx.list, marks, from, 1, only)
  if (next < 0 && only) next = firstUnreviewed(ctx.list, marks, 0)
  if (next < 0) return useCull.getState().setFinished(ctx.key)
  moveTo(ctx, next)
}

async function flagCurrent(ctx: Ctx, flag: Flag): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  const { dispatch, autoAdvance } = useCull.getState()
  dispatch(ctx.key, { type: 'flag', id, flag })
  if (autoAdvance) advance(ctx)
  try {
    await rpc('photo.setFlag', { sel: { include: [id] }, flag })
  } catch (e) {
    dispatch(ctx.key, { type: 'unmark', id })
    toast(errMessage(e), 'error')
  }
}

function skipCurrent(ctx: Ctx): void {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  useCull.getState().dispatch(ctx.key, { type: 'skip', id })
  advance(ctx)
}

async function unflagCurrent(ctx: Ctx): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  const wasFlag = sessionOf(ctx.key).marks[id] !== 'skip'
  useCull.getState().dispatch(ctx.key, { type: 'unmark', id })
  if (wasFlag) await rpc('photo.setFlag', { sel: { include: [id] }, flag: null }).catch((e: unknown) => toast(errMessage(e), 'error'))
}

async function rateCurrent(ctx: Ctx, rating: number): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id !== undefined) await rpc('photo.setRating', { sel: { include: [id] }, rating }).catch((e: unknown) => toast(errMessage(e), 'error'))
}

/** Rejected photos of the session plus RAW/JPEG partners that are not in the list themselves (same capture). */
async function trashRejects(ctx: Ctx): Promise<void> {
  const rejects = idsWith(ctx.list, sessionOf(ctx.key).marks, 'reject')
  if (!rejects.length) return toast('No rejects to move to the Trash')
  const inList = new Set(ctx.list)
  const extra = (await rpc('stacks.partners', { ids: rejects, kinds: ['raw_jpeg'] }).catch(() => [] as number[])).filter((id) => !inList.has(id))
  const r = await native('shell.trash', { ids: [...rejects, ...extra] })
  if (r) toast(`Moved ${r.trashed} to Trash${r.failed ? ` (${r.failed} failed)` : ''}`, r.failed ? 'error' : 'success')
}

function showPicks(ctx: Ctx): void {
  const picks = idsWith(ctx.list, sessionOf(ctx.key).marks, 'pick')
  useApp.getState().go({ view: 'browse', source: { kind: 'ids', ids: picks, label: 'Picks' }, label: 'Picks' })
}

const MARK_STYLE: Record<Mark, { label: string; cls: string }> = {
  pick: { label: 'Pick', cls: 'bg-ok text-white' },
  reject: { label: 'Reject', cls: 'bg-err text-white' },
  skip: { label: 'Skipped', cls: 'bg-elev text-muted' }
}

export function CullView() {
  const nav = useApp((s) => s.nav)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const queryId = useApp((s) => s.queryId)
  const total = useApp((s) => s.total)
  const focusIndex = useApp((s) => s.focusIndex)
  const focusId = useApp((s) => s.focusId)
  const key = useMemo(() => sessionKey([nav.source, filters, search]), [nav.source, filters, search])
  const session = useCull((s) => s.sessions[key]) ?? EMPTY_CULL
  const autoAdvance = useCull((s) => s.autoAdvance)
  const onlyUnreviewed = useCull((s) => s.onlyUnreviewed)
  const finished = useCull((s) => s.finished === key)
  const list = useQueryIds(queryId, total)
  const version = useTilesVersion()
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null)
  // Take keyboard focus from the sidebar tree (its arrow keys would navigate away).
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => root.current?.focus(), [])

  const index = list ? Math.max(0, Math.min(list.length - 1, focusIndex)) : 0
  const id = list?.[index] ?? null
  const ctx = useRef<Ctx>({ key, list: [], index: 0 })
  ctx.current = { key, list: list ?? [], index }

  useEffect(() => tiles.ensure(index - 40, index + 40), [index, queryId])
  useEffect(() => setZoom(null), [id])
  useEffect(() => () => useCull.getState().setFinished(null), [])

  // Start at the first unreviewed photo when entering.
  const positioned = useRef<string | null>(null)
  useEffect(() => {
    if (!list || !list.length || positioned.current === key) return
    positioned.current = key
    if (focusId !== null && list[focusIndex] === focusId) return
    const i = firstUnreviewed(list, sessionOf(key).marks, 0)
    moveTo(ctx.current, i < 0 ? 0 : i)
  }, [list, key]) // eslint-disable-line react-hooks/exhaustive-deps

  // Follow flag changes made elsewhere (Cmd+Z undo, inspector): reviewed marks stay in sync with the catalog.
  useEffect(() => {
    const s = sessionOf(key)
    const watch = new Set([...Object.keys(s.marks), ...Object.keys(s.pending)].map(Number))
    for (const pid of watch) {
      const i = tiles.indexOf(pid)
      const t = i === undefined ? undefined : tiles.get(i)
      if (t?.id === pid) useCull.getState().dispatch(key, { type: 'observe', id: pid, flag: t.flag })
    }
  }, [version, key])

  // Pre-load the next two photos (and their focus data).
  const upcoming = useMemo(() => {
    if (!list) return []
    const out: number[] = []
    let i = index
    while (out.length < 2) {
      i = stepIndex(list, session.marks, i, 1, onlyUnreviewed)
      if (i < 0) break
      out.push(i)
    }
    return out
  }, [list, index, session.marks, onlyUnreviewed])
  useEffect(() => {
    if (!list || id === null) return
    warmAround(index, upcoming, zoom ? (upcoming[0] ?? null) : null)
    for (const i of upcoming) void detailOf(list[i])
    void focusOf([id, ...upcoming.map((i) => list[i])])
  }, [id, upcoming, zoom]) // eslint-disable-line react-hooks/exhaustive-deps

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const st = useApp.getState()
      if (st.nav.view !== 'cull' || st.viewerOpen || st.quickLook || st.palette || st.goto || st.shortcuts) return
      const c = ctx.current
      const cull = useCull.getState()
      if (cull.finished === c.key) {
        if (e.key === 'Escape') return void (e.preventDefault(), cull.setFinished(null))
        return
      }
      if (!c.list.length) return
      const k = e.key
      if (k === 'ArrowUp' || k === 'p' || k === 'P') return void (e.preventDefault(), flagCurrent(c, 'pick'))
      if (k === 'ArrowDown' || k === 'x' || k === 'X') return void (e.preventDefault(), flagCurrent(c, 'reject'))
      if (k === 'ArrowRight') return void (e.preventDefault(), skipCurrent(c))
      if (k === 'ArrowLeft') return void (e.preventDefault(), moveTo(c, c.index - 1))
      if (k === 'u' || k === 'U') return void unflagCurrent(c)
      if (/^[0-5]$/.test(k)) return void (e.preventDefault(), rateCurrent(c, Number(k)))
      if (k === 'z' || k === 'Z') return void setZoom((z) => (z ? null : { x: -1, y: -1 }))
      if (k === 'Home') return void (e.preventDefault(), moveTo(c, 0))
      if (k === 'End') return void (e.preventDefault(), moveTo(c, c.list.length - 1))
      if (k === 'Enter') {
        e.preventDefault()
        return st.set('viewerOpen', true)
      }
      if (k === 'Escape') {
        e.preventDefault()
        if (zoomRef.current) return setZoom(null)
        return st.goBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const progress = list ? cullProgress(list, session.marks) : null
  const tile = list ? tiles.get(index) : undefined
  const t = tile && tile.id === id ? tile : undefined

  return (
    <div ref={root} tabIndex={-1} className="flex h-full flex-col bg-bg outline-none">
      <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-panel px-3 text-[12px]">
        <Button size="sm" variant="ghost" onClick={() => useApp.getState().goBack()} title="Back to the grid (Esc)">
          <ArrowLeft size={12} /> Done
        </Button>
        <div className="min-w-0 max-w-[260px] truncate font-medium" title={nav.label}>
          {nav.label}
        </div>
        {progress && (
          <div className="flex min-w-[220px] flex-1 items-center gap-2">
            <div className="w-40">
              <Progress value={progress.total ? progress.reviewed / progress.total : 0} />
            </div>
            <span className="tabular text-muted">
              {progress.reviewed.toLocaleString()} of {progress.total.toLocaleString()} reviewed
            </span>
            <span className="tabular text-ok">{progress.picks} picks</span>
            <span className="tabular text-err">{progress.rejects} rejects</span>
          </div>
        )}
        <label className="flex items-center gap-1.5 text-muted">
          <Toggle checked={onlyUnreviewed} onChange={(v) => useCull.getState().setPref('onlyUnreviewed', v)} label="Only unreviewed" /> Only unreviewed
        </label>
        <label className="flex items-center gap-1.5 text-muted">
          <Toggle checked={autoAdvance} onChange={(v) => useCull.getState().setPref('autoAdvance', v)} label="Auto-advance" /> Auto-advance
        </label>
        <Button size="sm" variant="ghost" onClick={() => useCull.getState().setFinished(key)} disabled={!progress?.reviewed}>
          Finish…
        </Button>
      </header>
      <div className="relative min-h-0 flex-1">
        {!list ? (
          <div className="flex h-full items-center justify-center text-muted">
            <Loader2 size={16} className="animate-spin" />
          </div>
        ) : !list.length ? (
          <Empty title="Nothing to cull">This view has no photos. Pick a folder, album or search first.</Empty>
        ) : finished && progress ? (
          <FinishScreen ctx={ctx.current} progress={progress} />
        ) : id !== null ? (
          <Stage id={id} t={t} mark={session.marks[id] ?? null} zoom={zoom} setZoom={setZoom} position={`${index + 1} / ${list.length}`} />
        ) : null}
      </div>
      {list && list.length > 0 && !finished && id !== null && <FocusStrip id={id} t={t} rev={version} />}
      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-[11px] text-muted">
        <span className="flex items-center gap-1">
          <Kbd>
            <ArrowUp size={10} />
          </Kbd>
          Pick
        </span>
        <span className="flex items-center gap-1">
          <Kbd>
            <ArrowDown size={10} />
          </Kbd>
          Reject
        </span>
        <span className="flex items-center gap-1">
          <Kbd>
            <ArrowRight size={10} />
          </Kbd>
          Skip
        </span>
        <span className="flex items-center gap-1">
          <Kbd>
            <ArrowLeft size={10} />
          </Kbd>
          Back
        </span>
        <span className="flex items-center gap-1">
          <Kbd>0–5</Kbd> Rate
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Z</Kbd> 100 %
        </span>
        <span className="flex items-center gap-1">
          <Kbd>U</Kbd> Unflag
        </span>
        <span className="flex items-center gap-1">
          <Kbd>⌘Z</Kbd> Undo
        </span>
      </footer>
    </div>
  )
}

function Stage({
  id,
  t,
  mark,
  zoom,
  setZoom,
  position
}: {
  id: number
  t: TileDTO | undefined
  mark: Mark | null
  zoom: { x: number; y: number } | null
  setZoom: (z: { x: number; y: number } | null) => void
  position: string
}) {
  const d = useAsync(id, detailOf, t?.tv ?? 0)
  const focus = useAsync(id, (i) => focusOf([i]).then((r) => r[0]), t?.tv ?? 0)
  const fit = d ? (d.mt === 'video' ? thumbUrl(id, 640, d.tv) : fitUrl(d)) : null
  const hi = d && d.mt !== 'video' ? (hiResUrl(d) ?? fit) : null
  const [loaded, setLoaded] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [nat, setNat] = useState<{ src: string; w: number; h: number } | null>(null)
  const drag = useRef<{ x: number; y: number; l: number; t: number } | null>(null)

  // Zoom target: the clicked point, else the sharpest face, else the centre.
  const target = useMemo(() => {
    if (!zoom) return null
    if (zoom.x >= 0) return zoom
    const best = focus?.faces.reduce<FocusPhotoDTO['faces'][number] | null>((b, f) => (f.focus !== null && (!b || (b.focus ?? -1) < f.focus) ? f : b), null)
    return best ? { x: best.box.x + best.box.w / 2, y: best.box.y + best.box.h / 2 } : { x: 0.5, y: 0.5 }
  }, [zoom, focus])

  useEffect(() => {
    const el = scroller.current
    if (!el || !target || !nat || nat.src !== hi) return
    const dpr = window.devicePixelRatio || 1
    el.scrollLeft = Math.max(0, (nat.w / dpr) * target.x - el.clientWidth / 2)
    el.scrollTop = Math.max(0, (nat.h / dpr) * target.y - el.clientHeight / 2)
  }, [target, nat, hi])

  const onFitClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    // object-contain: map the click into the displayed image rectangle.
    const iw = e.currentTarget.naturalWidth || 1
    const ih = e.currentTarget.naturalHeight || 1
    const s = Math.min(r.width / iw, r.height / ih)
    const ox = (r.width - iw * s) / 2
    const oy = (r.height - ih * s) / 2
    const x = (e.clientX - r.left - ox) / (iw * s)
    const y = (e.clientY - r.top - oy) / (ih * s)
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) setZoom({ x, y })
  }

  const dpr = window.devicePixelRatio || 1
  return (
    <div className="absolute inset-0 bg-black">
      {zoom && hi ? (
        <div
          ref={scroller}
          className="h-full w-full cursor-grab overflow-auto active:cursor-grabbing"
          onMouseDown={(e) => {
            const el = scroller.current
            if (el) drag.current = { x: e.clientX, y: e.clientY, l: el.scrollLeft, t: el.scrollTop }
          }}
          onMouseMove={(e) => {
            const el = scroller.current
            const g = drag.current
            if (!el || !g || !(e.buttons & 1)) return
            el.scrollLeft = g.l - (e.clientX - g.x)
            el.scrollTop = g.t - (e.clientY - g.y)
          }}
          onMouseUp={() => (drag.current = null)}
          onDoubleClick={() => setZoom(null)}
        >
          <img
            src={hi}
            alt=""
            draggable={false}
            onLoad={(e) => setNat({ src: hi, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            style={nat && nat.src === hi ? { width: nat.w / dpr, height: nat.h / dpr, maxWidth: 'none' } : { maxWidth: 'none', visibility: 'hidden' }}
          />
        </div>
      ) : (
        <>
          <img src={thumbUrl(id, 640, t?.tv ?? d?.tv ?? 0)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain p-3 blur-[1px]" />
          {fit && (
            <img
              key={fit}
              src={fit}
              alt=""
              draggable={false}
              onLoad={() => setLoaded(fit)}
              onClick={onFitClick}
              title="Click to zoom to 100 % here (Z)"
              className={cx(
                'absolute inset-0 h-full w-full cursor-zoom-in object-contain p-3 transition-opacity duration-100',
                loaded === fit ? 'opacity-100' : 'opacity-0'
              )}
            />
          )}
        </>
      )}
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
        {mark && (
          <span className={cx('rounded px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wide', MARK_STYLE[mark].cls)}>{MARK_STYLE[mark].label}</span>
        )}
        {t?.flag && t.flag !== mark && (
          <span className={cx('rounded px-2 py-0.5 text-[11px] font-semibold uppercase', t.flag === 'pick' ? 'bg-ok/60 text-white' : 'bg-err/60 text-white')}>
            {t.flag}
          </span>
        )}
        {d?.mt === 'video' && (
          <span className="flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
            <Play size={10} fill="white" /> Video
          </span>
        )}
        {zoom && (
          <span className="flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
            <ZoomIn size={11} /> 100 %
          </span>
        )}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 flex flex-col items-end gap-1 text-[11px] text-white/80 drop-shadow">
        <span className="tabular">{position}</span>
        {t && <span className="max-w-[320px] truncate">{t.name}</span>}
        {t && <span>{fmtTaken(t.taken)}</span>}
        {t && t.rating > 0 && <Stars value={t.rating} size={11} />}
      </div>
      {t?.stackHead && t.stackKind && t.stackId !== undefined && (
        <button
          className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 text-[11px] text-white hover:bg-black/90"
          onClick={() => void startCull(t.stackId)}
          title="Review every photo of this stack"
        >
          <Layers size={12} /> {STACK_LABEL[t.stackKind]} · {t.stackCount} — Cull this stack
        </button>
      )}
    </div>
  )
}

function Bar({ value }: { value: number | null }) {
  const v = value ?? 0
  const tone = v >= 0.75 ? 'bg-ok' : v >= 0.45 ? 'bg-warn' : 'bg-err'
  return (
    <div className="flex items-center gap-1.5" title="Focus (Laplacian sharpness)">
      <div className="h-1.5 w-14 overflow-hidden rounded bg-line">
        <div className={cx('h-full', value === null ? 'bg-faint' : tone)} style={{ width: `${Math.round(v * 100)}%` }} />
      </div>
      <span className="w-8 text-[10px] text-muted tabular">{value === null ? '—' : `${Math.round(v * 100)}%`}</span>
    </div>
  )
}

/** Face/eye focus crops and sharpness of the current photo (people.focus). */
function FocusStrip({ id, t, rev }: { id: number; t: TileDTO | undefined; rev: number }) {
  const data = useAsync(id, (i) => focusOf([i]).then((r) => r[0]), t?.tv ?? rev)
  const blur = data?.blur ?? null
  return (
    <div className="flex h-[118px] shrink-0 items-center gap-4 overflow-x-auto border-t border-line bg-panel px-3">
      <div className="w-36 shrink-0 text-[12px]">
        <div className="text-muted">Sharpness</div>
        <div className={cx('text-[18px] font-semibold tabular', blur === null ? 'text-faint' : blur < 40 ? 'text-err' : blur < 120 ? 'text-warn' : 'text-ok')}>
          {blur === null ? '—' : Math.round(blur)}
        </div>
        <div className="text-[11px] text-faint">{blur === null ? 'not measured yet' : blur < 40 ? 'looks blurry' : 'whole image'}</div>
        {data?.focus !== null && data?.focus !== undefined && (
          <div className="mt-1 flex items-center gap-1 text-[11px] text-muted">
            Faces <Bar value={data.focus} />
          </div>
        )}
      </div>
      {!data ? (
        <span className="text-[12px] text-faint">Checking faces…</span>
      ) : !data.faces.length ? (
        <span className="text-[12px] text-faint">No faces — judge by the image sharpness.</span>
      ) : (
        data.faces.map((f) => (
          <div key={f.id} className="flex shrink-0 flex-col gap-1">
            <div className="flex gap-1">
              <img src={regionUrl(id, f.box, 180)} alt="" className="h-[78px] w-[78px] rounded object-cover" draggable={false} />
              {f.eyes.length === 2 && (
                <div className="flex flex-col gap-1">
                  {f.eyes.map((e, i) => (
                    <img key={i} src={regionUrl(id, e, 120)} alt="" className="h-[37px] w-[37px] rounded object-cover" draggable={false} />
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="max-w-[70px] truncate text-[11px] text-muted">{f.personName ?? ''}</span>
              <Bar value={f.focus} />
            </div>
          </div>
        ))
      )}
    </div>
  )
}

function FinishScreen({ ctx, progress }: { ctx: Ctx; progress: CullProgress }) {
  const remaining = progress.total - progress.reviewed
  const close = () => useCull.getState().setFinished(null)
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-ok/20 text-ok">
        <Check size={22} />
      </div>
      <div className="text-[17px] font-semibold">{remaining ? 'Culling paused' : 'All photos reviewed'}</div>
      <div className="grid grid-cols-4 gap-6 text-[12px]">
        {[
          ['Reviewed', `${progress.reviewed} of ${progress.total}`, 'text-fg'],
          ['Picks', String(progress.picks), 'text-ok'],
          ['Rejects', String(progress.rejects), 'text-err'],
          ['Skipped', String(progress.skipped), 'text-muted']
        ].map(([k, v, c]) => (
          <div key={k}>
            <div className={cx('text-[20px] font-semibold tabular', c)}>{v}</div>
            <div className="text-muted">{k}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="primary" disabled={!progress.picks} onClick={() => showPicks(ctx)}>
          <Check size={13} /> Show picks
        </Button>
        <Button variant="danger" disabled={!progress.rejects} onClick={() => void trashRejects(ctx)}>
          <Trash2 size={13} /> Trash rejects…
        </Button>
        {remaining > 0 && (
          <Button
            onClick={() => {
              close()
              const i = firstUnreviewed(ctx.list, sessionOf(ctx.key).marks, 0)
              if (i >= 0) moveTo(ctx, i)
            }}
          >
            Review {remaining} unreviewed
          </Button>
        )}
        <Button variant="ghost" onClick={close}>
          <X size={13} /> Keep culling
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            useCull.getState().dispatch(ctx.key, { type: 'reset' })
            close()
            moveTo(ctx, 0)
          }}
        >
          <RotateCcw size={13} /> Start over
        </Button>
      </div>
      <div className="max-w-md text-[12px] text-faint">
        Flags are saved as you go. "Trash rejects" also moves the RAW (or JPEG) partner of a rejected RAW+JPEG pair; you confirm before anything moves.
      </div>
    </div>
  )
}

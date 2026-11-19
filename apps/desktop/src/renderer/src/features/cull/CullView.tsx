import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Loader2 } from 'lucide-react'
import { t as tr } from '@shared/i18n'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { useApp } from '../../stores/app'
import { Empty } from '../../components/ui'
import { warmAround } from '../viewer/prefetch'
import { moveTo, type CullCtx } from './control'
import { CullHeader } from './CullHeader'
import { detailOf, focusOf, useQueryIds, useZoom } from './data'
import { FinishScreen } from './FinishScreen'
import { FocusStrip } from './FocusStrip'
import { KeyHints } from './KeyHints'
import { useCullKeys, type CullKeyTarget } from './keys'
import { EMPTY_CULL, cullProgress, firstUnreviewed, sessionKey, upcomingIndices } from './logic'
import { Stage } from './Stage'
import { sessionOf, useCull } from './store'

/**
 * Pick/reject culling mode (view `cull`): one big image of the current photo of the open query (a snapshot of the
 * grid, the selection, or a stack), ↑ pick · ↓ reject · → skip · ← back, 0–5 rate, Z 100 %, face/eye focus crops
 * with sharpness, progress "n of N reviewed" (picked, rejected or skipped in this session), "only unreviewed",
 * auto-advance, Cmd+Z undo (an undone flag makes the photo unreviewed again), finishing screen. The next two photos
 * are pre-loaded. Keys are handled here (`useCullKeys`): App.tsx's rating keys only run in browse-like views.
 */
export function CullView() {
  const nav = useApp((s) => s.nav)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const queryId = useApp((s) => s.queryId)
  const total = useApp((s) => s.total)
  const focusIndex = useApp((s) => s.focusIndex)
  const key = useMemo(() => sessionKey([nav.source, filters, search]), [nav.source, filters, search])
  const session = useCull((s) => s.sessions[key]) ?? EMPTY_CULL
  const onlyUnreviewed = useCull((s) => s.onlyUnreviewed)
  const finished = useCull((s) => s.finished === key)
  const list = useQueryIds(queryId, total)
  const version = useTilesVersion()
  // Take keyboard focus from the sidebar tree (its arrow keys would navigate away).
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => root.current?.focus(), [])

  const index = list ? Math.max(0, Math.min(list.length - 1, focusIndex)) : 0
  const id = list?.[index] ?? null
  const ctx = useMemo<CullCtx>(() => ({ key, list: list ?? [], index }), [key, list, index])
  const { zoom, setZoom, toggleZoom } = useZoom(id)
  const zoomed = zoom !== null

  const keyTarget = useRef<CullKeyTarget>({ ctx, zoomed, setZoom, toggleZoom })
  useLayoutEffect(() => {
    keyTarget.current = { ctx, zoomed, setZoom, toggleZoom }
  }, [ctx, zoomed, setZoom, toggleZoom])
  useCullKeys(keyTarget)

  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new query resets the tile windows: load the ones around the index again
  useEffect(() => tiles.ensure(index - 40, index + 40), [index, queryId])
  useEffect(() => () => useCull.getState().setFinished(null), [])

  // Start at the first unreviewed photo when entering (unless the focused photo is already in the list).
  const positioned = useRef<string | null>(null)
  useEffect(() => {
    if (!list || !list.length || positioned.current === key) return
    positioned.current = key
    const { focusId, focusIndex: at } = useApp.getState()
    if (focusId !== null && list[at] === focusId) return
    const i = firstUnreviewed(list, sessionOf(key).marks, 0)
    moveTo({ list }, i < 0 ? 0 : i)
  }, [list, key])

  // Follow flag changes made elsewhere (Cmd+Z undo, inspector): reviewed marks stay in sync with the catalog.
  useEffect(() => {
    const s = sessionOf(key)
    const watch = new Set([...Object.keys(s.marks), ...Object.keys(s.pending)].map(Number))
    for (const pid of watch) {
      const i = tiles.indexOf(pid)
      const t = i === undefined ? undefined : tiles.get(i)
      if (t?.id === pid) useCull.getState().dispatch(key, { type: 'observe', id: pid, flag: t.flag })
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `version` (tiles store revision) is the trigger: tiles are read imperatively
  }, [version, key])

  // Pre-load the next two photos (and their focus data).
  const upcoming = useMemo(() => (list ? upcomingIndices(list, session.marks, index, onlyUnreviewed) : []), [list, index, session.marks, onlyUnreviewed])
  useEffect(() => {
    if (!list || id === null) return
    warmAround(index, upcoming, zoomed ? (upcoming[0] ?? null) : null)
    for (const i of upcoming) void detailOf(list[i])
    void focusOf([id, ...upcoming.map((i) => list[i])])
  }, [list, index, id, upcoming, zoomed])

  const progress = list ? cullProgress(list, session.marks) : null
  const tile = list ? tiles.get(index) : undefined
  const t = tile && tile.id === id ? tile : undefined

  return (
    <div ref={root} tabIndex={-1} className="flex h-full flex-col bg-bg outline-none">
      <CullHeader label={nav.label} sessionKey={key} progress={progress} />
      <div className="relative min-h-0 flex-1">
        {!list ? (
          <div className="flex h-full items-center justify-center text-muted">
            <Loader2 size={16} className="animate-spin" />
          </div>
        ) : !list.length ? (
          <Empty title={tr('cull.empty.title')}>{tr('cull.empty.body')}</Empty>
        ) : finished && progress ? (
          <FinishScreen ctx={ctx} progress={progress} />
        ) : id !== null ? (
          <Stage
            id={id}
            t={t}
            mark={session.marks[id] ?? null}
            zoom={zoom}
            setZoom={setZoom}
            position={tr('cull.position', { index: index + 1, total: list.length })}
          />
        ) : null}
      </div>
      {list && list.length > 0 && !finished && id !== null && <FocusStrip id={id} t={t} rev={version} />}
      <KeyHints />
    </div>
  )
}

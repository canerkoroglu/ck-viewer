import { useEffect, useRef, useState } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Award, Focus } from 'lucide-react'
import type { FocusPhotoDTO } from '@shared/contract/people'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { regionUrl, thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Empty, Stars, cx } from '../../components/ui'
import { cullingKey, pct } from './logic'
import { t } from '@shared/i18n'

/**
 * Face-based focus check while culling (after-tasks #6): every photo of the current query as a row with zoomed face
 * and eye crops, a per-face sharpness bar, and a "sharpest in group" badge for bursts. Rating / flag keys are the
 * global shortcuts (they act on the focused photo); ←/→ (and ↑/↓) move, Enter opens the viewer.
 */

const ROW = 176

function Bar({ value }: { value: number | null }) {
  const v = value ?? 0
  const tone = v >= 0.75 ? 'bg-ok' : v >= 0.45 ? 'bg-warn' : 'bg-err'
  return (
    <div className="flex items-center gap-1.5" title={t('people.culling.focusTitle')}>
      <div className="h-1.5 w-16 overflow-hidden rounded bg-line">
        <div className={cx('h-full', value === null ? 'bg-faint' : tone)} style={{ width: `${Math.round(v * 100)}%` }} />
      </div>
      <span className="w-8 text-[10px] text-muted tabular">{pct(value)}</span>
    </div>
  )
}

function Row({ index, data, focused }: { index: number; data: FocusPhotoDTO | undefined; focused: boolean }) {
  const tile = tiles.get(index)
  if (!tile) return <div className="h-full animate-pulse bg-panel/40" />
  return (
    <div
      onClick={() => useApp.getState().select(tile.id, index, 'single')}
      onDoubleClick={() => {
        useApp.getState().select(tile.id, index, 'single')
        useApp.getState().set('viewerOpen', true)
      }}
      className={cx('flex h-full items-center gap-4 border-b border-line px-4', focused ? 'bg-accent/15' : 'hover:bg-elev/40')}
    >
      <div className="relative h-[150px] w-[200px] shrink-0 overflow-hidden rounded bg-panel">
        <img src={thumbUrl(tile.id, 320, tile.tv)} alt={tile.name} className="h-full w-full object-contain" draggable={false} />
        {tile.flag && (
          <span
            className={cx(
              'absolute left-1 top-1 rounded px-1 text-[10px] font-semibold uppercase',
              tile.flag === 'pick' ? 'bg-ok text-white' : 'bg-err text-white'
            )}
          >
            {tile.flag === 'pick' ? t('people.culling.flagPick') : t('people.culling.flagReject')}
          </span>
        )}
      </div>
      <div className="w-40 shrink-0 text-[12px]">
        <div className="truncate font-medium" title={tile.name}>
          {tile.name}
        </div>
        <div className="text-muted">{fmtTaken(tile.taken)}</div>
        <div className="mt-1">
          <Stars value={tile.rating} size={12} />
        </div>
        {data?.sharpestInGroup && (
          <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-ok/20 px-1.5 py-0.5 text-[11px] text-ok">
            <Award size={11} /> {t('people.culling.sharpestOf', { count: data.groupSize })}
          </div>
        )}
        {data && data.groupSize > 1 && !data.sharpestInGroup && (
          <div className="mt-1.5 text-[11px] text-faint">{t('people.culling.burstOf', { count: data.groupSize })}</div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 gap-3 overflow-x-auto py-2">
        {!data ? (
          <span className="self-center text-[12px] text-faint">{t('people.culling.checking')}</span>
        ) : !data.faces.length ? (
          <span className="self-center text-[12px] text-faint">{t('people.culling.noFaces')}</span>
        ) : (
          data.faces.map((f) => (
            <div key={f.id} className="flex shrink-0 flex-col gap-1">
              <div className="flex gap-1">
                <img src={regionUrl(tile.id, f.box, 220)} alt="" className="h-[110px] w-[110px] rounded object-cover" draggable={false} />
                {f.eyes.length === 2 && (
                  <div className="flex flex-col gap-1">
                    {f.eyes.map((e, i) => (
                      <img key={i} src={regionUrl(tile.id, e, 160)} alt="" className="h-[53px] w-[53px] rounded object-cover" draggable={false} />
                    ))}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="max-w-[90px] truncate text-[11px] text-muted">{f.personName ?? ''}</span>
                <Bar value={f.focus} />
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

export function CullingView() {
  const total = useApp((s) => s.total)
  const focusIndex = useApp((s) => s.focusIndex)
  const queryId = useApp((s) => s.queryId)
  const viewerOpen = useApp((s) => s.viewerOpen)
  const label = useApp((s) => s.queryLabel ?? s.nav.label)
  useTilesVersion()
  const ref = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<Map<number, FocusPhotoDTO>>(new Map())
  // A new query starts with no focus data (state adjusted during render instead of an effect).
  const [infoQuery, setInfoQuery] = useState(queryId)
  if (infoQuery !== queryId) {
    setInfoQuery(queryId)
    setInfo(new Map())
  }
  const virt = useVirtualizer({ count: total, getScrollElement: () => ref.current, estimateSize: () => ROW, overscan: 6 })
  const items = virt.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items.at(-1)?.index ?? 0

  useEffect(() => tiles.ensure(first - 20, last + 20), [first, last, queryId])

  // Focus data for the visible window (plus neighbours so burst groups span the edges).
  const ids: number[] = []
  for (let i = Math.max(0, first - 8); i <= Math.min(total - 1, last + 8); i++) {
    const tile = tiles.get(i)
    if (tile) ids.push(tile.id)
  }
  const key = ids.join(',')
  const [rev, setRev] = useState(0)
  useEffect(() => onEvent('people.changed', () => setRev((r) => r + 1)), [])
  useEffect(() => {
    if (!key) return
    const wanted = key.split(',').map(Number)
    let alive = true
    const timer = window.setTimeout(
      () =>
        void rpc('people.focus', { ids: wanted })
          .then((rows) => {
            if (!alive) return
            setInfo((m) => {
              const n = new Map(m)
              for (const r of rows) n.set(r.photoId, r)
              return n
            })
          })
          .catch(logged('people.focus')),
      120
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `rev` (people.changed) only triggers a refetch of the same window
  }, [key, rev])

  useEffect(() => {
    const st = useApp.getState()
    if (st.focusId === null && total) {
      const tile = tiles.get(0)
      if (tile) st.select(tile.id, 0, 'single')
    }
  })

  useEffect(() => {
    if (viewerOpen) return
    const move = (d: number) => {
      const st = useApp.getState()
      const i = Math.max(0, Math.min(st.total - 1, st.focusIndex + d))
      tiles.ensure(i - 20, i + 20)
      const tile = tiles.get(i)
      if (!tile) return
      st.select(tile.id, i, 'single')
      virt.scrollToIndex(i, { align: 'auto' })
    }
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      const step = cullingKey(e)
      if (step === null) return
      e.preventDefault()
      if (step === 'open') useApp.getState().set('viewerOpen', true)
      else move(step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewerOpen, virt])

  if (!total) return <Empty title={t('people.culling.emptyTitle')}>{t('people.culling.emptyBody')}</Empty>
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-4 text-[12px] text-muted">
        <Focus size={13} />
        <span className="flex-1">{t('people.culling.header', { label })}</span>
        <span>{t('people.culling.keys')}</span>
      </div>
      <div ref={ref} className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label={t('people.culling.list')}>
        <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
          {items.map((it) => {
            const tile = tiles.get(it.index)
            return (
              <div key={it.key} role="listitem" style={{ position: 'absolute', top: it.start, left: 0, right: 0, height: ROW }}>
                <Row index={it.index} data={tile ? info.get(tile.id) : undefined} focused={it.index === focusIndex} />
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

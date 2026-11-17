import { Fragment, useCallback, useEffect, useState, type DragEvent, type ReactNode } from 'react'
import type { AlbumDTO } from '@shared/contract/tags'
import type { TileDTO } from '@shared/types'
import { t, tRich } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { fmtOffset, fmtTaken } from '../../lib/format'
import { thumbUrl } from '../../lib/thumb'
import { selectionCount, selectionDto, useApp } from '../../stores/app'
import { Button, Input, Sheet, Tabs, cx } from '../../components/ui'
import { SmartEditor } from './RuleBuilder'
import { logged, toastError } from '../../lib/report'
import { run, useOverlay, type PromptSpec } from './data'

/** Feature-owned modal sheets, rendered in their own root so they work in every view. */

function PromptSheet({ spec }: { spec: PromptSpec }) {
  const [v, setV] = useState(spec.initial ?? '')
  const done = (val: string | null) => {
    useOverlay.getState().set('prompt', null)
    spec.resolve(val)
  }
  return (
    <Sheet
      title={spec.title}
      onClose={() => done(null)}
      width={420}
      footer={
        <>
          <Button onClick={() => done(null)}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!v.trim()} onClick={() => done(v.trim())}>
            {spec.okLabel ?? t('common.ok')}
          </Button>
        </>
      }
    >
      {spec.label && <label className="mb-1 block text-[12px] text-muted">{spec.label}</label>}
      <Input
        autoFocus
        value={v}
        placeholder={spec.placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && v.trim() && done(v.trim())}
        className="w-full"
      />
    </Sheet>
  )
}

/** 'YYYY-MM-DDTHH:MM' (datetime-local) ↔ local-as-UTC ms. */
const toInput = (ms: number) => new Date(ms).toISOString().slice(0, 16)
const fromInput = (s: string) => Date.parse(`${s}:00Z`)

/** UTC offsets in use worldwide, in minutes (META-07 time-zone picker). */
const OFFSETS = [
  -720, -660, -600, -570, -540, -480, -420, -360, -300, -240, -210, -180, -120, -60, 0, 60, 120, 180, 210, 240, 270, 300, 330, 345, 360, 390, 420, 480, 525,
  540, 570, 600, 630, 660, 720, 765, 780, 840
]

/** META-07: shift by ±days/hours/minutes (camera clock / timezone errors), set an exact date, or set the time zone. */
function DateShiftSheet() {
  const close = () => useOverlay.getState().set('dateShift', false)
  const focusId = useApp((s) => s.focusId)
  const count = useApp((s) => selectionCount(s)) || (focusId !== null ? 1 : 0)
  const [mode, setMode] = useState<'shift' | 'set' | 'zone'>('shift')
  const [sign, setSign] = useState<1 | -1>(1)
  const [d, setD] = useState(0)
  const [h, setH] = useState(0)
  const [m, setM] = useState(0)
  const [taken, setTaken] = useState<number | null>(null)
  const [takenOffset, setTakenOffset] = useState<number | null>(null)
  const [exact, setExact] = useState('')
  /** 'none' = remove the offset (unknown zone). */
  const [zone, setZone] = useState<number | 'none'>(() => -new Date().getTimezoneOffset())
  const [keepInstant, setKeepInstant] = useState(false)
  useEffect(() => {
    if (focusId === null) return
    void rpc('photo.detail', { id: focusId })
      .then((p) => {
        setTaken(p.taken)
        setTakenOffset(p.takenOffsetMin)
        if (p.takenOffsetMin !== null) setZone(p.takenOffsetMin)
        if (p.taken) setExact(toInput(p.taken))
      })
      .catch(logged('organize.dateShift.detail'))
  }, [focusId])
  const delta = sign * (d * 1440 + h * 60 + m)
  const zoneShift = mode === 'zone' && keepInstant && zone !== 'none' && takenOffset !== null ? (zone - takenOffset) * 60000 : 0
  const preview = taken === null ? null : mode === 'shift' ? taken + delta * 60000 : mode === 'zone' ? taken + zoneShift : exact ? fromInput(exact) : null
  const apply = async () => {
    const sel = selectionDto()
    if (!sel) return
    const r = await run(() =>
      rpc(
        'organize.shiftDate',
        mode === 'shift'
          ? { sel, deltaMinutes: delta }
          : mode === 'set'
            ? { sel, setLocal: fromInput(exact) }
            : { sel, offsetMin: zone === 'none' ? null : zone, keepInstant: zone !== 'none' && keepInstant }
      )
    )
    if (r) close()
  }
  const num = (v: number, set: (n: number) => void, label: string) => (
    <label className="flex items-center gap-1">
      <Input type="number" min={0} value={v} onChange={(e) => set(Math.max(0, Math.round(Number(e.target.value) || 0)))} className="w-20" aria-label={label} />
      <span className="text-muted">{label}</span>
    </label>
  )
  return (
    <Sheet
      title={t('organize.dateShift.title', { count })}
      onClose={close}
      width={520}
      footer={
        <>
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!count || (mode === 'shift' ? delta === 0 : mode === 'set' ? !exact : false)} onClick={() => void apply()}>
            {t('organize.dateShift.adjust')}
          </Button>
        </>
      }
    >
      <div className="mb-3">
        <Tabs
          value={mode}
          onChange={setMode}
          tabs={[
            { id: 'shift', label: t('organize.dateShift.shiftBy') },
            { id: 'set', label: t('organize.dateShift.setTo') },
            { id: 'zone', label: t('organize.dateShift.timeZone') }
          ]}
        />
      </div>
      {mode === 'shift' ? (
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={sign}
            onChange={(e) => setSign(e.target.value === '-1' ? -1 : 1)}
            className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
            aria-label={t('organize.dateShift.direction')}
          >
            <option value="1">{t('organize.dateShift.later')}</option>
            <option value="-1">{t('organize.dateShift.earlier')}</option>
          </select>
          {num(d, setD, t('organize.dateShift.days'))}
          {num(h, setH, t('organize.dateShift.hours'))}
          {num(m, setM, t('organize.dateShift.minutes'))}
        </div>
      ) : mode === 'zone' ? (
        <div>
          <select
            value={zone}
            onChange={(e) => setZone(e.target.value === 'none' ? 'none' : Number(e.target.value))}
            className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
            aria-label={t('organize.dateShift.zoneAria')}
          >
            <option value="none">{t('organize.dateShift.zoneUnknown')}</option>
            {OFFSETS.map((o) => (
              <option key={o} value={o}>
                {fmtOffset(o)}
              </option>
            ))}
          </select>
          <label className="mt-2 flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={keepInstant} disabled={zone === 'none'} onChange={(e) => setKeepInstant(e.target.checked)} />
            {t('organize.dateShift.keepInstant')}
          </label>
          <div className="mt-1 text-[12px] text-faint">{t('organize.dateShift.keepInstantHint')}</div>
        </div>
      ) : (
        <div>
          <Input
            type="datetime-local"
            value={exact}
            onChange={(e) => setExact(e.target.value)}
            className="w-60"
            aria-label={t('organize.dateShift.dateTimeAria')}
          />
          {count > 1 && <div className="mt-1 text-[12px] text-warn">{t('organize.dateShift.setAllWarning', { count })}</div>}
        </div>
      )}
      {taken !== null && (
        <div className="mt-4 text-[13px] text-muted">
          {tRich<ReactNode>('organize.dateShift.focused', {
            before: (
              <Fragment key="before">
                <span className="text-fg">{fmtTaken(taken)}</span>
                {takenOffset !== null && ` ${fmtOffset(takenOffset)}`}
              </Fragment>
            ),
            after: (
              <Fragment key="after">
                <span className="text-fg">{preview === null ? '—' : fmtTaken(preview)}</span>
                {mode === 'zone' && <span className="text-fg"> {zone === 'none' ? t('organize.dateShift.noZone') : fmtOffset(zone)}</span>}
              </Fragment>
            )
          })}
        </div>
      )}
      <div className="mt-2 text-[12px] text-faint">{t('organize.dateShift.catalogOnly')}</div>
    </Sheet>
  )
}

const ARRANGE_LIMIT = 1000

/** The album's first {@link ARRANGE_LIMIT} tiles in album order, and its photo count. */
async function albumTiles(albumId: number): Promise<{ total: number; tiles: TileDTO[] }> {
  const q = await rpc('query.open', { spec: { source: { kind: 'album', id: albumId }, includeHidden: true } })
  const tiles: TileDTO[] = []
  for (let s = 0; s < Math.min(q.total, ARRANGE_LIMIT); s += 500) tiles.push(...(await rpc('query.window', { queryId: q.queryId, start: s, count: 500 })))
  void rpc('query.close', { queryId: q.queryId }).catch(logged('organize.arrange.close'))
  return { total: q.total, tiles }
}

/** Manual order for an album: drag thumbnails; positions are fractional so only moved photos change. */
function ArrangeSheet({ album }: { album: AlbumDTO }) {
  const close = () => useOverlay.getState().set('arrangeAlbum', null)
  const [tiles, setTiles] = useState<TileDTO[]>([])
  const [total, setTotal] = useState(0)
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<number | 'end' | null>(null)
  const load = useCallback(
    () =>
      albumTiles(album.id)
        .then((r) => {
          setTotal(r.total)
          setTiles(r.tiles)
        })
        .catch((e: unknown) => toastError(e, 'organize.arrange.load')),
    [album.id]
  )
  useEffect(() => void load(), [load])
  const drop = async (beforeId: number | null) => {
    const moved = drag
    setDrag(null)
    setOver(null)
    if (moved === null || moved === beforeId) return
    // Optimistic local reorder.
    const tile = tiles.find((x) => x.id === moved)!
    const rest = tiles.filter((x) => x.id !== moved)
    const at = beforeId === null ? rest.length : rest.findIndex((x) => x.id === beforeId)
    setTiles([...rest.slice(0, at), tile, ...rest.slice(at)])
    try {
      await rpc('albums.reorder', { albumId: album.id, photoIds: [moved], beforeId })
    } catch (e) {
      toastError(e, 'organize.arrange.reorder')
      void load()
    }
  }
  const onOver = (e: DragEvent, k: number | 'end') => {
    if (drag === null) return
    e.preventDefault()
    setOver(k)
  }
  return (
    <Sheet
      title={t('organize.arrange.title', { name: album.name })}
      onClose={close}
      width={860}
      footer={
        <Button variant="primary" onClick={close}>
          {t('common.done')}
        </Button>
      }
    >
      <div className="mb-2 text-[12px] text-muted">
        {total > ARRANGE_LIMIT ? t('organize.arrange.hintTruncated', { limit: ARRANGE_LIMIT, total }) : t('organize.arrange.hint')}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
        {tiles.map((tile) => (
          <div
            key={tile.id}
            draggable
            onDragStart={() => setDrag(tile.id)}
            onDragEnd={() => (setDrag(null), setOver(null))}
            onDragOver={(e) => onOver(e, tile.id)}
            onDrop={() => void drop(tile.id)}
            className={cx(
              'relative aspect-square overflow-hidden rounded bg-elev',
              drag === tile.id && 'opacity-40',
              over === tile.id && 'ring-2 ring-accent ring-offset-2 ring-offset-panel'
            )}
            title={tile.name}
          >
            <img src={thumbUrl(tile.id, 160, tile.tv)} alt={tile.name} className="h-full w-full object-cover" draggable={false} />
            {album.coverPhotoId === tile.id && (
              <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px]">{t('organize.arrange.cover')}</span>
            )}
          </div>
        ))}
        <div
          onDragOver={(e) => onOver(e, 'end')}
          onDrop={() => void drop(null)}
          className={cx(
            'flex aspect-square items-center justify-center rounded border border-dashed border-line text-[11px] text-faint',
            over === 'end' && 'border-accent text-accent'
          )}
        >
          {t('organize.arrange.moveToEnd')}
        </div>
      </div>
    </Sheet>
  )
}

export function Overlays() {
  const prompt = useOverlay((s) => s.prompt)
  const smart = useOverlay((s) => s.smart)
  const dateShift = useOverlay((s) => s.dateShift)
  const arrange = useOverlay((s) => s.arrangeAlbum)
  return (
    <>
      {smart && <SmartEditor key={smart.id ?? 'new'} draft={smart} />}
      {dateShift && <DateShiftSheet />}
      {arrange && <ArrangeSheet album={arrange} />}
      {prompt && <PromptSheet key={prompt.title} spec={prompt} />}
    </>
  )
}

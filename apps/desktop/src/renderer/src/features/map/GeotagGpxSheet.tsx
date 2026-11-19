import { useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus, Route } from 'lucide-react'
import { t } from '@shared/i18n'
import { GPX_JOB_MIN, GPX_MISS_REASONS, type GpxOptions, type GpxPreviewDTO, type GpxTrackDTO } from '@shared/contract/geo'
import type { SelectionDTO } from '@shared/types'
import { native, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { fmtCount, fmtTaken } from '../../lib/format'
import { selectionCount, selectionDto, useApp } from '../../stores/app'
import { Button, HEADING, Input, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow } from '../fileops/form'
import { setSetting } from '../settings/useSettings'
import { mountModal } from './state'
import { TrackMap } from './TrackMap'
import { fixedZones, fmtInZone, formatClockOffset, ianaZones, parseClockOffset, systemZone } from './gpx'

/**
 * "Geotag from GPX…" (GEO-09): load track logs, tune the camera time zone / clock offset / max gap with a live preview
 * (matched count, unmatched with reasons, track and matches on a mini map), then apply as one undoable edit.
 */

interface Props {
  selection: SelectionDTO
  count: number
  initial: GpxTrackDTO
  zone: string
  maxGapMin: number
}

async function loadTracks(trackId?: string): Promise<GpxTrackDTO | null> {
  const files = await native('dialog.openFiles', { title: t('map.gpx.chooseTitle'), filters: [{ name: t('map.gpx.filterName'), extensions: ['gpx'] }] })
  if (!files.length) return null
  return rpc('geo.gpx.load', { tokens: files.map((f) => f.token), trackId })
}

function GeotagGpxSheet({ selection, count, initial, zone: initialZone, maxGapMin: initialGap, onClose }: Props & { onClose: () => void }) {
  const [track, setTrack] = useState(initial)
  const [zone, setZone] = useState(initialZone)
  const [useEmbeddedOffset, setUseEmbedded] = useState(true)
  const [clockText, setClockText] = useState(formatClockOffset(0))
  const [gapText, setGapText] = useState(String(initialGap))
  const [replaceExisting, setReplaceExisting] = useState(false)
  const [replaceManual, setReplaceManual] = useState(false)
  /** Latest preview with the request it answers (`matching` while it is not for the current options / files). */
  const [result, setResult] = useState<{ key: string; preview: GpxPreviewDTO } | null>(null)
  const [busy, setBusy] = useState(false)
  /** The track set stays loaded while a background apply (job center) still needs it. */
  const handedOff = useRef(false)
  const trackId = track.id

  const zones = useMemo(() => ({ fixed: fixedZones(), iana: ianaZones() }), [])
  const here = systemZone()
  const clockOffsetSec = parseClockOffset(clockText)
  const gap = Number(gapText)
  const gapOk = Number.isInteger(gap) && gap >= 1 && gap <= 1440
  const options = useMemo<GpxOptions | null>(
    () =>
      clockOffsetSec === null || !gapOk
        ? null
        : { zone, useEmbeddedOffset, clockOffsetSec, maxGapSec: gap * 60, replaceExisting, replaceManual: replaceExisting && replaceManual },
    [zone, useEmbeddedOffset, clockOffsetSec, gapOk, gap, replaceExisting, replaceManual]
  )
  // Added files keep the track id: their count is part of the request.
  const reqKey = options ? JSON.stringify([track.files.length, options]) : null
  const preview = result?.preview ?? null
  const matching = reqKey !== null && result?.key !== reqKey

  useEffect(() => {
    if (!options || reqKey === null) return
    let alive = true
    const timer = setTimeout(
      () =>
        void rpc('geo.gpx.preview', { trackId, selection, options })
          .then((p) => alive && setResult({ key: reqKey, preview: p }))
          .catch((e) => alive && toastError(e, 'map.gpx.preview')),
      200
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [trackId, selection, options, reqKey])

  useEffect(
    () => () => {
      if (!handedOff.current) void rpc('geo.gpx.close', { trackId }).catch(logged('map.gpx.close'))
    },
    [trackId]
  )

  const addFiles = async () => {
    try {
      const next = await loadTracks(trackId)
      if (next) setTrack(next)
    } catch (e) {
      toastError(e, 'map.gpx.load')
    }
  }

  const apply = async () => {
    if (!options || !preview?.matched) return
    void setSetting('geo.gpxTimeZone', zone === here ? '' : zone)
    void setSetting('geo.gpxMaxGapMin', gap)
    const st = useApp.getState()
    const background = preview.matched >= GPX_JOB_MIN
    if (background) {
      handedOff.current = true
      st.toast(t('map.gpx.inJobCenter', { count: preview.matched }), 'info')
      onClose()
    } else setBusy(true)
    try {
      const r = await rpc('geo.gpx.apply', { trackId, selection, options })
      if (r.cancelled) st.toast(t('map.gpx.cancelled'), 'info')
      else if (r.count) st.toast(t('map.gpx.applied', { count: r.count }), 'success', { label: t('common.undo'), run: () => void undoAction() })
      else st.toast(t('map.gpx.noneApplied'), 'info')
      if (!background) onClose()
    } catch (e) {
      toastError(e, 'map.gpx.apply')
      if (!background) setBusy(false)
    } finally {
      if (background) void rpc('geo.gpx.close', { trackId }).catch(logged('map.gpx.close'))
    }
  }

  const unmatched = preview ? preview.total - preview.matched : 0
  return (
    <Sheet
      title={count > 1 ? t('map.gpx.titleMany', { count: fmtCount(count) }) : t('map.gpx.title')}
      onClose={onClose}
      width={900}
      footer={
        <>
          <div className="mr-auto self-center text-[12px] text-muted">
            {matching ? t('map.gpx.matching') : preview ? t('map.gpx.matched', { count: preview.matched }) : ''}
          </div>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!options || !preview?.matched || busy || matching} onClick={() => void apply()}>
            {t('map.gpx.apply', { count: preview?.matched ?? 0 })}
          </Button>
        </>
      }
    >
      <div className="flex gap-4">
        <div className="w-[300px] shrink-0">
          <div className={cx('mb-1 flex items-center', HEADING)}>
            <span className="flex-1">{t('map.gpx.files')}</span>
            <Button size="sm" variant="ghost" onClick={() => void addFiles()}>
              <FilePlus size={12} /> {t('map.gpx.addFiles')}
            </Button>
          </div>
          <ul className="mb-3 max-h-28 overflow-y-auto rounded-md border border-line text-[12px]">
            {track.files.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5 border-b border-line px-2 py-1 last:border-b-0">
                <Route size={12} className="mt-0.5 shrink-0 text-muted" />
                <span className="min-w-0">
                  <span className="block truncate">{f.name}</span>
                  <span className={cx('block truncate text-[11px]', f.error ? 'text-err' : 'text-faint')}>
                    {f.error ??
                      (f.start !== null && f.end !== null
                        ? t('map.gpx.fileSummary', { points: f.timed, start: fmtInZone(f.start, zone), end: fmtInZone(f.end, zone) })
                        : t('map.gpx.fileNoTimes', { points: f.points }))}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <Field label={t('map.gpx.zone')} hint={t('map.gpx.zoneHint')}>
            <Select value={zone} onChange={(e) => setZone(e.target.value)} className="w-full">
              <option value={here}>{t('map.gpx.zoneSystem', { zone: here })}</option>
              <optgroup label={t('map.gpx.zoneFixed')}>
                {zones.fixed.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t('map.gpx.zoneRegions')}>
                {zones.iana.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
          <ToggleRow label={t('map.gpx.useEmbedded')} hint={t('map.gpx.useEmbeddedHint')} checked={useEmbeddedOffset} onChange={setUseEmbedded} />
          <Field label={t('map.gpx.clockOffset')} hint={clockOffsetSec === null ? t('map.gpx.clockOffsetInvalid') : t('map.gpx.clockOffsetHint')}>
            <Input
              value={clockText}
              onChange={(e) => setClockText(e.target.value)}
              onBlur={() => clockOffsetSec !== null && setClockText(formatClockOffset(clockOffsetSec))}
              className={cx('w-full tabular', clockOffsetSec === null && 'border-err')}
            />
          </Field>
          <Field label={t('map.gpx.maxGap')} hint={t('map.gpx.maxGapHint')}>
            <Input
              type="number"
              min={1}
              max={1440}
              value={gapText}
              onChange={(e) => setGapText(e.target.value)}
              className={cx('w-24', !gapOk && 'border-err')}
            />
          </Field>
          <ToggleRow label={t('map.gpx.replaceExisting')} hint={t('map.gpx.replaceExistingHint')} checked={replaceExisting} onChange={setReplaceExisting} />
          <ToggleRow label={t('map.gpx.replaceManual')} checked={replaceExisting && replaceManual} onChange={setReplaceManual} disabled={!replaceExisting} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <TrackMap
            lines={track.lines}
            bounds={track.bounds}
            points={preview?.points ?? []}
            className="h-[280px] overflow-hidden rounded-md border border-line"
          />
          <div className="text-[11px] text-faint tabular">
            {track.start !== null && track.end !== null && (
              <div>{t('map.gpx.trackRange', { start: fmtInZone(track.start, zone), end: fmtInZone(track.end, zone) })}</div>
            )}
            <div>
              {preview && preview.photoStart !== null && preview.photoEnd !== null
                ? t('map.gpx.photoRange', { start: fmtInZone(preview.photoStart, zone), end: fmtInZone(preview.photoEnd, zone) })
                : preview && t('map.gpx.noPhotoTimes')}
            </div>
          </div>
          {preview && (
            <div className="text-[12px]">
              <div className="font-medium">
                {t('map.gpx.matched', { count: preview.matched })}
                {preview.interpolated > 0 && <span className="ml-2 font-normal text-muted">{t('map.gpx.interpolated', { count: preview.interpolated })}</span>}
              </div>
              {!preview.matched && <div className="mt-1 text-warn">{t('map.gpx.noMatches')}</div>}
              {unmatched > 0 && (
                <>
                  <div className={cx('mt-2', HEADING)}>{t('map.gpx.unmatched', { count: unmatched })}</div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-muted">
                    {GPX_MISS_REASONS.filter((r) => preview.unmatched[r]).map((r) => (
                      <span key={r}>
                        {t(`map.gpx.reasons.${r}`)}: <span className="tabular text-fg">{fmtCount(preview.unmatched[r])}</span>
                      </span>
                    ))}
                  </div>
                  <ul className="mt-1 max-h-32 overflow-y-auto rounded-md border border-line text-[11px]">
                    {preview.misses.map((m) => (
                      <li key={m.photoId} className="flex gap-2 border-b border-line px-2 py-0.5 last:border-b-0">
                        <span className="min-w-0 flex-1 truncate">{t('map.gpx.missRow', { name: m.name || `#${m.photoId}`, time: fmtTaken(m.local) })}</span>
                        <span className="shrink-0 text-faint">{t(`map.gpx.reasons.${m.reason}`)}</span>
                      </li>
                    ))}
                    {unmatched > preview.misses.length && (
                      <li className="px-2 py-0.5 text-faint">{t('map.gpx.more', { count: unmatched - preview.misses.length })}</li>
                    )}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  )
}

/**
 * Pick GPX files and open the sheet for the selection. `query` (map view): the selected photos, or every photo of the
 * current view when none is selected. The last camera time zone and max gap come from the catalog settings.
 */
export async function openGeotagGpx(scope: 'selection' | 'query' = 'selection'): Promise<void> {
  const st = useApp.getState()
  const whole = scope === 'query' && !!st.queryId && !st.sel.all && !st.sel.ids.size
  const selection: SelectionDTO | null = whole && st.queryId ? { queryId: st.queryId, all: true, include: [] } : selectionDto(st)
  if (!selection) return st.toast(t('map.gpx.selectFirst'), 'info')
  const count = whole ? st.total : Math.max(1, selectionCount(st))
  try {
    const initial = await loadTracks()
    if (!initial) return
    const settings = await rpc('settings.getAll', {})
    mountModal(
      GeotagGpxSheet,
      { selection, count, initial, zone: settings['geo.gpxTimeZone'] || systemZone(), maxGapMin: settings['geo.gpxMaxGapMin'] },
      t('map.gpx.title')
    )
  } catch (e) {
    toastError(e, 'map.gpx.load')
  }
}

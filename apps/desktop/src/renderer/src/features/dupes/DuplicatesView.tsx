import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Copy, LoaderCircle, Merge, RefreshCw, Trash2, X, CircleX } from 'lucide-react'
import { DUP_KINDS, type DupGroupDTO, type DupKind, type DupSummaryDTO } from '@shared/contract/dupes'
import { getLocale, t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Tabs } from '../../components/ui'
import { GroupCard, KIND_HINT, KIND_LABEL } from './GroupCard'
import { mergeMetadata, notDuplicates, trashOthers, type DupTarget } from './actions'
import { fetchDupes } from './data'
import { appendGroups, idsFromKey, idsParam, pageWindow, pruneChecked, reclaimable, toggled, type LoadMode } from './logic'

/** Duplicates view (AI-02, UI_UX §4.9): kinds as tabs, group cards, bulk actions for selected or all groups. */

type Tab = 'all' | DupKind

export function DuplicatesView() {
  const params = useApp((s) => s.nav.params)
  // Nav params are recreated on every navigation: key the id list by value.
  const scopeKey = idsParam(params?.photoIds)?.join(',')
  const photoIds = useMemo(() => idsFromKey(scopeKey), [scopeKey])
  const scanToken = typeof params?.scan === 'number' ? params.scan : null
  const [tab, setTab] = useState<Tab>('all')
  const kind = tab === 'all' ? undefined : tab
  const viewKey = `${tab}|${scopeKey ?? ''}`
  const [summary, setSummary] = useState<DupSummaryDTO | null>(null)
  const [groups, setGroups] = useState<DupGroupDTO[]>([])
  const [total, setTotal] = useState(0)
  /** A "more" / "refresh" load is in flight. */
  const [busy, setBusy] = useState(false)
  /** View (tab + scope) whose first page has landed; until then the first page is loading. */
  const [readyKey, setReadyKey] = useState<string | null>(null)
  const loading = busy || readyKey !== viewKey
  const [scanning, setScanning] = useState(scanToken !== null)
  // Each "Find Duplicates" request token starts a scan (run by the effect below); show it as scanning right away.
  const [scanFor, setScanFor] = useState(scanToken)
  if (scanFor !== scanToken) {
    setScanFor(scanToken)
    if (scanToken !== null) setScanning(true)
  }
  const [checked, setChecked] = useState<Set<number>>(new Set())
  const gen = useRef(0)

  const shown = useRef(0)
  useEffect(() => {
    shown.current = groups.length
  }, [groups.length])

  /** Load without raising `busy` (the first page's loading state derives from `readyKey`). */
  const fetchGroups = useCallback(
    (mode: LoadMode): Promise<void> => {
      const my = ++gen.current
      const { from, want } = pageWindow(mode, shown.current)
      return fetchDupes(kind, photoIds, from, want)
        .then(
          (r) => {
            if (my !== gen.current) return
            setSummary(r.summary)
            setScanning(r.summary.scanning)
            setTotal(r.total)
            setGroups((prev) => (mode === 'more' ? appendGroups(prev, r.groups) : r.groups))
            if (mode !== 'more') setChecked((c) => pruneChecked(c, r.groups))
          },
          (e: unknown) => toastError(e, 'dupes.load')
        )
        .finally(() => {
          if (my !== gen.current) return
          setBusy(false)
          setReadyKey(viewKey)
        })
    },
    [kind, photoIds, viewKey]
  )
  const load = useCallback(
    (mode: Exclude<LoadMode, 'reset'>) => {
      setBusy(true)
      return fetchGroups(mode)
    },
    [fetchGroups]
  )

  useEffect(() => {
    void fetchGroups('reset')
    const refresh = () => void load('refresh')
    const offs = [onEvent('dupes.changed', refresh), onEvent('query.invalidated', refresh)]
    return () => offs.forEach((o) => o())
  }, [fetchGroups, load])

  /** Scan, then re-read the loaded groups; the caller has set `scanning`. */
  const runScan = useCallback(
    () =>
      rpc('dupes.scan', {})
        .then((s) => {
          setSummary(s)
          return load('refresh')
        })
        .catch((e: unknown) => toastError(e, 'dupes.scan'))
        .finally(() => setScanning(false)),
    [load]
  )
  const scan = () => {
    setScanning(true)
    void runScan()
  }
  const onScanRequest = useEffectEvent(() => void runScan())
  useEffect(() => {
    if (scanToken !== null) onScanRequest()
  }, [scanToken])

  // Infinite scroll: load the next page when the sentinel becomes visible.
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting) && !loading && groups.length < total) void load('more')
    })
    io.observe(el)
    return () => io.disconnect()
  }, [load, loading, groups.length, total])

  const sel = [...checked]
  const target: DupTarget = sel.length ? { groupIds: sel } : { filter: { kind, photoIds } }
  const scopeLabel = sel.length ? t('dupes.view.forSelected', { count: sel.length }) : t('dupes.view.forAll', { count: total })
  const reclaim = reclaimable(summary, kind)
  const tabLabel = (label: string, count: number | undefined) => (count === undefined ? label : t('dupes.view.tabCount', { label, count }))
  const tabs = [
    { id: 'all' as const, label: tabLabel(t('dupes.view.tabAll'), summary?.groups) },
    ...DUP_KINDS.map((k) => ({ id: k, label: tabLabel(t(KIND_LABEL[k]), summary?.kinds[k].groups) }))
  ]

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        <Copy size={16} className="text-muted" />
        <h1 className="text-[15px] font-semibold">{t('dupes.title')}</h1>
        <Tabs
          value={tab}
          onChange={(next) => {
            setTab(next)
            setChecked(new Set())
          }}
          tabs={tabs}
        />
        <div className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          {summary && summary.hashing > 0 && <span title={t('dupes.view.hashingHint')}>{t('dupes.view.hashing', { count: summary.hashing })}</span>}
          {summary && summary.embedding > 0 && <span title={t('dupes.view.indexingHint')}>{t('dupes.view.indexing', { count: summary.embedding })}</span>}
          {summary?.lastScanAt && (
            <span>{t('dupes.view.scannedAt', { time: new Date(summary.lastScanAt).toLocaleTimeString(getLocale(), { timeStyle: 'short' }) })}</span>
          )}
          <Button size="sm" onClick={scan} disabled={scanning}>
            {scanning ? <LoaderCircle size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            {scanning ? t('dupes.scanning') : t('dupes.scanNow')}
          </Button>
        </div>
      </div>
      {photoIds && (
        <div className="flex items-center gap-2 border-b border-line bg-accent/5 px-4 py-1 text-[12px]">
          {t('dupes.view.scope', { count: photoIds.length })}
          <button
            className="text-muted hover:text-fg"
            aria-label={t('dupes.view.showAll')}
            onClick={() => useApp.getState().go({ view: 'duplicates', label: t('dupes.title') }, false)}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {total > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-1.5 text-[12px]">
          <span className="text-muted">
            {kind ? t(KIND_HINT[kind]) : t('dupes.hint.all')}
            {reclaim > 0 && ` ${t('dupes.view.canFree', { size: fmtBytes(reclaim) })}`}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <span className="mr-1 text-muted">{scopeLabel}</span>
            {sel.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>
                {t('dupes.view.clearSelection')}
              </Button>
            )}
            {sel.length === 0 && groups.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set(groups.map((g) => g.id)))}>
                {t('dupes.view.selectLoaded')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void notDuplicates(target)}>
              <CircleX size={12} /> {t('dupes.notDuplicates')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void mergeMetadata(target)}>
              <Merge size={12} /> {t('dupes.mergeMetadata')}
            </Button>
            <Button size="sm" variant="danger" onClick={() => void trashOthers(target)}>
              <Trash2 size={12} /> {t('dupes.keepBestTrashOthers')}
            </Button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!loading && total === 0 ? (
          <Empty
            title={scanning ? t('dupes.view.looking') : t('dupes.view.none')}
            action={
              <Button onClick={scan} disabled={scanning}>
                {t('dupes.view.scanAgain')}
              </Button>
            }
          >
            {photoIds ? t('dupes.view.noneOfSelection') : t('dupes.view.noneBody')}
          </Empty>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            {groups.map((g) => (
              <GroupCard key={g.id} group={g} checked={checked.has(g.id)} onCheck={(v) => setChecked((c) => toggled(c, g.id, v))} />
            ))}
            <div ref={sentinel} className="h-8 text-center text-[12px] text-faint">
              {groups.length < total ? (loading ? t('common.loading') : t('dupes.view.more', { count: total - groups.length })) : ''}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

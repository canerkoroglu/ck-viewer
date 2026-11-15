import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Copy, LoaderCircle, Merge, RefreshCw, Trash2, X, CircleX } from 'lucide-react'
import { DUP_KINDS, type DupGroupDTO, type DupKind, type DupSummaryDTO } from '@shared/contract/dupes'
import { onEvent, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { fmtBytes, fmtCount } from '../../lib/format'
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
  const scopeLabel = sel.length
    ? `${fmtCount(sel.length)} selected ${sel.length === 1 ? 'group' : 'groups'}`
    : `all ${fmtCount(total)} ${total === 1 ? 'group' : 'groups'}`
  const reclaim = reclaimable(summary, kind)
  const tabs = [
    { id: 'all' as const, label: `All${summary ? ` ${fmtCount(summary.groups)}` : ''}` },
    ...DUP_KINDS.map((k) => ({ id: k, label: `${KIND_LABEL[k]}${summary ? ` ${fmtCount(summary.kinds[k].groups)}` : ''}` }))
  ]

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        <Copy size={16} className="text-muted" />
        <h1 className="text-[15px] font-semibold">Duplicates</h1>
        <Tabs
          value={tab}
          onChange={(t) => {
            setTab(t)
            setChecked(new Set())
          }}
          tabs={tabs}
        />
        <div className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          {summary && summary.hashing > 0 && <span title="Exact copies show as “Same size” until hashed">Hashing {fmtCount(summary.hashing)} files…</span>}
          {summary && summary.embedding > 0 && <span title="Similar shots need image embeddings">Indexing {fmtCount(summary.embedding)} photos…</span>}
          {summary?.lastScanAt && <span>Scanned {new Date(summary.lastScanAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>}
          <Button size="sm" onClick={scan} disabled={scanning}>
            {scanning ? <LoaderCircle size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            {scanning ? 'Scanning…' : 'Scan Now'}
          </Button>
        </div>
      </div>
      {photoIds && (
        <div className="flex items-center gap-2 border-b border-line bg-accent/5 px-4 py-1 text-[12px]">
          Duplicates of {fmtCount(photoIds.length)} selected {photoIds.length === 1 ? 'photo' : 'photos'}
          <button
            className="text-muted hover:text-fg"
            aria-label="Show all duplicates"
            onClick={() => useApp.getState().go({ view: 'duplicates', label: 'Duplicates' }, false)}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {total > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-1.5 text-[12px]">
          <span className="text-muted">
            {kind ? KIND_HINT[kind] : 'Review each group; the best copy (highest resolution, largest file, most metadata, oldest) is picked as keeper.'}
            {reclaim > 0 && ` Up to ${fmtBytes(reclaim)} can be freed.`}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <span className="mr-1 text-muted">For {scopeLabel}:</span>
            {sel.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>
                Clear selection
              </Button>
            )}
            {sel.length === 0 && groups.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setChecked(new Set(groups.map((g) => g.id)))}>
                Select loaded
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void notDuplicates(target)}>
              <CircleX size={12} /> Not Duplicates
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void mergeMetadata(target)}>
              <Merge size={12} /> Merge Metadata
            </Button>
            <Button size="sm" variant="danger" onClick={() => void trashOthers(target)}>
              <Trash2 size={12} /> Keep Best, Trash Others
            </Button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!loading && total === 0 ? (
          <Empty
            title={scanning ? 'Looking for duplicates…' : 'No duplicates found'}
            action={
              <Button onClick={scan} disabled={scanning}>
                Scan Again
              </Button>
            }
          >
            {photoIds
              ? 'None of the selected photos has a duplicate in the library.'
              : 'Exact copies, same-size files, resized or re-encoded copies and similar shots appear here as soon as they are found.'}
          </Empty>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            {groups.map((g) => (
              <GroupCard key={g.id} group={g} checked={checked.has(g.id)} onCheck={(v) => setChecked((c) => toggled(c, g.id, v))} />
            ))}
            <div ref={sentinel} className="h-8 text-center text-[12px] text-faint">
              {groups.length < total ? (loading ? 'Loading…' : `${fmtCount(total - groups.length)} more`) : ''}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

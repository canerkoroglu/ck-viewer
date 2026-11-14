import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, LoaderCircle, Merge, RefreshCw, Trash2, X, CircleX } from 'lucide-react'
import { DUP_KINDS, type DupGroupDTO, type DupKind, type DupSummaryDTO } from '@shared/contract/dupes'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Empty, Tabs } from '../../components/ui'
import { GroupCard, KIND_HINT, KIND_LABEL } from './GroupCard'
import { mergeMetadata, notDuplicates, trashOthers, type DupTarget } from './actions'

/** Duplicates view (AI-02, UI_UX §4.9): kinds as tabs, group cards, bulk actions for selected or all groups. */

const PAGE = 40
type Tab = 'all' | DupKind

function idsParam(v: unknown): number[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'number') ? v : undefined
}

export function DuplicatesView() {
  const params = useApp((s) => s.nav.params)
  const photoIds = idsParam(params?.photoIds)
  const scanToken = typeof params?.scan === 'number' ? params.scan : null
  const [tab, setTab] = useState<Tab>('all')
  const [summary, setSummary] = useState<DupSummaryDTO | null>(null)
  const [groups, setGroups] = useState<DupGroupDTO[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [checked, setChecked] = useState<Set<number>>(new Set())
  const gen = useRef(0)
  const kind = tab === 'all' ? undefined : tab
  const toast = useApp((s) => s.toast)

  const shown = useRef(0)
  shown.current = groups.length

  /** reset: first page; more: append the next page; refresh: re-read everything loaded so far (after edits). */
  const load = useCallback(
    async (mode: 'reset' | 'more' | 'refresh') => {
      const my = ++gen.current
      setLoading(true)
      try {
        const s = await rpc('dupes.summary', { photoIds })
        const from = mode === 'more' ? shown.current : 0
        const want = mode === 'refresh' ? Math.max(PAGE, shown.current) : PAGE
        const got: DupGroupDTO[] = []
        let count = 0
        for (let off = from; off < from + want; off += 200) {
          const page = await rpc('dupes.groups', { kind, photoIds, offset: off, limit: Math.min(200, from + want - off) })
          got.push(...page.groups)
          count = page.total
          if (page.groups.length < 200) break
        }
        if (my !== gen.current) return
        setSummary(s)
        setScanning(s.scanning)
        setTotal(count)
        setGroups((prev) => {
          if (mode !== 'more') return got
          const have = new Set(prev.map((g) => g.id))
          return [...prev, ...got.filter((g) => !have.has(g.id))]
        })
        if (mode !== 'more') {
          const live = new Set(got.map((g) => g.id))
          setChecked((c) => new Set([...c].filter((id) => live.has(id))))
        }
      } catch (e) {
        toast(errMessage(e), 'error')
      } finally {
        if (my === gen.current) setLoading(false)
      }
    },
    // photoIds is recreated from nav params; its length + first id identify it
    [kind, photoIds?.length, photoIds?.[0], toast]
  )

  useEffect(() => {
    void load('reset')
    const refresh = () => void load('refresh')
    const offs = [onEvent('dupes.changed', refresh), onEvent('query.invalidated', refresh)]
    return () => offs.forEach((o) => o())
  }, [load])

  const scan = useCallback(async () => {
    setScanning(true)
    try {
      setSummary(await rpc('dupes.scan', {}))
      await load('refresh')
    } catch (e) {
      toast(errMessage(e), 'error')
    } finally {
      setScanning(false)
    }
  }, [load, toast])
  useEffect(() => {
    if (scanToken !== null) void scan()
    // run once per "Find Duplicates" request token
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
  const reclaim = summary ? (kind ? summary.kinds[kind].reclaimable : Math.max(...DUP_KINDS.map((k) => summary.kinds[k].reclaimable))) : 0
  const tabs = [
    { id: 'all' as const, label: `All${summary ? ` ${fmtCount(summary.groups)}` : ''}` },
    ...DUP_KINDS.map((k) => ({ id: k, label: `${KIND_LABEL[k]}${summary ? ` ${fmtCount(summary.kinds[k].groups)}` : ''}` }))
  ]

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        <Copy size={16} className="text-muted" />
        <h1 className="text-[15px] font-semibold">Duplicates</h1>
        <Tabs value={tab} onChange={(t) => (setTab(t), setChecked(new Set()))} tabs={tabs} />
        <div className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          {summary && summary.hashing > 0 && <span title="Exact copies show as “Same size” until hashed">Hashing {fmtCount(summary.hashing)} files…</span>}
          {summary && summary.embedding > 0 && <span title="Similar shots need image embeddings">Indexing {fmtCount(summary.embedding)} photos…</span>}
          {summary?.lastScanAt && <span>Scanned {new Date(summary.lastScanAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>}
          <Button size="sm" onClick={() => void scan()} disabled={scanning}>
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
              <Button onClick={() => void scan()} disabled={scanning}>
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
              <GroupCard
                key={g.id}
                group={g}
                checked={checked.has(g.id)}
                onCheck={(v) =>
                  setChecked((c) => {
                    const n = new Set(c)
                    if (v) n.add(g.id)
                    else n.delete(g.id)
                    return n
                  })
                }
              />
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

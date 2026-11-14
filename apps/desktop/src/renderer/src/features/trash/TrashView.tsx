import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Film, FolderOpen, RotateCcw, Trash2, X } from 'lucide-react'
import type { TrashItemDTO } from '@shared/contract'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { isTypingTarget } from '../../lib/dom'
import { Button, Empty, LABEL_COLORS, Stars, cx } from '../../components/ui'
import { forget, putBack, showInTrash } from './actions'

/** Recently Deleted (view `trash`): photos moved to the Trash by CK Viewer in the last 30 days. */

const DAY = 86400000
const KEEP_DAYS = 30

function fmtAgo(ms: number): string {
  const d = Math.floor((Date.now() - ms) / DAY)
  if (d <= 0) return 'Today'
  if (d === 1) return 'Yesterday'
  return `${d} days ago`
}

function Thumb({ item }: { item: TrashItemDTO }) {
  const [src, setSrc] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !item.hasThumb) return
    let cancelled = false
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      io.disconnect()
      void rpc('trash.thumb', { id: item.id })
        .then((u) => !cancelled && setSrc(u))
        .catch(() => undefined)
    })
    io.observe(el)
    return () => {
      cancelled = true
      io.disconnect()
    }
  }, [item.id, item.hasThumb])
  return (
    <div ref={ref} className="relative flex aspect-square items-center justify-center overflow-hidden rounded-md bg-panel-2">
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" draggable={false} />
      ) : item.mediaType === 'video' ? (
        <Film size={22} className="text-faint" />
      ) : (
        <Trash2 size={20} className="text-faint" />
      )}
      {item.label && <div className="absolute inset-x-0 bottom-0 h-[3px]" style={{ background: LABEL_COLORS[item.label] }} />}
    </div>
  )
}

export function TrashView() {
  const [data, setData] = useState<{ items: TrashItemDTO[]; total: number } | null>(null)
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  const load = useCallback(
    () =>
      void rpc('trash.list', {})
        .then(setData)
        .catch(() => setData({ items: [], total: 0 })),
    []
  )
  useEffect(() => {
    load()
    return onEvent('trash.changed', load)
  }, [load])
  useEffect(() => {
    if (!data) return
    const live = new Set(data.items.map((i) => i.id))
    setSel((s) => new Set([...s].filter((id) => live.has(id))))
  }, [data])

  const items = data?.items ?? []
  const chosen = items.filter((i) => sel.has(i.id))
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  const click = (e: MouseEvent, it: TrashItemDTO, index: number) => {
    if (e.shiftKey && anchor !== null) {
      const [a, b] = anchor < index ? [anchor, index] : [index, anchor]
      setSel(new Set(items.slice(a, b + 1).map((i) => i.id)))
      return
    }
    setAnchor(index)
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(sel)
      if (next.has(it.id)) next.delete(it.id)
      else next.add(it.id)
      setSel(next)
    } else setSel(new Set([it.id]))
  }

  const contextMenu = async (e: MouseEvent, it: TrashItemDTO, index: number) => {
    e.preventDefault()
    const target = sel.has(it.id) ? chosen : [it]
    if (!sel.has(it.id)) {
      setSel(new Set([it.id]))
      setAnchor(index)
    }
    const r = await native('menu.popup', {
      items: [
        { id: 'back', label: target.length > 1 ? `Put Back ${target.length} Photos` : 'Put Back' },
        { id: 'show', label: 'Show in Trash', enabled: target.length === 1 },
        { type: 'separator' },
        { id: 'forget', label: 'Remove from List' }
      ]
    })
    if (r === 'back') void run(() => putBack(target))
    else if (r === 'show') showInTrash(it)
    else if (r === 'forget') void forget(target)
  }

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'a') {
        e.preventDefault()
        setSel(new Set(items.map((i) => i.id)))
      } else if (e.key === 'Escape') setSel(new Set())
    }
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  }, [items])

  if (data && !items.length)
    return (
      <Empty title="Nothing recently deleted">
        Photos you move to the Trash from CK Viewer appear here for {KEEP_DAYS} days. Put Back returns the file to its folder with its rating, label, keywords
        and albums.
      </Empty>
    )

  return (
    <div ref={rootRef} className="flex h-full flex-col outline-none" tabIndex={-1}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <Trash2 size={16} className="text-muted" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold">Recently Deleted</div>
          <div className="text-[12px] text-muted">
            {data ? `${fmtCount(data.total)} ${data.total === 1 ? 'photo' : 'photos'} moved to the Trash in the last ${KEEP_DAYS} days` : 'Loading…'}
            {sel.size > 0 && ` · ${fmtCount(sel.size)} selected`}
          </div>
        </div>
        <Button size="sm" variant="primary" disabled={!chosen.length || busy} onClick={() => void run(() => putBack(chosen))}>
          <RotateCcw size={12} /> Put Back
        </Button>
        <Button size="sm" disabled={chosen.length !== 1} onClick={() => showInTrash(chosen[0])}>
          <FolderOpen size={12} /> Show in Trash
        </Button>
        <Button size="sm" variant="ghost" disabled={!chosen.length} onClick={() => void forget(chosen)}>
          <X size={12} /> Remove from List
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4" onClick={(e) => e.target === e.currentTarget && setSel(new Set())}>
        <div
          className="grid gap-3"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}
          role="listbox"
          aria-multiselectable
          aria-label="Recently deleted photos"
        >
          {items.map((it, index) => {
            const left = Math.max(0, KEEP_DAYS - Math.floor((Date.now() - it.deletedAt) / DAY))
            const folder = it.originalPath.slice(0, it.originalPath.length - it.name.length - 1)
            return (
              <div
                key={it.id}
                role="option"
                aria-selected={sel.has(it.id)}
                tabIndex={0}
                onClick={(e) => click(e, it, index)}
                onDoubleClick={() => void run(() => putBack([it]))}
                onContextMenu={(e) => void contextMenu(e, it, index)}
                className={cx(
                  'rounded-lg border p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  sel.has(it.id) ? 'border-accent bg-accent/15' : 'border-transparent hover:bg-elev/60'
                )}
              >
                <Thumb item={it} />
                <div className="mt-1.5 truncate text-[12px] font-medium" title={it.name}>
                  {it.name}
                </div>
                <div className="truncate text-[11px] text-muted" title={it.originalPath}>
                  {folder || '/'}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-faint tabular">
                  <span title={new Date(it.deletedAt).toLocaleString()}>{fmtAgo(it.deletedAt)}</span>
                  <span>·</span>
                  <span>{left === 1 ? '1 day left' : `${left} days left`}</span>
                  <span className="flex-1" />
                  <span>{fmtBytes(it.size)}</span>
                </div>
                {(it.rating > 0 || it.tagCount > 0 || it.albumCount > 0 || !it.inLibrary) && (
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                    {it.rating > 0 && <Stars value={it.rating} size={10} />}
                    {it.tagCount > 0 && (
                      <span>
                        {it.tagCount} {it.tagCount === 1 ? 'keyword' : 'keywords'}
                      </span>
                    )}
                    {it.albumCount > 0 && (
                      <span>
                        {it.albumCount} {it.albumCount === 1 ? 'album' : 'albums'}
                      </span>
                    )}
                    {!it.inLibrary && (
                      <span className="text-warn" title="Its library folder was removed; Put Back restores the file only">
                        not in library
                      </span>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

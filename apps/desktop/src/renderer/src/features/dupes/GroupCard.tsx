import type { ReactNode } from 'react'
import { Check, CircleX, Crown, FileStack, Merge, ScanSearch, Sparkles, Trash2 } from 'lucide-react'
import type { DupGroupDTO, DupKind, DupMemberDTO } from '@shared/contract/dupes'
import { fmtBytes, fmtTaken } from '../../lib/format'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { thumbHashUrl, thumbUrl, tierFor } from '../../lib/thumb'
import { useApp } from '../../stores/app'
import { Button, LABEL_COLORS, cx } from '../../components/ui'
import { mergeMetadata, notDuplicates, trashOthers } from './actions'

/** One duplicate group: side-by-side copies, facts with differences highlighted, keeper badge, per-group actions. */

export const KIND_LABEL: Record<DupKind, string> = { exact: 'Exact copies', size: 'Same size', content: 'Visual duplicates', near: 'Similar shots' }
export const KIND_HINT: Record<DupKind, string> = {
  exact: 'Byte-identical files (BLAKE3 content hash).',
  size: 'Same file size and pixel dimensions; content not verified yet or different.',
  content: 'Same picture at another size or compression (perceptual hash + colour).',
  near: 'Shots taken moments apart that look almost the same (AI image embeddings).'
}

const CARD_W = 208

interface Fact {
  key: string
  label: string
  value: (m: DupMemberDTO) => ReactNode
  /** Comparable value for difference highlighting. */
  cmp: (m: DupMemberDTO) => string | number | boolean | null
}

const FACTS: Fact[] = [
  { key: 'dim', label: 'Dimensions', value: (m) => (m.w && m.h ? `${m.w} × ${m.h}` : '—'), cmp: (m) => `${m.w}x${m.h}` },
  { key: 'size', label: 'File size', value: (m) => fmtBytes(m.size), cmp: (m) => m.size },
  { key: 'fmt', label: 'Format', value: (m) => m.ext.toUpperCase(), cmp: (m) => m.ext.toLowerCase() },
  { key: 'taken', label: 'Taken', value: (m) => fmtTaken(m.taken), cmp: (m) => m.taken },
  {
    key: 'mtime',
    label: 'Modified',
    value: (m) => new Date(m.mtime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    cmp: (m) => Math.round(m.mtime / 1000)
  },
  { key: 'folder', label: 'Folder', value: (m) => <span title={`${m.folder}/${m.name}`}>{m.folder}</span>, cmp: (m) => m.folder },
  { key: 'name', label: 'Name', value: (m) => <span title={m.name}>{m.name}</span>, cmp: (m) => m.name },
  { key: 'rating', label: 'Rating', value: (m) => (m.rating ? '★'.repeat(m.rating) : '—'), cmp: (m) => m.rating },
  {
    key: 'flags',
    label: 'Label / flag',
    value: (m) => (
      <span className="flex items-center gap-1">
        {m.label && <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: LABEL_COLORS[m.label] }} />}
        {m.flag === 'pick' ? 'Pick' : m.flag === 'reject' ? 'Reject' : ''}
        {m.fav ? '♥' : ''}
        {!m.label && !m.flag && !m.fav && '—'}
      </span>
    ),
    cmp: (m) => `${m.label}|${m.flag}|${m.fav}`
  },
  { key: 'meta', label: 'Tags / albums', value: (m) => `${m.tags} / ${m.albums}`, cmp: (m) => `${m.tags}/${m.albums}` },
  { key: 'sidecar', label: 'XMP sidecar', value: (m) => (m.sidecar ? 'Yes' : 'No'), cmp: (m) => m.sidecar }
]

function MemberCard({ m, group, differs, onKeeper }: { m: DupMemberDTO; group: DupGroupDTO; differs: Set<string>; onKeeper: (id: number) => void }) {
  const keeper = m.id === group.keeperId
  const ph = thumbHashUrl(m.th)
  const open = () => useApp.getState().go({ view: 'browse', source: { kind: 'dupgroup', id: group.id }, label: KIND_LABEL[group.kind] })
  return (
    <div className={cx('shrink-0 overflow-hidden rounded-md border', keeper ? 'border-ok/70' : 'border-line')} style={{ width: CARD_W }}>
      <button
        className="relative block h-[150px] w-full bg-bg bg-cover bg-center"
        style={ph ? { backgroundImage: `url(${ph})` } : undefined}
        onDoubleClick={open}
        title="Double-click to show the group in the grid"
      >
        <img src={thumbUrl(m.id, tierFor(CARD_W), m.tv)} alt={m.name} loading="lazy" className={cx('h-full w-full object-contain', m.off && 'opacity-50')} />
        {keeper && (
          <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-ok/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            <Crown size={10} /> {group.keeperManual ? 'Keeper' : 'Best · keep'}
          </span>
        )}
        {m.off && <span className="absolute right-1.5 top-1.5 rounded bg-black/70 px-1.5 text-[10px] text-white">Offline</span>}
        {m.distance !== null && group.kind !== 'exact' && group.kind !== 'size' && (
          <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 text-[10px] text-white">
            {group.kind === 'near' ? `${Math.round(m.distance * 100)}% similar` : m.distance === 0 ? 'identical look' : `${m.distance} bits apart`}
          </span>
        )}
      </button>
      <dl className="grid grid-cols-[76px_1fr] gap-x-2 gap-y-[1px] px-2 py-1.5 text-[11px]">
        {FACTS.map((f) => (
          <div key={f.key} className="contents">
            <dt className="text-faint">{f.label}</dt>
            <dd className={cx('truncate', differs.has(f.key) ? 'font-medium text-warn' : 'text-fg/90')}>{f.value(m)}</dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-line px-2 py-1.5">
        {keeper ? (
          <div className="flex h-6 items-center gap-1 text-[11px] text-ok">
            <Check size={12} /> Kept when resolving
          </div>
        ) : (
          <Button size="sm" variant="ghost" className="w-full" onClick={() => onKeeper(m.id)}>
            <Crown size={12} /> Keep this one instead
          </Button>
        )}
      </div>
    </div>
  )
}

export function GroupCard({ group, checked, onCheck }: { group: DupGroupDTO; checked: boolean; onCheck: (v: boolean) => void }) {
  const differs = new Set(FACTS.filter((f) => new Set(group.members.map((m) => String(f.cmp(m)))).size > 1).map((f) => f.key))
  const keeperSize = group.members.find((m) => m.id === group.keeperId)?.size ?? 0
  const target = { groupIds: [group.id] }
  const setKeeper = (photoId: number) => void rpc('dupes.setKeeper', { groupId: group.id, photoId }).catch((e: unknown) => toastError(e, 'dupes.setKeeper'))
  const ai = group.kind === 'near'
  return (
    <section className={cx('rounded-lg border bg-panel', ai ? 'border-dashed border-accent/50' : 'border-line', checked && 'ring-2 ring-accent/60')}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label="Select group" />
        <span
          className={cx(
            'flex items-center gap-1 rounded px-1.5 text-[11px] font-semibold',
            ai ? 'border border-dashed border-accent/60 text-accent' : 'bg-elev text-muted'
          )}
          title={KIND_HINT[group.kind]}
        >
          {ai ? <Sparkles size={10} /> : <FileStack size={10} />}
          {KIND_LABEL[group.kind]}
          {ai && group.score !== null && ` · ${Math.round(group.score * 100)}%`}
        </span>
        <span className="text-[12px] text-muted">
          {group.members.length} photos · {fmtBytes(group.totalBytes)} · frees {fmtBytes(group.totalBytes - keeperSize)}
        </span>
        <div className="ml-auto flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => useApp.getState().go({ view: 'browse', source: { kind: 'dupgroup', id: group.id }, label: KIND_LABEL[group.kind] })}
          >
            <ScanSearch size={12} /> Show in Grid
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void notDuplicates(target)} title="These are different photos; don't propose them again">
            <CircleX size={12} /> Not Duplicates
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void mergeMetadata(target)}
            title="Copy rating, label, flags, favorite, tags and albums onto the keeper (catalog only, undoable)"
          >
            <Merge size={12} /> Merge Metadata
          </Button>
          <Button size="sm" variant="danger" onClick={() => void trashOthers(target)}>
            <Trash2 size={12} /> Keep Best, Trash Others
          </Button>
        </div>
      </header>
      <div className="flex gap-3 overflow-x-auto p-3">
        {group.members.map((m) => (
          <MemberCard key={m.id} m={m} group={group} differs={differs} onKeeper={setKeeper} />
        ))}
      </div>
    </section>
  )
}

import { useState } from 'react'
import { ChevronDown, ChevronRight, Focus, ScanFace, UserRoundSearch, Users } from 'lucide-react'
import { SidebarAction, SidebarItem, SidebarSection } from '../../components/Sidebar'
import { native, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { act, dropOnPerson, personPhotos, usePeople, useSummary } from './data'
import { FaceThumb } from './parts'

/** Sidebar "People" section: named people with counts (photo drop targets), unknown clusters, review queue badge, focus check. */

const SHOWN = 8

export function PeopleSidebar() {
  const { data: summary } = useSummary()
  const { data: people } = usePeople()
  const [more, setMore] = useState(false)
  const go = useApp((s) => s.go)
  if (!summary) return null
  const list = more ? people : people.slice(0, SHOWN)
  const menu = async (p: (typeof people)[number]) => {
    const r = await native('menu.popup', {
      items: [{ id: 'open', label: 'Show Person' }, { id: 'photos', label: 'Show Photos' }, { type: 'separator' }, { id: 'hide', label: 'Hide from People' }]
    })
    if (r === 'open') go({ view: 'person', label: p.name, params: { id: p.id } })
    if (r === 'photos') personPhotos(p)
    if (r === 'hide') await act(() => rpc('people.update', { id: p.id, hidden: true }), `Hid “${p.name}”`)
  }
  return (
    <SidebarSection
      title="People"
      actions={
        <button className="text-[11px] text-faint hover:text-fg" onClick={() => go({ view: 'people', label: 'People' })}>
          All
        </button>
      }
    >
      <SidebarItem icon={<Users size={14} />} label="People" view="people" count={summary.people} />
      {list.map((p) => (
        <SidebarItem
          key={p.id}
          depth={1}
          icon={<FaceThumb faceId={p.coverFaceId} size={14} />}
          label={p.name}
          count={p.photoCount}
          source={{ kind: 'person', id: p.id }}
          onContextMenu={() => void menu(p)}
          onDropPhotos={(ids) => void dropOnPerson(p, ids)}
        />
      ))}
      {people.length > SHOWN && (
        <button onClick={() => setMore(!more)} className="mx-1.5 flex h-6 items-center gap-1 rounded-md pl-[32px] text-[12px] text-faint hover:text-fg">
          {more ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          {more ? 'Fewer' : `${people.length - SHOWN} more`}
        </button>
      )}
      {summary.unknownClusters > 0 && <SidebarItem icon={<ScanFace size={14} />} label="Unknown People" view="people" count={summary.unknownClusters} />}
      <SidebarItem
        icon={<UserRoundSearch size={14} />}
        label="Review Suggestions"
        view="review"
        badge={
          summary.suggestions > 0 ? (
            <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold leading-4 text-white tabular">{summary.suggestions}</span>
          ) : undefined
        }
      />
      <SidebarItem icon={<Focus size={14} />} label="Focus Check" view="culling" />
      {!summary.enabled && (
        <SidebarAction
          icon={<ScanFace size={14} />}
          label="Enable face recognition…"
          onClick={() => go({ view: 'settings', label: 'Settings', params: { section: 'Faces' } })}
        />
      )}
    </SidebarSection>
  )
}

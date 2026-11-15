import { useState } from 'react'
import { EyeOff, Images } from 'lucide-react'
import type { ClusterDTO, FaceItemDTO } from '@shared/contract/people'
import { rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { Button, Empty } from '../../components/ui'
import { act, useLive } from './data'
import { NamePicker } from './parts'
import { FaceGrid } from './FaceGrid'

/** Unknown-person cluster: "Who is this?" naming (Enter); selected faces are outliers left out of the name. */
export function ClusterPage() {
  const id = useApp((s) => (typeof s.nav.params?.id === 'number' ? s.nav.params.id : null))
  const go = useApp((s) => s.go)
  const [outliers, setOutliers] = useState<number[]>([])
  const { data, loading } = useLive<{ cluster: ClusterDTO; faces: FaceItemDTO[] } | null>(
    // A cluster that was just named or regrouped no longer exists: the page shows "This group is gone".
    () => (id ? rpc('people.cluster', { id }).catch(() => null) : Promise.resolve(null)),
    ['people.changed'],
    null,
    [id]
  )
  if (!id || (!loading && !data))
    return (
      <Empty title="This group is gone" action={<Button onClick={() => go({ view: 'people', label: 'People' })}>Back to People</Button>}>
        It was named or regrouped.
      </Empty>
    )
  if (!data) return null
  const { cluster, faces } = data
  const name = (r: { personId?: number; name: string }) =>
    void act(
      () =>
        rpc(
          'people.nameCluster',
          r.personId
            ? { clusterId: cluster.id, personId: r.personId, excludeFaceIds: outliers }
            : { clusterId: cluster.id, name: r.name, excludeFaceIds: outliers }
        ),
      `Named ${faces.length - outliers.length} faces “${r.name}”`
    ).then((p) => p && go({ view: 'person', label: p.name, params: { id: p.id } }, false))
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-semibold">Unknown person</h1>
          <div className="text-[12px] text-muted tabular">
            {faces.length} faces{outliers.length ? ` · ${outliers.length} selected as not this person` : ''}
          </div>
        </div>
        <NamePicker className="w-64" autoFocus onPick={name} />
        <Button onClick={() => go({ view: 'browse', source: { kind: 'cluster', id: cluster.id }, label: 'Unknown person' })}>
          <Images size={13} /> Photos
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void act(
              () => rpc('people.ignoreCluster', { clusterId: cluster.id, ignored: !cluster.ignored }),
              cluster.ignored ? 'Showing group' : 'Group hidden',
              false
            ).then(() => go({ view: 'people', label: 'People' }))
          }
        >
          <EyeOff size={13} /> {cluster.ignored ? 'Show' : 'Hide'}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        <p className="mb-2 text-[12px] text-muted">Select any face that is someone else, then type a name and press Enter.</p>
        <FaceGrid faces={faces} actions={['move', 'new', 'ignore']} onSelection={setOutliers} />
      </div>
    </div>
  )
}

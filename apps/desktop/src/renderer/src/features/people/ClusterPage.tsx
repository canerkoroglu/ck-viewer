import { useState } from 'react'
import { EyeOff, Images } from 'lucide-react'
import type { ClusterDTO, FaceItemDTO } from '@shared/contract/people'
import { rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { Button, Empty } from '../../components/ui'
import { act, useLive } from './data'
import { NamePicker } from './parts'
import { FaceGrid } from './FaceGrid'
import { t } from '@shared/i18n'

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
      <Empty
        title={t('people.cluster.goneTitle')}
        action={<Button onClick={() => go({ view: 'people', label: t('people.nav.people') })}>{t('people.cluster.backToPeople')}</Button>}
      >
        {t('people.cluster.goneBody')}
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
      t('people.toast.namedFaces', { count: faces.length - outliers.length, name: r.name })
    ).then((p) => p && go({ view: 'person', label: p.name, params: { id: p.id } }, false))
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-semibold">{t('people.nav.unknownPerson')}</h1>
          <div className="text-[12px] text-muted tabular">
            {outliers.length
              ? t('people.cluster.facesOutliers', { count: faces.length, outliers: outliers.length })
              : t('people.cluster.faces', { count: faces.length })}
          </div>
        </div>
        <NamePicker className="w-64" autoFocus onPick={name} />
        <Button onClick={() => go({ view: 'browse', source: { kind: 'cluster', id: cluster.id }, label: t('people.nav.unknownPerson') })}>
          <Images size={13} /> {t('people.cluster.photos')}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void act(
              () => rpc('people.ignoreCluster', { clusterId: cluster.id, ignored: !cluster.ignored }),
              cluster.ignored ? t('people.toast.showingGroup') : t('people.toast.groupHidden'),
              false
            ).then(() => go({ view: 'people', label: t('people.nav.people') }))
          }
        >
          <EyeOff size={13} /> {cluster.ignored ? t('people.cluster.show') : t('people.cluster.hide')}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        <p className="mb-2 text-[12px] text-muted">{t('people.cluster.hint')}</p>
        <FaceGrid faces={faces} actions={['move', 'new', 'ignore']} onSelection={setOutliers} />
      </div>
    </div>
  )
}

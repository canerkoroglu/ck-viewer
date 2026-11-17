import type { FeatureModule } from '../types'
import { registerViewerOverlay } from '../../components/Viewer'
import { registerSearchSuggest } from '../../components/SearchBox'
import { registerPhotoMenu } from '../../components/contextMenu'
import { rpc } from '../../lib/rpc'
import { selectedIds } from '../../lib/actions'
import { selectionDto, useApp } from '../../stores/app'
import { act } from './data'
import { personToken } from './logic'
import { PeopleSidebar } from './Sidebar'
import { PeopleHome } from './PeopleHome'
import { PersonPage } from './PersonPage'
import { ClusterPage } from './ClusterPage'
import { ReviewView } from './Review'
import { CullingView } from './Culling'
import { PeoplePanel } from './InspectorPanel'
import { FaceOverlay } from './Overlay'
import { FacesSettings } from './Settings'
import { t } from '@shared/i18n'

/** Faces & People: sidebar, people/person/cluster/review/culling views, inspector panel, viewer overlay, settings. */

async function openFocusCheck(): Promise<void> {
  const st = useApp.getState()
  const n = st.sel.all ? st.total - st.sel.exclude.size : st.sel.ids.size
  if (n >= 2) {
    const ids = await selectedIds(2000)
    const label = t('people.nav.focusCheck')
    st.go({ view: 'culling', source: { kind: 'ids', ids, label }, label })
  } else st.go({ view: 'culling', label: st.nav.label })
}

export const feature: FeatureModule = {
  id: 'people',
  sidebar: [{ order: 20, Component: PeopleSidebar }],
  views: { people: PeopleHome, person: PersonPage, cluster: ClusterPage, review: ReviewView, culling: CullingView },
  inspector: [{ order: 40, Component: PeoplePanel }],
  settings: [{ order: 30, title: 'Faces', label: 'people.settings.sectionLabel', Component: FacesSettings }],
  init() {
    registerViewerOverlay(FaceOverlay)

    registerSearchSuggest(async (text) => {
      const tok = personToken(text)
      if (!tok) return []
      const list = await rpc('people.search', { text: tok.query, limit: 5 })
      return list.map((p) => ({ label: p.name, hint: t('people.suggestHint', { count: p.photoCount }), insert: tok.insert(p.name) }))
    })

    registerPhotoMenu({
      items: () => [
        { id: 'people:focus', label: t('people.menu.focusCheck') },
        { id: 'people:reindex', label: t('people.menu.detectAgain') }
      ],
      async run(id) {
        if (id === 'people:focus') {
          await openFocusCheck()
          return true
        }
        if (id === 'people:reindex') {
          const sel = selectionDto()
          if (sel)
            await act(
              () => rpc('people.reindex', { sel }),
              (r) => t('people.toast.redetecting', { count: r.queued }),
              false
            )
          return true
        }
        return false
      }
    })
  }
}

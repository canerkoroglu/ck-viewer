import type { FeatureModule } from '../types'
import { registerViewerOverlay } from '../../components/Viewer'
import { registerSearchSuggest } from '../../components/SearchBox'
import { registerPhotoMenu } from '../../components/contextMenu'
import { rpc } from '../../lib/rpc'
import { selectedIds } from '../../lib/actions'
import { selectionDto, useApp } from '../../stores/app'
import { act } from './data'
import { PeopleSidebar } from './Sidebar'
import { PeopleHome } from './PeopleHome'
import { PersonPage } from './PersonPage'
import { ClusterPage } from './ClusterPage'
import { ReviewView } from './Review'
import { CullingView } from './Culling'
import { PeoplePanel } from './InspectorPanel'
import { FaceOverlay } from './Overlay'
import { FacesSettings } from './Settings'

/** Faces & People: sidebar, people/person/cluster/review/culling views, inspector panel, viewer overlay, settings. */

async function openFocusCheck(): Promise<void> {
  const st = useApp.getState()
  const n = st.sel.all ? st.total - st.sel.exclude.size : st.sel.ids.size
  if (n >= 2) {
    const ids = await selectedIds(2000)
    st.go({ view: 'culling', source: { kind: 'ids', ids, label: 'Focus check' }, label: 'Focus check' })
  } else st.go({ view: 'culling', label: st.nav.label })
}

export const feature: FeatureModule = {
  id: 'people',
  sidebar: [{ order: 20, Component: PeopleSidebar }],
  views: { people: PeopleHome, person: PersonPage, cluster: ClusterPage, review: ReviewView, culling: CullingView },
  inspector: [{ order: 40, Component: PeoplePanel }],
  settings: [{ order: 30, title: 'Faces', Component: FacesSettings }],
  init() {
    registerViewerOverlay(FaceOverlay)

    registerSearchSuggest(async (text) => {
      const token = text.split(/\s+/).pop() ?? ''
      const m = /^-?person:"?([^"]*)$/i.exec(token)
      const q = m ? m[1] : token
      if (!m && q.length < 2) return []
      const list = await rpc('people.search', { text: q, limit: 5 })
      const neg = token.startsWith('-') ? '-' : ''
      return list.map((p) => ({ label: p.name, hint: `person · ${p.photoCount}`, insert: `${neg}person:"${p.name.replace(/"/g, '')}"` }))
    })

    registerPhotoMenu({
      items: () => [
        { id: 'people:focus', label: 'Focus Check' },
        { id: 'people:reindex', label: 'Detect Faces Again' }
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
              (r) => `Re-detecting faces in ${r.queued} photos`,
              false
            )
          return true
        }
        return false
      }
    })
  }
}

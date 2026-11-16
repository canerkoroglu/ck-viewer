import { addFolder } from '../lib/actions'
import { useApp } from '../stores/app'
import { browseHeaders, viewFor } from '../features'
import { FilterBar } from '../components/Toolbar'
import { Grid } from '../components/Grid'
import { Empty, Button } from '../components/ui'
import { SemanticResultsHeader } from '../features/search'
import { PreviewLayout } from '../features/viewer/PreviewPane'

/** Center panel: a feature view, or the browse layout (grid / list / timeline) of the open query. */
export function Center() {
  const view = useApp((s) => s.nav.view)
  const layout = useApp((s) => s.layout)
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const filterBar = useApp((s) => s.filterBar)
  if (view !== 'browse') {
    const V = viewFor(view)
    // Registered feature components are module-level and stable; this is a lookup, not a component definition.
    // oxlint-disable-next-line react/static-components
    return V ? <V /> : <Empty title="Not available">This view is not available.</Empty>
  }
  const Layout = layout === 'grid' ? null : viewFor(layout)
  return (
    <div className="flex h-full flex-col">
      {filterBar && <FilterBar />}
      <SemanticResultsHeader />
      {browseHeaders().map(({ order, Component }) => (
        <Component key={order} />
      ))}
      <div className="min-h-0 flex-1">
        {/* oxlint-disable-next-line react/static-components -- registry lookup, stable identity */}
        {queryId && total === 0 ? <EmptyLibrary /> : <PreviewLayout>{Layout ? <Layout /> : <Grid />}</PreviewLayout>}
      </div>
    </div>
  )
}

function EmptyLibrary() {
  const search = useApp((s) => s.search)
  const filters = useApp((s) => s.filters)
  const nav = useApp((s) => s.nav)
  if (search || filters) return <Empty title="No matches">Try a different search or clear the filters.</Empty>
  if (nav.source.kind === 'builtin' && nav.source.key === 'all')
    return (
      <Empty
        title="Your library is empty"
        action={
          <Button variant="primary" onClick={() => void addFolder()}>
            Add a folder…
          </Button>
        }
      >
        Photos stay where they are. CK Viewer catalogs them in place, entirely on this Mac.
      </Empty>
    )
  return <Empty title="Nothing here yet" />
}

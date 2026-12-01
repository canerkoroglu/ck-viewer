import { t } from '@shared/i18n'
import { addFolder } from '../lib/actions'
import { useApp } from '../stores/app'
import { browseHeaders, viewFor } from '../features'
import { FilterBar } from '../components/Toolbar'
import { Grid } from '../components/Grid'
import { Empty, Button } from '../components/ui'
import { SemanticResultsHeader } from '../features/search'
import { PreviewLayout } from '../features/viewer/PreviewPane'
import { HiddenLocked, isHiddenSource, useHiddenLock } from '../features/privacy'

/** Center panel: a feature view, or the browse layout (grid / list / timeline) of the open query. */
export function Center() {
  const view = useApp((s) => s.nav.view)
  const layout = useApp((s) => s.layout)
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const filterBar = useApp((s) => s.filterBar)
  const source = useApp((s) => s.nav.source)
  const lock = useHiddenLock()
  if (view !== 'browse') {
    const V = viewFor(view)
    // Registered feature components are module-level and stable; this is a lookup, not a component definition.
    // oxlint-disable-next-line react/static-components
    return V ? <V /> : <Empty title={t('shell.center.notAvailable')}>{t('shell.center.notAvailableBody')}</Empty>
  }
  if (isHiddenSource(source) && lock && !lock.open) return <HiddenLocked />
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
  if (search || filters) return <Empty title={t('shell.center.noMatches')}>{t('shell.center.noMatchesBody')}</Empty>
  if (nav.source.kind === 'builtin' && nav.source.key === 'all')
    return (
      <Empty
        title={t('shell.center.emptyLibrary')}
        action={
          <Button variant="primary" onClick={() => void addFolder()}>
            {t('shell.center.addFolder')}
          </Button>
        }
      >
        {t('shell.center.emptyLibraryBody')}
      </Empty>
    )
  return <Empty title={t('shell.center.nothingHere')} />
}

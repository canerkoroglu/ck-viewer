import type { FeatureModule } from '../types'
import { useApp } from '../../stores/app'
import { ImportSettings, ImportView } from './ImportSheet'
import { listenProgress, startImport } from './store'
import type { ImportKind } from '@shared/contract/importers'
import { t } from '@shared/i18n'

/** File ▸ Import opens the Import view (which hosts the import sheet) and starts the file picker. */
function openImport(kind: ImportKind): void {
  const st = useApp.getState()
  if (st.nav.view !== 'import' && st.nav.view !== 'settings') st.go({ view: 'import', label: t('importers.navLabel') })
  void startImport(kind)
}

export const feature: FeatureModule = {
  id: 'importers',
  views: { import: ImportView },
  settings: [{ order: 60, title: 'Import', label: 'importers.settingsTitle', Component: ImportSettings }],
  commands: {
    'import-lightroom': () => openImport('lightroom'),
    'import-digikam': () => openImport('digikam'),
    'import-applephotos': () => openImport('applephotos')
  },
  init: listenProgress
}

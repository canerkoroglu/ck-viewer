import type { FeatureModule } from '../types'
import { SettingsView } from './SettingsView'
import { GeneralPanel, LibraryPanel, MetadataPanel, PerformancePanel } from './panels'
import { PrivacyPanel } from './PrivacyPanel'
import { ModelsPanel } from './ModelsPanel'
import { MaintenancePanel } from './MaintenancePanel'
import { AboutPanel } from './AboutPanel'
import { initTheme, refreshSystemAccent } from './theme'

/**
 * Settings shell (UI_UX §4.12). Built-in section orders leave gaps for other features
 * (e.g. Faces ≈ 30, Maps ≈ 40, AI Providers ≈ 75, Shortcuts ≈ 85).
 */
export const feature: FeatureModule = {
  id: 'settings',
  views: { settings: SettingsView },
  settings: [
    { order: 0, title: 'General', label: 'settings.sections.general', Component: GeneralPanel },
    { order: 10, title: 'Library', label: 'settings.sections.library', Component: LibraryPanel },
    { order: 20, title: 'Metadata', label: 'settings.sections.metadata', Component: MetadataPanel },
    { order: 50, title: 'Performance', label: 'settings.sections.performance', Component: PerformancePanel },
    { order: 60, title: 'Privacy', label: 'settings.sections.privacy', Component: PrivacyPanel },
    { order: 70, title: 'AI Models', label: 'settings.sections.models', Component: ModelsPanel },
    { order: 90, title: 'Maintenance', label: 'settings.sections.maintenance', Component: MaintenancePanel },
    { order: 100, title: 'About', label: 'settings.sections.about', Component: AboutPanel }
  ],
  commands: { 'accent-changed': () => void refreshSystemAccent() },
  init: initTheme
}

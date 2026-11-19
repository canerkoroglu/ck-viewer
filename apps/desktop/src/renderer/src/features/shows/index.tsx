import { t } from '@shared/i18n'
import { registerPhotoMenu } from '../../components/contextMenu'
import { useApp } from '../../stores/app'
import type { FeatureModule } from '../types'
import { copyDetails, hasCopiedDetails, pasteDetails } from './data'
import { EventPanel, ShowsSection } from './ShowsPanel'

/** Event details on photos ("Shows"): inspector panel, sidebar section, copy / paste in the photo menu. */

function initPhotoMenu(): void {
  registerPhotoMenu({
    items: () => [
      { id: 'shows:copy', label: t('shows.menu.copy'), enabled: useApp.getState().focusId !== null },
      { id: 'shows:paste', label: t('shows.menu.paste'), enabled: hasCopiedDetails() }
    ],
    async run(id) {
      if (id === 'shows:copy') await copyDetails()
      else if (id === 'shows:paste') await pasteDetails()
      else return false
      return true
    }
  })
}

export const feature: FeatureModule = {
  id: 'shows',
  sidebar: [{ order: 62, Component: ShowsSection }],
  inspector: [{ order: 32, Component: EventPanel }],
  init: initPhotoMenu
}

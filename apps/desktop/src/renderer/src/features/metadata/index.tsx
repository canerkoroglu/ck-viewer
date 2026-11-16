import type { MenuItemSpec } from '@shared/native'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { registerPhotoMenu } from '../../components/contextMenu'
import type { FeatureModule } from '../types'
import { CustomLabelsPanel, LabelsSection, XmpPanel } from './panels'
import { newCustomLabel, resolveConflicts, revertSelection, setCustomLabel } from './data'

/** Metadata safety and custom labels (META-02/05/06, RATE-05): inspector panels, sidebar Labels, photo menu. */

function initPhotoMenu(): void {
  registerPhotoMenu({
    async items(): Promise<MenuItemSpec[]> {
      const labels = await rpc('labels.list', {}).catch(logged('metadata.menuLabels', []))
      return [
        {
          label: 'Custom Label',
          submenu: [
            ...labels.map((l) => ({
              label: l.name,
              submenu: [
                { id: `meta:label-on:${l.id}`, label: 'Add to Selection' },
                { id: `meta:label-off:${l.id}`, label: 'Remove from Selection' }
              ]
            })),
            ...(labels.length ? [{ type: 'separator' as const }] : []),
            { id: 'meta:label-new', label: 'New Label with Selection…' }
          ]
        },
        { id: 'meta:revert', label: 'Revert Metadata Change' },
        {
          label: 'Resolve Metadata Conflicts',
          submenu: [
            { id: 'meta:keep', label: 'Keep CK Values' },
            { id: 'meta:file', label: 'Use File Values' },
            { id: 'meta:merge', label: 'Merge Keywords' }
          ]
        }
      ]
    },
    async run(id) {
      if (!id.startsWith('meta:')) return false
      if (id.startsWith('meta:label-on:')) await setCustomLabel(Number(id.slice(14)), true)
      else if (id.startsWith('meta:label-off:')) await setCustomLabel(Number(id.slice(15)), false)
      else if (id === 'meta:label-new') await newCustomLabel(true)
      else if (id === 'meta:revert') await revertSelection()
      else if (id === 'meta:keep' || id === 'meta:file') await resolveConflicts(id === 'meta:keep' ? 'keep' : 'file')
      else if (id === 'meta:merge') await resolveConflicts('merge', 'keywords')
      return true
    }
  })
}

export const feature: FeatureModule = {
  id: 'metadata',
  sidebar: [{ order: 161, Component: LabelsSection }],
  inspector: [
    { order: 12, Component: CustomLabelsPanel },
    { order: 86, Component: XmpPanel }
  ],
  init: initPhotoMenu
}

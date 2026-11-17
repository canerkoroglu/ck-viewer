import type { SelectionDTO } from '@shared/types'
import { t } from '@shared/i18n'
import type { FeatureModule } from '../types'
import { registerPhotoMenu } from '../../components/contextMenu'
import { selectionDto, useApp } from '../../stores/app'
import { mountSheetHost, openSheet } from './host'
import { RenameSheet } from './RenameSheet'
import { ExportSheet } from './ExportSheet'
import { BackupsSettings } from './BackupsSettings'
import { initDevicePrefs } from './devicePrefs'

/** File operations: batch rename (LIB-08), export (LIB-10), catalog backup & restore (LIB-11). */

function withSelection(open: (sel: SelectionDTO) => void): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast(t('fileops.selectPhotosFirst'))
  open(sel)
}

export const openRename = () => withSelection((sel) => openSheet((close) => <RenameSheet sel={sel} onClose={close} />))
export const openExport = () => withSelection((sel) => openSheet((close) => <ExportSheet sel={sel} onClose={close} />))

export const feature: FeatureModule = {
  id: 'fileops',
  settings: [{ order: 85, title: 'Backups & File Operations', label: 'fileops.settingsTitle', Component: BackupsSettings }],
  commands: { 'rename-files': openRename, 'export-photos': openExport },
  init() {
    mountSheetHost()
    void initDevicePrefs()
    registerPhotoMenu({
      items: () => [
        { id: 'fileops:export', label: t('fileops.menu.export') },
        { id: 'fileops:rename', label: t('fileops.menu.rename') }
      ],
      run: (id) => {
        if (id === 'fileops:export') openExport()
        else if (id === 'fileops:rename') openRename()
        else return false
        return true
      }
    })
  }
}

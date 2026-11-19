import type { SelectionDTO } from '@shared/types'
import type { OrganizeScope } from '@shared/contract/fileops'
import { t } from '@shared/i18n'
import type { FeatureModule } from '../types'
import { registerFolderMenu, registerPhotoMenu } from '../../components/contextMenu'
import { selectionDto, useApp } from '../../stores/app'
import { mountSheetHost, openSheet } from './host'
import { RenameSheet } from './RenameSheet'
import { ExportSheet } from './ExportSheet'
import { OrganizeSheet } from './OrganizeSheet'
import { BackupsSettings } from './BackupsSettings'
import { initDevicePrefs } from './devicePrefs'

/** File operations: batch rename (LIB-08), organize into folders (LIB-09), export (LIB-10), catalog backup & restore (LIB-11). */

function withSelection(open: (sel: SelectionDTO) => void): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast(t('fileops.selectPhotosFirst'))
  open(sel)
}

const openOrganizeSheet = (scope: OrganizeScope, scopeLabel: string | null, rootId: number | null) =>
  openSheet((close) => <OrganizeSheet scope={scope} scopeLabel={scopeLabel} rootId={rootId} onClose={close} />)

export const openRename = () => withSelection((sel) => openSheet((close) => <RenameSheet sel={sel} onClose={close} />))
export const openExport = () => withSelection((sel) => openSheet((close) => <ExportSheet sel={sel} onClose={close} />))
export const openOrganize = () => withSelection((sel) => openOrganizeSheet({ kind: 'selection', sel }, null, null))

export const feature: FeatureModule = {
  id: 'fileops',
  settings: [{ order: 85, title: 'Backups & File Operations', label: 'fileops.settingsTitle', Component: BackupsSettings }],
  commands: { 'rename-files': openRename, 'organize-files': openOrganize, 'export-photos': openExport },
  init() {
    mountSheetHost()
    void initDevicePrefs()
    registerPhotoMenu({
      items: () => [
        { id: 'fileops:export', label: t('fileops.menu.export') },
        { id: 'fileops:rename', label: t('fileops.menu.rename') },
        { id: 'fileops:organize', label: t('fileops.menu.organize') }
      ],
      run: (id) => {
        if (id === 'fileops:export') openExport()
        else if (id === 'fileops:rename') openRename()
        else if (id === 'fileops:organize') openOrganize()
        else return false
        return true
      }
    })
    registerFolderMenu({
      items: () => [{ id: 'fileops:organize-folder', label: t('fileops.menu.organize') }],
      run: (id, target) => {
        if (id !== 'fileops:organize-folder') return false
        const label = t('fileops.organize.scopeFolder', { name: target.name })
        if (target.kind === 'root') openOrganizeSheet({ kind: 'root', rootId: target.id }, label, target.id)
        else openOrganizeSheet({ kind: 'folder', folderId: target.id }, label, target.rootId)
        return true
      }
    })
  }
}

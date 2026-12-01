import { t } from '@shared/i18n'
import { addFolder, redoAction, rotatePhoto, rotateSelection, undoAction } from '../lib/actions'
import { useApp } from '../stores/app'
import { runCommand } from '../features'

/** Menu / palette / shortcut commands: feature handlers first, then the shell's own. */
export function command(cmd: string) {
  const st = useApp.getState()
  if (runCommand(cmd)) return
  switch (cmd) {
    case 'add-folder':
      return void addFolder()
    case 'settings':
      return st.go({ view: 'settings', label: t('shell.nav.settings') })
    case 'find':
      return window.dispatchEvent(new Event('ck:focus-search'))
    case 'select-all':
      return st.selectAll()
    case 'select-none':
      return st.selectNone()
    case 'undo':
      return void undoAction()
    case 'redo':
      return void redoAction()
    case 'view-grid':
      return st.setLayout('grid')
    case 'view-list':
      return st.setLayout('list')
    case 'view-timeline':
      return st.setLayout('timeline')
    case 'view-map':
      return st.go({ view: 'map', label: t('shell.nav.map') })
    case 'toggle-sidebar':
      return st.set('sidebar', !st.sidebar)
    case 'toggle-inspector':
      return st.set('inspector', !st.inspector)
    case 'job-center':
      return st.set('jobCenter', !st.jobCenter)
    case 'shortcuts':
      return st.set('shortcuts', !st.shortcuts)
    case 'view-default-all-folders':
      return st.makeFolderDefault()
    // In the viewer: the photo on screen; elsewhere the selection.
    case 'rotate-right':
    case 'rotate-left': {
      const by = cmd === 'rotate-right' ? 90 : -90
      if (st.viewerOpen && st.focusId !== null) return rotatePhoto(st.focusId, by)
      return rotateSelection(by)
    }
    case 'command-palette':
      return st.set('palette', !st.palette)
  }
}

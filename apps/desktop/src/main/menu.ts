import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import type { MenuCommand } from '@shared/native'

/** Native app menu (UI_UX §8: full menu bar on macOS). Items send commands to the focused renderer. */
export function buildAppMenu(): void {
  const send = (cmd: MenuCommand) => () => BrowserWindow.getFocusedWindow()?.webContents.send('ck:command', cmd)
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: send('settings') },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add Folder…', accelerator: 'CmdOrCtrl+O', click: send('add-folder') },
        { type: 'separator' },
        {
          label: 'Import',
          submenu: [
            { label: 'From Lightroom Catalog (.lrcat)…', click: send('import-lightroom') },
            { label: 'From digiKam Database…', click: send('import-digikam') }
          ]
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: send('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: send('select-all') },
        { label: 'Select None', accelerator: 'CmdOrCtrl+D', click: send('select-none') },
        { type: 'separator' },
        { label: 'Find', accelerator: 'CmdOrCtrl+K', click: send('find') },
        { label: 'Find Duplicates…', click: send('find-duplicates') }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Grid', accelerator: 'CmdOrCtrl+1', click: send('view-grid') },
        { label: 'List', accelerator: 'CmdOrCtrl+2', click: send('view-list') },
        { label: 'Timeline', accelerator: 'CmdOrCtrl+3', click: send('view-timeline') },
        { label: 'Map', accelerator: 'CmdOrCtrl+4', click: send('view-map') },
        { type: 'separator' },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+Alt+1', click: send('toggle-sidebar') },
        { label: 'Toggle Inspector', accelerator: 'CmdOrCtrl+Alt+2', click: send('toggle-inspector') },
        { label: 'Job Center', accelerator: 'CmdOrCtrl+J', click: send('job-center') },
        { type: 'separator' },
        { label: 'Larger Thumbnails', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Smaller Thumbnails', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Slideshow', accelerator: 'CmdOrCtrl+Shift+S', click: send('slideshow') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(process.env.CK_DEV ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions, { role: 'reload' } as MenuItemConstructorOptions] : [])
      ]
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: '?', registerAccelerator: false, click: send('shortcuts') },
        { label: 'Command Palette', accelerator: 'CmdOrCtrl+Shift+P', click: send('command-palette') },
        { label: 'OpenStreetMap Copyright', click: () => void shell.openExternal('https://www.openstreetmap.org/copyright') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import type { MenuCommand } from '@shared/native'
import { t } from '@shared/i18n'
import { installUpdateFromFile } from './updater'
import { updateSupport } from './update-file'
import { newCatalog, openCatalogDialog, recentCatalogs, revealCatalog, switchCatalog } from './catalog'
import { log } from '../node/log'

/**
 * Native app menu (UI_UX §8: full menu bar on macOS). Items send commands to the focused renderer. Built after
 * `setLocale`; role items get explicit labels (Electron's own are English only).
 */
export function buildAppMenu(): void {
  const send = (cmd: MenuCommand) => () => BrowserWindow.getFocusedWindow()?.webContents.send('ck:command', cmd)
  const isMac = process.platform === 'darwin'
  const appName = app.name
  // SYS-07: macOS only (null elsewhere); disabled with the reason as tooltip in development builds.
  const update = updateSupport(process.platform, app.isPackaged)
  const updateItems: MenuItemConstructorOptions[] = update
    ? [
        {
          label: t('menu.app.installUpdate'),
          enabled: !update.disabled,
          toolTip: update.disabled ?? undefined,
          click: () => void installUpdateFromFile(BrowserWindow.getFocusedWindow() ?? undefined)
        }
      ]
    : []
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: appName,
          submenu: [
            { role: 'about', label: t('menu.app.about', { app: appName }) },
            ...updateItems,
            { type: 'separator' },
            { label: t('menu.app.settings'), accelerator: 'CmdOrCtrl+,', click: send('settings') },
            { type: 'separator' },
            { role: 'services', label: t('menu.app.services') },
            { type: 'separator' },
            { role: 'hide', label: t('menu.app.hide', { app: appName }) },
            { role: 'hideOthers', label: t('menu.app.hideOthers') },
            { role: 'unhide', label: t('menu.app.showAll') },
            { type: 'separator' },
            { role: 'quit', label: t('menu.app.quit', { app: appName }) }
          ]
        }
      ]
    : []
  const devItems: MenuItemConstructorOptions[] = process.env.CK_DEV
    ? [
        { role: 'toggleDevTools', label: t('menu.view.toggleDevTools') },
        // ⌘R is Rotate Right (Edit menu).
        { role: 'reload', label: t('menu.view.reload'), accelerator: 'F5' }
      ]
    : []
  const quitLabel = process.platform === 'win32' ? t('menu.file.exit') : t('menu.file.quit')
  const focused = () => BrowserWindow.getFocusedWindow() ?? undefined
  const report = (what: string) => (err: unknown) => log.warn(`${what} failed`, String(err))
  // Catalogs: switching relaunches the app into the chosen catalog (main/catalog.ts).
  const recent = recentCatalogs()
  const catalogItems: MenuItemConstructorOptions[] = [
    { label: t('menu.file.newCatalog'), click: () => void newCatalog(focused()).catch(report('new catalog')) },
    { label: t('menu.file.openCatalog'), click: () => void openCatalogDialog(focused()).catch(report('open catalog')) },
    {
      label: t('menu.file.openRecentCatalog'),
      submenu: [
        ...recent.map((c): MenuItemConstructorOptions => ({
          label: c.name,
          type: 'checkbox',
          checked: c.current,
          enabled: c.available,
          toolTip: c.path,
          click: () => void switchCatalog(focused(), c.key).catch(report('switch catalog'))
        })),
        { type: 'separator' },
        { label: t('menu.file.catalogSettings'), click: send('catalog-settings') }
      ]
    },
    { label: t('menu.file.showCatalog'), click: () => revealCatalog() }
  ]
  const template: MenuItemConstructorOptions[] = [
    ...appMenu,
    {
      label: t('menu.file.title'),
      submenu: [
        { label: t('menu.file.addFolder'), accelerator: 'CmdOrCtrl+O', click: send('add-folder') },
        { type: 'separator' },
        ...catalogItems,
        { type: 'separator' },
        { label: t('menu.file.goToFolder'), accelerator: 'CmdOrCtrl+G', click: send('go-to') },
        // Alt+arrows stay with text fields when one is focused, so the renderer handles them (accelerator shown only).
        { label: t('menu.file.nextFolder'), accelerator: 'Alt+Down', registerAccelerator: false, click: send('next-folder') },
        { label: t('menu.file.previousFolder'), accelerator: 'Alt+Up', registerAccelerator: false, click: send('prev-folder') },
        { label: t('menu.file.enclosingFolder'), accelerator: 'Alt+Left', registerAccelerator: false, click: send('parent-folder') },
        { type: 'separator' },
        {
          label: t('menu.file.import'),
          submenu: [
            { label: t('menu.file.importLightroom'), click: send('import-lightroom') },
            { label: t('menu.file.importCard'), accelerator: 'CmdOrCtrl+Shift+I', click: send('import-card') },
            { type: 'separator' },
            { label: t('menu.file.importDigikam'), click: send('import-digikam') },
            ...(isMac ? [{ label: t('menu.file.importApplePhotos'), click: send('import-applephotos') }] : [])
          ]
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: t('menu.file.closeWindow') } : { role: 'quit', label: quitLabel }
      ]
    },
    {
      label: t('common.edit'),
      submenu: [
        { label: t('common.undo'), accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: t('menu.edit.redo'), accelerator: 'Shift+CmdOrCtrl+Z', click: send('redo') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { type: 'separator' },
        { label: t('menu.edit.selectAll'), accelerator: 'CmdOrCtrl+A', click: send('select-all') },
        { label: t('menu.edit.selectNone'), accelerator: 'CmdOrCtrl+D', click: send('select-none') },
        { type: 'separator' },
        { label: t('menu.edit.find'), accelerator: 'CmdOrCtrl+K', click: send('find') },
        { label: t('menu.edit.findDuplicates'), click: send('find-duplicates') },
        { type: 'separator' },
        { label: t('menu.edit.rotateRight'), accelerator: 'CmdOrCtrl+R', click: send('rotate-right') },
        { label: t('menu.edit.rotateLeft'), accelerator: 'CmdOrCtrl+Alt+R', click: send('rotate-left') }
      ]
    },
    {
      label: t('menu.view.title'),
      submenu: [
        { label: t('menu.view.grid'), accelerator: 'CmdOrCtrl+1', click: send('view-grid') },
        { label: t('menu.view.list'), accelerator: 'CmdOrCtrl+2', click: send('view-list') },
        { label: t('menu.view.timeline'), accelerator: 'CmdOrCtrl+3', click: send('view-timeline') },
        { label: t('menu.view.map'), accelerator: 'CmdOrCtrl+4', click: send('view-map') },
        { type: 'separator' },
        { label: t('menu.view.toggleSidebar'), accelerator: 'CmdOrCtrl+Alt+1', click: send('toggle-sidebar') },
        { label: t('menu.view.toggleInspector'), accelerator: 'CmdOrCtrl+Alt+2', click: send('toggle-inspector') },
        { label: t('menu.view.jobCenter'), accelerator: 'CmdOrCtrl+J', click: send('job-center') },
        { type: 'separator' },
        { label: t('menu.view.largerThumbnails'), accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: t('menu.view.smallerThumbnails'), accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: t('menu.view.slideshow'), accelerator: 'CmdOrCtrl+Shift+S', click: send('slideshow') },
        { type: 'separator' },
        { label: t('menu.view.quickLook'), accelerator: 'Space', registerAccelerator: false, click: send('quick-look') },
        { label: t('menu.view.cycleTileStyle'), accelerator: 'Shift+J', registerAccelerator: false, click: send('tile-style') },
        { label: t('menu.view.cyclePreviewPane'), accelerator: 'CmdOrCtrl+Alt+P', click: send('preview-pane') },
        { label: t('menu.view.stepThrough'), accelerator: 'CmdOrCtrl+Shift+A', click: send('step-all') },
        { label: t('menu.view.viewDefaultAllFolders'), click: send('view-default-all-folders') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.toggleFullScreen') },
        ...devItems
      ]
    },
    {
      role: 'windowMenu',
      label: t('menu.window.title'),
      // Electron's default Window submenu, spelled out so its items are labelled too.
      submenu: isMac
        ? [
            { role: 'minimize', label: t('menu.window.minimize') },
            { role: 'zoom', label: t('menu.window.zoom') },
            { type: 'separator' },
            { role: 'front', label: t('menu.window.bringAllToFront') }
          ]
        : [
            { role: 'minimize', label: t('menu.window.minimize') },
            { role: 'close', label: t('common.close') }
          ]
    },
    {
      role: 'help',
      label: t('menu.help.title'),
      submenu: [
        { label: t('menu.help.tour'), click: send('tour') },
        { label: t('menu.help.shortcuts'), accelerator: '?', registerAccelerator: false, click: send('shortcuts') },
        { label: t('menu.help.commandPalette'), accelerator: 'CmdOrCtrl+Shift+P', click: send('command-palette') },
        { label: t('menu.help.osmCopyright'), click: () => void shell.openExternal('https://www.openstreetmap.org/copyright') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

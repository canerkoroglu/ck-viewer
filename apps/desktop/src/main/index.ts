import { app, BrowserWindow, powerMonitor, session, shell, systemPreferences, nativeTheme } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { registerScheme, handleScheme, handleAppScheme } from './protocol'
import { APP_ORIGIN, appUrlMatcher, rendererRequestAllowed } from './scheme'
import { startProcesses, stopProcesses, connectRenderer, peer, tryPeer } from './supervisor'
import { queueOpened, registerIpc } from './ipc'
import { resolvePathToken } from './path-tokens'
import { buildAppMenu } from './menu'
import { initNet, setOffline, gatewayFetch, isOffline } from './net'
import { offlineFromCoreEvent } from './gateway'
import { initSecrets, getVectorKey } from './secrets'
import { download } from './download'
import { llmMainHandlers } from './llm'
import { initLog, log } from '../node/log'

/** Main process: thin broker (SYSTEM_ARCHITECTURE §2.1). No SQL except thumbs PK lookups; no decoding. */

// Last-resort handlers: log instead of Electron's modal error dialog and keep the app running. Main holds no
// catalog state (Core is the writer and is supervised separately), so continuing after a failed handler is safe.
process.on('uncaughtException', (err) => log.error('main: uncaught exception', err))
process.on('unhandledRejection', (reason) => log.error('main: unhandled rejection', reason))

const dev = !app.isPackaged
if (dev) process.env.CK_DEV = '1'
app.setName('CK Viewer')
// Isolated profiles for development and automated tests.
if (process.env.CK_USER_DATA_DIR) app.setPath('userData', process.env.CK_USER_DATA_DIR)
registerScheme()

const outDir = import.meta.dirname
const resourcesDir = dev ? join(outDir, '../../resources') : join(process.resourcesPath, 'resources')
const rendererUrl = process.env.ELECTRON_RENDERER_URL
const isAppUrl = appUrlMatcher(rendererUrl)

if (!app.requestSingleInstanceLock()) app.quit()

let mainWindow: BrowserWindow | null = null

/** Tell the renderer Finder handed us paths (it also takes the queue once on startup). */
function notifyOpened(): void {
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!w) {
    if (app.isReady()) mainWindow = createWindow()
    return
  }
  if (w.isMinimized()) w.restore()
  w.focus()
  if (!w.webContents.isLoading()) w.webContents.send('ck:command', 'open-pending')
}

// Finder "Open With ▸ CK Viewer", dock drops, `open -a`: may arrive before `ready` (cold launch) — queue them.
app.on('open-file', (e, path) => {
  e.preventDefault()
  queueOpened([path])
  if (app.isReady()) notifyOpened()
})

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#1c1c1e',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(outDir, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => {
    connectRenderer(win.webContents)
    win.webContents.send('ck:command', 'open-pending')
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (rendererUrl) void win.loadURL(rendererUrl)
  else void win.loadURL(`${APP_ORIGIN}/index.html`)
  return win
}

function hardenSession(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !rendererRequestAllowed(details.url, rendererUrl) }))
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData')
  initLog(join(userData, 'logs'), 'main')
  initNet(userData)
  initSecrets(userData)
  hardenSession()
  handleScheme(join(userData, 'cache'))
  handleAppScheme(join(outDir, '../renderer'))
  registerIpc(isAppUrl)
  buildAppMenu()

  startProcesses({
    outDir,
    env: { CK_USER_DATA: userData, CK_RESOURCES: resourcesDir, ...(dev ? { CK_DEV: '1' } : {}) },
    mainHandlers: {
      ...llmMainHandlers,
      'main.resolvePathToken': ({ token }: { token: string }) => resolvePathToken(token),
      'main.vectorKey': async () => {
        const k = await getVectorKey()
        return k ? new Uint8Array(k) : null
      },
      'main.isOffline': () => isOffline(),
      /** Gateway fetch for Core/AI (model downloads): returns bytes; streaming downloads use main.download. */
      'main.fetchJson': async ({ url, purpose }: { url: string; purpose: string }) => {
        const r = await gatewayFetch(url, { purpose })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const json: unknown = await r.json()
        return json
      },
      'main.download': async ({ url, dest, purpose, sha256 }: { url: string; dest: string; purpose: string; sha256?: string }) => {
        return download(url, dest, purpose, sha256, (done, total) => tryPeer('core')?.emit('download.progress', { url, done, total }))
      }
    },
    onCoreEvent: (event, payload) => {
      const off = offlineFromCoreEvent(event, payload)
      if (off !== null) setOffline(off)
    }
  })

  // Throttle background AI/CPU work on battery (SYS-03).
  const updatePower = () =>
    tryPeer('core')
      ?.call('core.setThrottled', { on: powerMonitor.isOnBatteryPower() })
      // Core restarting: the next power event or Core's own startup state catches up.
      .catch((err: unknown) => log.debug('throttle update failed', String(err)))
  powerMonitor.on('on-battery', updatePower)
  powerMonitor.on('on-ac', updatePower)
  setTimeout(updatePower, 4000)

  // Offline switch is a catalog setting; mirror it into the gateway once Core is up.
  setTimeout(async () => {
    try {
      const s = await peer('core').call<Record<string, unknown>>('core.invoke', { method: 'settings.getAll', params: {} })
      setOffline(s['privacy.offline'] === true)
    } catch (err) {
      log.warn('could not read settings', String(err))
    }
  }, 1500)

  if (process.platform === 'darwin') {
    // Accent / highlight colour changes in System Settings › Appearance: the renderer re-reads app.info.
    const accentChanged = () => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ck:command', 'accent-changed')
    }
    systemPreferences.subscribeNotification('AppleColorPreferencesChangedNotification', accentChanged)
    systemPreferences.subscribeNotification('AppleAquaColorVariantChanged', accentChanged)
  }
  // Dark until the renderer applies the saved theme (app.setTheme), so a dark-theme launch never flashes white.
  nativeTheme.themeSource = 'dark'
  mainWindow = createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) mainWindow = createWindow()
  })
})

app.on('second-instance', (_e, argv) => {
  // Packaged builds only: in development argv also carries the project path.
  if (app.isPackaged) queueOpened(argv.slice(1).filter((a) => a.startsWith('/') && existsSync(a)))
  notifyOpened()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  void stopProcesses().finally(() => app.exit(0))
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

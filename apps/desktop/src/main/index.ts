import { app, BrowserWindow, powerMonitor, session, shell, systemPreferences, nativeTheme } from 'electron'
import { join } from 'node:path'
import { registerScheme, handleScheme, handleAppScheme, APP_ORIGIN } from './protocol'
import { startProcesses, stopProcesses, connectRenderer, peer, tryPeer } from './supervisor'
import { registerIpc, resolvePathToken } from './ipc'
import { buildAppMenu } from './menu'
import { initNet, setOffline, gatewayFetch, isOffline } from './net'
import { initSecrets, getVectorKey } from './secrets'
import { download } from './download'
import { llmMainHandlers } from './llm'
import { initLog, log } from '../node/log'

/** Main process: thin broker (SYSTEM_ARCHITECTURE §2.1). No SQL except thumbs PK lookups; no decoding. */

const dev = !app.isPackaged
if (dev) process.env.CK_DEV = '1'
app.setName('CK Viewer')
// Isolated profiles for development and automated tests.
if (process.env.CK_USER_DATA_DIR) app.setPath('userData', process.env.CK_USER_DATA_DIR)
registerScheme()

const outDir = import.meta.dirname
const resourcesDir = dev ? join(outDir, '../../resources') : join(process.resourcesPath, 'resources')
const rendererUrl = process.env.ELECTRON_RENDERER_URL
const isAppUrl = (url: string) => (rendererUrl ? url.startsWith(rendererUrl) : url.startsWith(APP_ORIGIN + '/'))

if (!app.requestSingleInstanceLock()) app.quit()

let mainWindow: BrowserWindow | null = null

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
  win.webContents.on('did-finish-load', () => connectRenderer(win.webContents))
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
  // Renderer never reaches the network: only app origin, ck:, data:, blob:, devtools, and the dev server.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url
    const ok =
      u.startsWith('ck://') ||
      u.startsWith('app://') ||
      u.startsWith('data:') ||
      u.startsWith('blob:') ||
      u.startsWith('devtools://') ||
      u.startsWith('chrome-extension://') ||
      (!!rendererUrl && (u.startsWith(rendererUrl) || u.startsWith(rendererUrl.replace('http', 'ws'))))
    cb({ cancel: !ok })
  })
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
        return (await r.json()) as unknown
      },
      'main.download': async ({ url, dest, purpose, sha256 }: { url: string; dest: string; purpose: string; sha256?: string }) => {
        return download(url, dest, purpose, sha256, (done, total) => tryPeer('core')?.emit('download.progress', { url, done, total }))
      }
    },
    onCoreEvent: (event, payload) => {
      if (event === 'settings.changed') {
        const p = payload as { key: string; value: unknown }
        if (p.key === 'privacy.offline') setOffline(p.value === true)
      }
    }
  })

  // Throttle background AI/CPU work on battery (SYS-03).
  const updatePower = () => tryPeer('core')?.call('core.setThrottled', { on: powerMonitor.isOnBatteryPower() }).catch(() => undefined)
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
    try {
      process.env.CK_ACCENT = systemPreferences.getAccentColor()
    } catch {
      /* not available */
    }
  }
  nativeTheme.themeSource = 'dark'
  mainWindow = createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) mainWindow = createWindow()
  })
})

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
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

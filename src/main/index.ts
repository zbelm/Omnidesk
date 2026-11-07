import { app, BrowserWindow, dialog, protocol, session, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_SCHEME, APP_URL, makeTrustedCheck, mimeFor, resolveAppFile } from './appProtocol'
import { openAppDb } from './db'
import { registerIpc, type IpcHandle } from './ipc/register'
import { PREVIEW_SCHEME } from './services/previews'
import { createLogger } from './services/logger'

// The preview scheme must be declared before the app is ready. It serves project files to sandboxed preview frames only.
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true } },
  // The app's own UI. `supportFetchAPI` lets its module scripts, fonts and the pdf.js worker load; nothing else is granted.
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

const isDev = !app.isPackaged && !!process.env['ELECTRON_RENDERER_URL']
let mainWindow: BrowserWindow | null = null
let ipc: IpcHandle | null = null
const log = createLogger(join(app.getPath('userData'), 'logs'))

// A background failure (a provider stream, an agent, a watcher) must be recorded, not silently lost or allowed to take the window down.
process.on('uncaughtException', (e) => log.error('main:uncaughtException', e))
process.on('unhandledRejection', (e) => log.error('main:unhandledRejection', e))

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // Tailwind/Motion set inline styles
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  `frame-src ${PREVIEW_SCHEME}:`, // sandboxed local previews only
  "worker-src 'self' blob:", // pdf.js
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

const DEV_CSP = PROD_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace(
  "connect-src 'self'",
  "connect-src 'self' ws://localhost:* http://localhost:*"
)

const rendererRoot = () => join(__dirname, '../renderer')
const isTrustedUrl = makeTrustedCheck({ devUrl: isDev ? (process.env['ELECTRON_RENDERER_URL'] as string) : null })

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0c0f',
    title: 'OmniDesk',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0c0f', symbolColor: '#a1a1aa', height: 40 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // If the renderer process crashes, say so in the log and reload the UI (data lives in the main process, so nothing is lost). Give up after 3 crashes in a minute.
  const crashes: number[] = []
  mainWindow.webContents.on('render-process-gone', (_e, d) => {
    log.error('window:render-process-gone', new Error(`reason=${d.reason} exitCode=${d.exitCode}`))
    const now = Date.now(); crashes.push(now)
    while (crashes.length && now - crashes[0] > 60_000) crashes.shift()
    if (d.reason === 'clean-exit') return
    if (crashes.length > 3) { dialog.showErrorBox('OmniDesk', 'The window keeps crashing. Close and reopen OmniDesk. Details are in the log file (Settings → Security → Open log folder).'); return }
    mainWindow?.webContents.reload()
  })
  mainWindow.on('unresponsive', () => log.warn('window', 'unresponsive'))
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain) log.error('window:did-fail-load', new Error(`${code} ${desc} ${url.slice(0, 80)}`)) })

  // The app window never navigates away and never opens child windows; links go to the OS browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isTrustedUrl(url)) {
      e.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  mainWindow.webContents.on('will-redirect', (e, url) => { if (!isTrustedUrl(url)) e.preventDefault() })
  mainWindow.on('closed', () => { mainWindow = null })

  if (isDev) void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'] as string)
  else void mainWindow.loadURL(APP_URL)
}

// Single instance
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    // Deny all permission requests from the app window by default.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      // Sandboxed previews carry their OWN, stricter policy (no network, no framing of anything). Never replace it with the app's.
      if (details.url.startsWith(`${PREVIEW_SCHEME}:`)) return cb({ responseHeaders: details.responseHeaders })
      cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [isDev ? DEV_CSP : PROD_CSP] } })
    })

    let db
    try { db = openAppDb() } catch (e) {
      // A damaged or newer database must be explained, not shown as a blank window or a silent exit. Nothing is deleted or reset.
      log.error('startup:database', e)
      dialog.showErrorBox('OmniDesk could not open its data', `The database in ${app.getPath('userData')} could not be opened or upgraded:

${e instanceof Error ? e.message : String(e)}

Your data has not been changed. Details are in ${log.file}`)
      app.quit()
      return
    }
    log.info('app', `started v${app.getVersion()} (${app.isPackaged ? 'packaged' : 'unpackaged'}, electron ${process.versions.electron})`)
    ipc = registerIpc(db, () => mainWindow, isTrustedUrl, log)
    protocol.handle(PREVIEW_SCHEME, (req) => {
      const r = ipc?.preview(req.url, req.method) ?? { status: 503, headers: {}, body: 'Not ready' }
      return new Response(r.body as BodyInit, { status: r.status, headers: r.headers })
    })
    protocol.handle(APP_SCHEME, async (req) => {
      const file = resolveAppFile(rendererRoot(), req.url)
      if (!file) return new Response('Not found', { status: 404 })
      try {
        return new Response(new Uint8Array(await readFile(file)), { status: 200, headers: { 'Content-Type': mimeFor(file), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
      } catch { return new Response('Not found', { status: 404 }) }
    })
    createWindow()
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  })

  // Hardening for every web contents we ever create (including provider views): no <webview> tags, ever.
  app.on('web-contents-created', (_e, wc) => { wc.on('will-attach-webview', (ev) => ev.preventDefault()) })
  app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') log.error('child-process-gone', new Error(`${d.type} reason=${d.reason} exitCode=${d.exitCode}`)) })
  app.on('before-quit', () => ipc?.destroy())

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}

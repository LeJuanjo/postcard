import { shownVersion } from '../package.json'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, safeStorage, screen, session, Tray } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyLogin, Organizer } from './organizer'
import { Pictures } from './pictures'
import { Store } from './store'

const here = __dirname
const NAME = 'Postcard'
/** The app's first name. Folders made under it stay in use, so nothing is lost or moved. */
const BEFORE = 'Instagram Organizer'
const kept = (where: 'appData' | 'documents') => existsSync(path.join(app.getPath(where), BEFORE)) && !existsSync(path.join(app.getPath(where), NAME))
if (process.env.ORGANIZER_DATA) app.setPath('userData', process.env.ORGANIZER_DATA)
else if (kept('appData')) app.setPath('userData', path.join(app.getPath('appData'), BEFORE))
if (process.env.ORGANIZER_TEST && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true)
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'photo', privileges: { standard: true, secure: true } },
])

const ACTIONS = ['createPost', 'addPhotos', 'savePost', 'hideAlert', 'getUpdate', 'checkUpdate', 'openReleases', 'approve', 'unapprove', 'deletePost', 'move', 'swapDates', 'postNow', 'resolve', 'skipDay', 'swapFiller', 'savePhoto', 'dismiss', 'dropFiles',
  'saveSettings', 'addInbox', 'setInbox', 'removeInbox', 'results', 'setTheme', 'connect', 'disconnect', 'refreshStatus', 'linkThreads', 'useToken', 'askClaude', 'setLaunchAtLogin', 'finishWelcome', 'copyPrompt', 'prepareOnline', 'copyAiPrompt', 'copyKey', 'showKey', 'copyText', 'openFolder', 'openLink', 'importFeed', 'importAutopilot', 'state'] as const

let window: BrowserWindow | null = null
let tray: Tray | null = null
let organizer: Organizer
let quitting = false

function open(): void {
  if (window) { window.show(); window.focus(); return }
  const last = organizer.store.config.window
  const visible = last && screen.getAllDisplays().some(({ workArea: a }) => last.x < a.x + a.width - 80 && last.x + last.width > a.x + 80 && last.y >= a.y - 20 && last.y < a.y + a.height - 80)
  window = new BrowserWindow({
    width: 1280, height: 860, ...(visible ? { x: last.x, y: last.y, width: last.width, height: last.height } : {}), minWidth: 940, minHeight: 640, show: false, title: NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181a' : '#f4f4f3',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default', autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, spellcheck: true },
  })
  if (visible && last.maximized) window.maximize()
  window.once('ready-to-show', () => window?.show())
  window.on('focus', () => organizer.tick(true))
  // Closing the window keeps the app running quietly, so captions and changes keep arriving.
  const remember = () => { if (window && !window.isMinimized() && !window.isFullScreen()) organizer.store.setConfig({ window: { ...window.getNormalBounds(), maximized: window.isMaximized() } }) }
  window.on('close', (event) => { remember(); if (!quitting) { event.preventDefault(); window?.hide() } })
  window.on('closed', () => { window = null })
  void window.loadURL('app://ui/index.html')
}

/** Menu entries and their shortcuts are carried out by the page. */
function tell(what: string): void {
  const fresh = !window
  open()
  if (fresh) window!.webContents.once('did-finish-load', () => setTimeout(() => window?.webContents.send('open', what), 300))
  else window!.webContents.send('open', what)
}

function menus(): void {
  const mac = process.platform === 'darwin'
  const item = (label: string, what: string, accelerator?: string) => ({ label, accelerator, click: () => tell(what) })
  const settings = item(mac ? 'Settings…' : 'Settings', 'settings', 'CmdOrCtrl+,')
  const updates = item('Check for Updates…', 'updates')
  const line = { type: 'separator' as const }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: app.name, submenu: [{ role: 'about' as const }, updates, line, settings, line, { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }, line, { role: 'quit' as const }] }] : []),
    { label: 'File', submenu: [item('New Post', 'new', 'CmdOrCtrl+N'), item('Add Inbox Folder…', 'folder', 'CmdOrCtrl+O'), item('Write Captions Now', 'captions'), line, ...(mac ? [{ role: 'close' as const }] : [settings, line, { label: 'Quit', accelerator: 'Ctrl+Q', click: () => app.quit() }])] },
    { role: 'editMenu' }, { label: 'View', submenu: [...['Calendar', 'Inbox', 'Grid', 'Library', 'Results'].map((name, i) => item(name, name.toLowerCase(), `CmdOrCtrl+${i + 1}`)), line, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' },
    { role: 'help', submenu: [item('Setup Guide', 'setup'), item('Keyboard Shortcuts', 'shortcuts', 'CmdOrCtrl+/'), ...(mac ? [] : [line, updates])] },
  ]))
  const icon = nativeImage.createFromPath(path.join(here, 'icons', mac ? 'trayTemplate.png' : 'tray.png'))
  if (mac) icon.setTemplateImage(true)
  tray = new Tray(icon)
  tray.setToolTip(NAME)
  tray.setContextMenu(Menu.buildFromTemplate([{ label: `Open ${NAME}`, click: open }, { label: 'New post', click: () => tell('new') }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]))
  if (!mac) tray.on('click', open)
}

if (!process.env.ORGANIZER_TEST && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', open)
  app.on('activate', open)
  app.on('window-all-closed', () => {})
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => organizer?.stop())
  // No page may open windows, leave the app or ask for permissions.
  app.on('web-contents-created', (_, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })

  void app.whenReady().then(() => {
    app.setAboutPanelOptions({ applicationVersion: shownVersion, version: '' })
    app.setAppUserModelId('photography.lejuanjo.organizer')
    session.defaultSession.setPermissionRequestHandler((_, __, answer) => answer(false))
    const dir = app.getPath('userData')
    const pictures = new Pictures(dir, path.join(here, 'worker-preload.cjs'))
    protocol.handle('app', (request) => {
      const root = path.join(here, 'ui')
      const file = path.normalize(path.join(root, decodeURIComponent(new URL(request.url).pathname)))
      if (!file.startsWith(root + path.sep)) return new Response(null, { status: 404 })
      return net.fetch(pathToFileURL(file).href)
    })
    protocol.handle('photo', async (request) => {
      const url = new URL(request.url)
      const id = url.pathname.slice(1)
      if (!/^[0-9a-f]{64}$/.test(id)) return new Response(null, { status: 404 })
      const original = url.hostname === 'original' ? organizer.inbox.photos.find((p) => p.id === id)?.path : undefined
      if (url.hostname === 'original' && !original) return new Response(null, { status: 404 })
      const file = original ?? (url.hostname === 'copy' ? pictures.copyPath(id) : pictures.thumbPath(id))
      try { return await net.fetch(pathToFileURL(file).href) } catch { return new Response(null, { status: 404 }) }
    })

    const captions = process.env.ORGANIZER_CAPTIONS ?? path.join(app.getPath('documents'), kept('documents') ? BEFORE : NAME, 'captions')
    const online = process.env.ORGANIZER_ONLINE ?? path.join(path.dirname(captions), 'online half')
    organizer = new Organizer(new Store(dir), pictures, captions, online, () => window)
    organizer.push = (state) => {
      window?.webContents.send('state', state)
      const alert = state.alerts.find((a) => a.serious)
      tray?.setToolTip(alert ? `${NAME}: ${alert.title}` : NAME)
    }
    organizer.show = open
    ipcMain.handle('call', async (event, name: string, args) => {
      if (event.sender !== window?.webContents || !(ACTIONS as readonly string[]).includes(name)) return { error: 'Not allowed.' }
      try { return { value: await (organizer as any)[name](args) } } catch (error) { return { error: error instanceof Error ? error.message : String(error) } }
    })
    organizer.start()
    nativeTheme.themeSource = organizer.store.config.theme
    applyLogin(organizer.store.config.launchAtLogin)
    menus()
    setInterval(() => { organizer.countNight(); organizer.tick() }, 60_000)
    powerMonitor.on('resume', () => organizer.tick(true))
    const hidden = process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin)
    if (!hidden) open()
  })
}

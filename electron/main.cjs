// VidBandit desktop app: the same web build, served from inside the app (works offline), with OS file
// associations and updates from GitHub Releases. Videos opened from the OS are streamed from disk, never read whole.
'use strict'

const { app, BrowserWindow, Menu, ipcMain, net, protocol, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pathToFileURL } = require('node:url')

/** Vite's `base` for the web build (vite.config.ts). */
const BASE = '/VidBandit/'
const ORIGIN = 'app://vidbandit'
const WEB = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist')
/** Unsigned macOS builds can't replace themselves (Squirrel.Mac checks the signature); they link to the release instead. */
const MAC_SIGNED = false
const RELEASES = 'https://github.com/MohammadAdib/VidBandit/releases'

/** Keep in sync with VIDEO_EXT in src/main.ts. */
const VIDEO_TYPES = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  ogv: 'video/ogg', '3gp': 'video/3gpp', avi: 'video/x-msvideo', ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t',
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
])
// Launch speed: Chromium starts its helper processes one at a time, and where security software checks each new
// process (e.g. Defender for Endpoint) every launch costs 300-700 ms. The network service only serves the bundled
// page and the update check here, so running it inside this process saves a launch before the page's own (~0.8 s).
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')

let win = null
let rendererReady = false
let pendingPaths = []
let updateState = null // last update message, replayed when the page (re)loads
/** Videos handed to the page, by the id in their app:// URL. */
const videos = new Map()
let videoSeq = 0

const extOf = (p) => path.extname(p).slice(1).toLowerCase()
const isVideo = (p) => extOf(p) in VIDEO_TYPES

/** Video paths in a command line (first launch, or a second launch forwarded to this one). */
function videoArgs(argv) {
  return argv.slice(1).filter((a) => !a.startsWith('-') && isVideo(a) && fs.existsSync(a)).map((a) => path.resolve(a))
}

// ------------------------------------------------------------------ single instance + OS file opens
const smoke = process.env.VIDBANDIT_SMOKE // automated check: open a file, screenshot, quit
if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    openPaths(videoArgs(argv))
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  // macOS delivers files (Finder "Open With", dock drops) through this event, possibly before `ready`
  app.on('open-file', (e, p) => {
    e.preventDefault()
    openPaths([p])
  })
  pendingPaths.push(...videoArgs(process.argv))
  app.whenReady().then(start)
}

app.on('window-all-closed', () => app.quit())

function start() {
  protocol.handle('app', serve)
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]))
  } else {
    Menu.setApplicationMenu(null) // the app has its own toolbar and shortcuts
  }
  ipcMain.on('desktop:ready', (e) => {
    if (e.sender !== win?.webContents) return
    rendererReady = true
    flushPaths()
    if (updateState) win.webContents.send('desktop:update', updateState)
  })
  // Not silent, so the installer's progress shows while the window is gone; it reopens the app when done.
  ipcMain.on('desktop:restart-to-update', () => require('electron-updater').autoUpdater.quitAndInstall(false, true))
  createWindow()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
  if (smoke) runSmokeTest()
  else win.webContents.once('did-finish-load', () => setTimeout(checkForUpdates, 2000)) // keep it off the launch path
}

/** app://vidbandit/VidBandit/... is the web build; app://vidbandit/__video/<id>/<name> streams an opened video. */
async function serve(req) {
  const { pathname } = new URL(req.url)
  const v = /^\/__video\/(\d+)\//.exec(pathname)
  if (v) return serveVideo(req, v[1])
  let rel = decodeURIComponent(pathname)
  rel = rel.startsWith(BASE) ? rel.slice(BASE.length) : rel.replace(/^\/+/, '')
  const file = path.resolve(WEB, rel || 'index.html')
  if (file !== WEB && !file.startsWith(WEB + path.sep)) return new Response('Forbidden', { status: 403 })
  try {
    const stat = await fs.promises.stat(file)
    return net.fetch(pathToFileURL(stat.isDirectory() ? path.join(file, 'index.html') : file).toString())
  } catch {
    return new Response('Not found', { status: 404 })
  }
}

/**
 * Streams an opened video with byte ranges, so the player and the decoder read only what they show, the way they
 * read a picked file in the browser. A multi-hour recording costs nothing to open.
 */
async function serveVideo(req, id) {
  const file = videos.get(id)
  let size
  try {
    size = file ? (await fs.promises.stat(file)).size : -1
  } catch {
    size = -1
  }
  if (size < 0) return new Response('Not found', { status: 404 })
  const headers = { 'Content-Type': VIDEO_TYPES[extOf(file)] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
  let start = 0
  let end = size - 1
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
  const ranged = !!m && (m[1] !== '' || m[2] !== '')
  if (ranged) {
    if (m[1] !== '') {
      start = Number(m[1])
      if (m[2] !== '') end = Math.min(Number(m[2]), size - 1)
    } else start = Math.max(0, size - Number(m[2]))
    if (start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = String(size ? end - start + 1 : 0)
  const body = req.method === 'HEAD' || !size ? null : Readable.toWeb(fs.createReadStream(file, { start, end }))
  return new Response(body, { status: ranged ? 206 : 200, headers })
}

// ------------------------------------------------------------------ window
const stateFile = () => path.join(app.getPath('userData'), 'window.json')

function createWindow() {
  let saved = {}
  try {
    saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
  } catch {}
  win = new BrowserWindow({
    width: saved.width ?? 1400,
    height: saved.height ?? 900,
    x: saved.x,
    y: saved.y,
    minWidth: 720,
    minHeight: 520,
    title: 'VidBandit',
    backgroundColor: '#0a0b10',
    show: false,
    autoHideMenuBar: true,
    // Windows: no system title bar. The page's top bar takes its place and Windows draws its buttons, with snap
    // layouts, over the page's top right corner (style.css .own-bar). Its height matches the top bar's.
    ...(process.platform === 'win32' && {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#e8ebf2', height: 58 },
    }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, spellcheck: false },
  })
  // Show the window right away (painted in backgroundColor) rather than after the page's first paint, which
  // waits on the renderer process starting.
  if (saved.maximized) win.maximize()
  if (!smoke) win.show()
  win.on('close', () => {
    try {
      fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
    } catch {}
  })
  win.on('closed', () => {
    win = null
    rendererReady = false
  })

  const wc = win.webContents
  wc.on('did-start-loading', () => (rendererReady = false))
  // links leave the app; the app itself never navigates away
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN)) return
    e.preventDefault()
    if (/^https?:/i.test(url)) shell.openExternal(url)
  })
  // Anything saved as a download: native Save dialog, starting in the folder used last time
  wc.session.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(lastSaveDir(), item.getFilename()) })
    item.once('done', (_ev, state) => state === 'completed' && rememberSaveDir(path.dirname(item.getSavePath())))
  })
  // Launched with a file: `?open` makes the page show a spinner, not the home screen, until it arrives.
  const launchFile = pendingPaths.at(-1)
  win.loadURL(ORIGIN + BASE + (launchFile ? `?open=${encodeURIComponent(path.basename(launchFile))}` : ''))
}

let saveDir = null
function lastSaveDir() {
  if (saveDir) return saveDir
  try {
    saveDir = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'save.json'), 'utf8')).dir
  } catch {}
  return saveDir && fs.existsSync(saveDir) ? saveDir : app.getPath('downloads')
}
function rememberSaveDir(dir) {
  saveDir = dir
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'save.json'), JSON.stringify({ dir }))
  } catch {}
}

// ------------------------------------------------------------------ opening files
function openPaths(paths) {
  pendingPaths.push(...paths.filter(isVideo))
  flushPaths()
}

/** Hands the page the latest video opened from the OS (one plays at a time): its details and a URL to stream it from. */
async function flushPaths() {
  if (!win || !rendererReady || !pendingPaths.length) return
  const next = pendingPaths.pop()
  pendingPaths = []
  try {
    const st = await fs.promises.stat(next)
    const id = String(++videoSeq)
    videos.set(id, next)
    const name = path.basename(next)
    win?.webContents.send('desktop:open', { name, size: st.size, lastModified: Math.round(st.mtimeMs), url: `${ORIGIN}/__video/${id}/${encodeURIComponent(name)}` })
  } catch (err) {
    console.error('open failed', err)
    win?.webContents.send('desktop:open', null, `Couldn't open ${path.basename(next)}: ${err.code ?? err.message}`)
  }
}

// ------------------------------------------------------------------ updates
/**
 * Checks GitHub Releases at launch and downloads in the background. The page then asks whether to
 * restart and update now; one that's put off installs (silently) when the app is closed.
 */
function checkForUpdates() {
  if (!app.isPackaged) return
  if (process.platform === 'linux' && !process.env.APPIMAGE) return // only AppImages can self-update
  const { autoUpdater } = require('electron-updater')
  const canInstall = process.platform !== 'darwin' || MAC_SIGNED
  autoUpdater.autoDownload = canInstall
  autoUpdater.autoInstallOnAppQuit = canInstall
  const send = (state) => {
    updateState = state
    if (win && rendererReady) win.webContents.send('desktop:update', state)
  }
  autoUpdater.on('update-available', (info) => {
    if (!canInstall) send({ state: 'available', version: info.version, url: `${RELEASES}/tag/v${info.version}` })
  })
  autoUpdater.on('update-downloaded', (info) => send({ state: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => console.warn('update check failed:', err?.message ?? err))
  autoUpdater.checkForUpdates().catch(() => {})
}

// ------------------------------------------------------------------ smoke test (CI / local)
/** VIDBANDIT_SMOKE=<out dir> electron . <video>: waits for the video, saves a screenshot + report, quits. */
function runSmokeTest() {
  const out = path.resolve(smoke)
  fs.mkdirSync(out, { recursive: true })
  const wc = win.webContents
  const report = { errors: [], loadFailures: [] }
  const expectVideo = pendingPaths.length > 0
  wc.on('console-message', (e) => {
    const level = e.level ?? e.params?.level
    if (level === 'error' || level === 3) report.errors.push(e.message ?? e.params?.message)
  })
  wc.on('did-fail-load', (_e, code, desc, url) => report.loadFailures.push({ code, desc, url }))
  wc.on('render-process-gone', (_e, d) => report.loadFailures.push({ rendererGone: d.reason }))

  let finished = false
  const finish = async (status) => {
    if (finished) return
    finished = true
    report.status = status
    const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))
    try {
      report.page = await Promise.race([
        wc.executeJavaScript(`({
          url: location.href,
          title: document.title,
          hasMedia: document.body.classList.contains('has-media'),
          playable: (document.querySelector('.player video')?.readyState ?? 0) >= 2,
          badge: document.querySelector('.brand .badge')?.textContent ?? null,
          thumbnails: !!document.querySelector('.timeline canvas'),
          loading: document.querySelector('.loading.show')?.innerText ?? null,
          toasts: [...document.querySelectorAll('.toast')].map((t) => t.innerText),
          desktop: typeof window.desktop,
          savePicker: typeof window.showSaveFilePicker,
          directoryPicker: typeof window.showDirectoryPicker,
          titleBar: document.documentElement.classList.contains('own-bar'),
          serviceWorker: !!navigator.serviceWorker?.controller,
        })`),
        timeout(10000),
      ])
    } catch (err) {
      report.pageError = String(err)
    }
    try {
      const img = await Promise.race([wc.capturePage(), timeout(10000)])
      fs.writeFileSync(path.join(out, 'smoke.png'), img.toPNG())
    } catch (err) {
      report.screenshotError = String(err)
    }
    fs.writeFileSync(path.join(out, 'smoke.json'), JSON.stringify(report, null, 2))
    const ok = report.page && (!expectVideo || (report.page.hasMedia && report.page.playable)) && !report.errors.length
    app.exit(ok ? 0 : 1)
  }

  win.setSize(1200, 800)
  win.showInactive()
  setTimeout(() => finish('timeout'), 120000)
  wc.once('did-finish-load', () => {
    const started = Date.now()
    let busy = false
    const poll = setInterval(async () => {
      if (busy || finished) return
      busy = true
      try {
        const done = await wc.executeJavaScript(
          `document.body.classList.contains('has-media') && !document.querySelector('.loading.show') && (document.querySelector('.player video')?.readyState ?? 0) >= 2`,
        )
        if (done || (!expectVideo && Date.now() - started > 2000)) {
          clearInterval(poll)
          setTimeout(() => finish(done ? 'loaded' : 'home'), 1500) // let a few frames render
        }
      } catch {}
      busy = false
    }, 250)
  })
}

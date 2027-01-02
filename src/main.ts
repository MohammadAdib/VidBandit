import { registerSW } from 'virtual:pwa-register'
import { ClipExport, ConversionCanceledError, Media, Thumbnails, VIDEO_QUALITIES, estimateBytes, planVideo } from './media'
import type { ClipTarget, VideoPlan, VideoQuality } from './media'
import { GIF_COLORS, GIF_SIZES, GifExport, gifFrames, gifRates, gifSize } from './gif'
import type { GifOptions } from './gif'
import { Player } from './player'
import { Timeline } from './timeline'
import type { Clip, ContextInfo, Handle, Range } from './timeline'
import { DEFAULTS, deleteImage, loadFileState, loadFolder, loadImage, loadSettings, saveFileState, saveFolder, saveImage, saveSettings } from './store'
import type { Settings } from './store'
import { clock, fmtBytes, formatFrame, formatLength, stamp, timecode } from './time'
import { FxFrames, activeAt, renderStill, touching } from './effects'
import type { Effect, Images } from './effects'
import { FxLayer } from './fxlayer'

/** A video the desktop app opened from the OS, streamed from disk through `url` (electron/main.cjs). */
interface DesktopVideo {
  name: string
  size: number
  lastModified: number
  url: string
}
/** Present when running inside the desktop app (electron/preload.cjs). */
interface Desktop {
  platform: string
  onOpen(cb: (video: DesktopVideo | null, error?: string) => void): void
  onUpdate(cb: (u: { state: 'ready' | 'available'; version: string; url?: string }) => void): void
  ready(): void
  restartToUpdate(): void
}
const desktop = (window as { desktop?: Desktop }).desktop

// The web app reloads into an update at once if nothing is open (no different from opening it again); otherwise, and
// always in the desktop app, where updating closes and reopens the window, the user picks when. One that's put off
// still lands: the web app picks it up next time it opens, the desktop app installs it on quit.
let updateOffered = false
function offerUpdate(text: string, label: string, apply: () => void, { applyIfIdle = false, later = '' } = {}) {
  if (applyIfIdle && !file && !loading.classList.contains('show')) return apply()
  if (updateOffered) return
  updateOffered = true
  const note = h(
    'div',
    { class: 'toast glass update', role: 'alert' },
    h('span', {}, text),
    h('button', { class: 'btn primary', onclick: () => (note.remove(), apply()) }, label),
    h('button', {
      class: 'btn ghost',
      onclick: () => {
        note.remove()
        updateOffered = false
        if (later) toast(later, 'ok', 5000)
      },
    }, 'Later'),
  )
  toasts.append(note)
}

/**
 * Browsers only look for a new version when the page loads, so an app left open would never hear of a deploy. This
 * looks every half hour, and whenever the app comes back into view or back online.
 */
function watchForUpdates(url: string, reg: ServiceWorkerRegistration) {
  let last = Date.now()
  const check = async () => {
    if (reg.installing || !navigator.onLine) return
    last = Date.now()
    // A plain fetch first: offline or a server hiccup then just skips this round instead of throwing.
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null)
    if (res?.ok) await reg.update().catch(() => {})
  }
  setInterval(() => void check(), 30 * 60_000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - last > 60_000) void check()
  })
  window.addEventListener('online', () => void check())
}

// The desktop app serves its own copy of the site and updates through GitHub Releases instead.
const updateSW = desktop
  ? null
  : registerSW({
      immediate: true,
      onNeedRefresh: () => offerUpdate('A new version is ready.', 'Reload', () => void updateSW?.(true), { applyIfIdle: true }),
      onRegisteredSW: (url, reg) => reg && watchForUpdates(url, reg),
    })

// ------------------------------------------------------------------- helpers
type Attrs = Record<string, any>
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | false)[]) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) {
        if (p.startsWith('--')) el.style.setProperty(p, String(val))
        else (el.style as unknown as Record<string, string>)[p] = String(val)
      }
    }
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids) if (c != null && c !== false) el.append(c)
  return el
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T

const ICON: Record<string, string> = {
  open: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  export: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M4 20h16"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  install: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z"/>',
  pause: '<path d="M6.5 4h4v16h-4zM13.5 4h4v16h-4z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="M18 6v12l-8.5-6zM6 6v12"/>',
  fwd: '<path d="M6 6v12l8.5-6zM18 6v12"/>',
  vol: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5m0-5-5 5"/>',
  keep: '<path d="M7 4h10v16l-5-3.5L7 20z"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  fitW: '<path d="M3 5v14M21 5v14M7 12h10M7 12l3-3M7 12l3 3M17 12l-3-3M17 12l-3 3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  playRange: '<path d="M4 5v14M20 5v14M8.5 8v8l7-4z"/>',
  blur: '<path d="M12 3.5c3.2 4 6 7.2 6 10.5a6 6 0 0 1-12 0c0-3.3 2.8-6.5 6-10.5z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
  pixel: '<path d="M4 4h5v5H4zM9 9h6v6H9zM15 4h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m20.5 16-5-5-8 8"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
}
const icon = (n: string) => `<svg viewBox="0 0 24 24">${ICON[n]}</svg>`
const LOGO = $('.hero-logo')!.innerHTML
const CLIP_COLORS = ['#5ee7ff', '#8b5cf6', '#ec4899', '#ffd166', '#6ee7a0', '#ff7a87', '#38bdf8', '#f472b6']
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8]
const THUMB_H = 54
/** ms a held arrow waits before it starts scrubbing */
const HOLD_DELAY = 250
/** Seconds for Shift + ←/→ and Ctrl/⌘ + ←/→ */
const JUMP = 1
const BIG_JUMP = 10
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|3gp|avi|ts|mts|m2ts)$/i
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const uid = () => crypto.randomUUID()

// ------------------------------------------------------------------- state
const s: Settings = loadSettings()
/** The open video: a picked or dropped File, or one the desktop app streams from disk. */
let file: Pick<File, 'name' | 'size' | 'lastModified'> | null = null
let media: Media | null = null
let thumbs: Thumbnails | null = null
let objectUrl = ''
/** Trim fences; null means the video's own start or end. */
let inPt: number | null = null
let outPt: number | null = null
/** The clip whose edges the fences are editing, if one was picked. */
let linked: string | null = null
let clips: Clip[] = []
let effects: Effect[] = []
const images: Images = new Map()
let outDir: FileSystemDirectoryHandle | null = null

const trim = (): Range => {
  const last = player.lastFrame
  const a = clamp(inPt ?? 0, 0, last)
  const b = clamp(outPt ?? last, 0, last)
  return { first: Math.min(a, b), last: Math.max(a, b) }
}
const isTrimmed = () => {
  const t = trim()
  return t.first > 0 || t.last < player.lastFrame
}
const linkedClip = () => (linked ? (clips.find((c) => c.id === linked) ?? null) : null)

const syncers: (() => void)[] = []
const sync = () => syncers.forEach((f) => f())
function set(patch: Partial<Settings>) {
  Object.assign(s, patch)
  apply(patch)
  saveSettings(s)
  sync()
}

// ------------------------------------------------------------------- controls (same builders as 3D Viewer)
function slider(label: string, key: keyof Settings, min: number, max: number, step: number, fmt: (v: number) => string = (v) => String(+v.toFixed(2))) {
  const val = h('span', { class: 'val' })
  const input = h('input', { type: 'range', min, max, step }) as HTMLInputElement
  const paint = () => input.style.setProperty('--p', `${((+input.value - min) / (max - min)) * 100}%`)
  input.addEventListener('input', () => {
    paint()
    val.textContent = fmt(+input.value)
    set({ [key]: +input.value } as Partial<Settings>)
  })
  input.addEventListener('dblclick', () => set({ [key]: DEFAULTS[key] } as Partial<Settings>))
  syncers.push(() => {
    input.value = String(s[key])
    val.textContent = fmt(+input.value)
    paint()
  })
  return h('div', { class: 'ctl col', title: 'Double-click to reset' }, h('div', { class: 'head' }, h('label', {}, label), val), input)
}

function toggle(label: string, key: keyof Settings) {
  const input = h('input', { type: 'checkbox' }) as HTMLInputElement
  input.addEventListener('change', () => set({ [key]: input.checked } as Partial<Settings>))
  syncers.push(() => (input.checked = !!s[key]))
  return h('label', { class: 'ctl' }, h('label', {}, label), h('span', { class: 'switch' }, input, h('i')))
}

function seg<K extends keyof Settings>(label: string | null, key: K, opts: [Settings[K], string][], col = false) {
  const wrap = h('div', { class: 'seg' })
  const btns = opts.map(([v, text]) => {
    const b = h('button', { onclick: () => set({ [key]: v } as Partial<Settings>) }, text)
    wrap.append(b)
    return [v, b] as const
  })
  syncers.push(() => btns.forEach(([v, b]) => b.classList.toggle('active', s[key] === v)))
  if (!label) return wrap
  return h('div', { class: col ? 'ctl col' : 'ctl' }, col ? h('div', { class: 'head' }, h('label', {}, label)) : h('label', {}, label), wrap)
}

const group = (title: string | Node | null, ...kids: (Node | null | false)[]) =>
  h('div', { class: 'group' }, title == null ? null : typeof title === 'string' ? h('h5', {}, title) : title, ...kids)

const btn = (name: string, title: string, onclick: (e: MouseEvent) => void, cls = '') =>
  h('button', { class: `btn icon ${cls}`, title, 'aria-label': title, html: icon(name), onclick })

// ------------------------------------------------------------------- player
const video = h('video', { playsinline: true, preload: 'auto', disablepictureinpicture: true }) as HTMLVideoElement
const osd = h('div', { class: 'osd glass' })
const flashEl = h('div', { class: 'frame-flash' })
const playerEl = h('div', { class: 'player needs-media' }, video, flashEl, osd)
const player = new Player(video)
const fx = new FxLayer(playerEl, video, () => ({ list: effects, frame: player.frame, images }))

video.addEventListener('click', () => {
  // With an effect picked, a click on the picture just lets go of it.
  if (fx.selected) return fx.select(null)
  player.toggle()
})
video.addEventListener('dblclick', () => toggleFullscreen())
video.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  if (!file || !video.videoWidth) return
  const r = video.getBoundingClientRect()
  const sc = Math.min(r.width / video.videoWidth, r.height / video.videoHeight)
  const ox = r.left + (r.width - video.videoWidth * sc) / 2
  const oy = r.top + (r.height - video.videoHeight * sc) / 2
  const at = { x: clamp((e.clientX - ox) / (video.videoWidth * sc), 0, 1), y: clamp((e.clientY - oy) / (video.videoHeight * sc), 0, 1) }
  showMenu(e.clientX, e.clientY, [
    { label: 'Blur here', icon: 'blur', hint: 'B', run: () => addBlur(at) },
    { label: 'Add an image or logo…', icon: 'image', run: () => imageInput.click() },
    '-',
    { label: 'Save frame', icon: 'camera', hint: 'S', run: () => saveStill() },
    { label: 'Copy frame', icon: 'copy', hint: 'Shift+S', run: () => saveStill(true) },
  ])
})

let osdTimer = 0
function flashOsd(text: string, ic?: string) {
  osd.innerHTML = (ic ? icon(ic) : '') + `<span></span>`
  osd.querySelector('span')!.textContent = text
  osd.classList.add('show')
  clearTimeout(osdTimer)
  osdTimer = window.setTimeout(() => osd.classList.remove('show'), 900)
}

// ------------------------------------------------------------------- timeline
const longVideo = () => player.duration - player.start >= 3600
const fmtF = (f: number) => formatFrame(f, player.fps, s.timeFormat, longVideo())
const tl = new Timeline(
  {
    get fps() {
      return player.fps
    },
    get frames() {
      return file ? player.frames : 0
    },
    get frame() {
      return player.frame
    },
    get trim() {
      return trim()
    },
    get clips() {
      return clips
    },
    get thumbs() {
      return thumbs
    },
    get keyInterval() {
      return media?.info.keyInterval ?? null
    },
    label(f, fine) {
      if (s.timeFormat === 'frames') return String(f)
      if (s.timeFormat === 'clock') return clock(f / player.fps, longVideo(), fine ? 3 : 0)
      return fine ? timecode(f, player.fps, longVideo()) : timecode(f, player.fps, longVideo()).replace(/:\d+$/, '')
    },
  },
  {
    seek: (f) => player.seek(f),
    trim: (r, preview, done) => {
      // Dragging a fence (or a picked clip's edge) edits that clip too; drawing a new range starts fresh.
      setTrim(r.first, r.last, { keepLink: !!tl.activeHandle, done })
      if (preview != null) player.seek(preview)
    },
    handle: () => syncTrim(),
    clip: (c, open) => {
      selectClip(c)
      if (open) player.playRangeFrames(c.first, c.last, true)
    },
    context: (info) => timelineMenu(info),
  },
)
tl.onView = () => syncZoom()
if (import.meta.env.DEV) Object.assign(window, { __tl: tl, __player: player, __fx: fx })

// ------------------------------------------------------------------- topbar
const fileInput = h('input', { type: 'file', accept: 'video/*,.mkv,.mov,.m4v', hidden: true }) as HTMLInputElement
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) openFile(fileInput.files[0])
  fileInput.value = ''
})
const imageInput = h('input', { type: 'file', accept: 'image/*', hidden: true }) as HTMLInputElement
imageInput.addEventListener('change', () => {
  if (imageInput.files?.[0]) void addImage(imageInput.files[0])
  imageInput.value = ''
})

const titleEl = h('span', { class: 'title' }, 'VidBandit')
const badgeEl = h('button', { class: 'badge', title: 'Video info (D)', onclick: () => toggleStats() })

const installBtn = btn('install', 'Install app', () => installPrompt?.prompt(), 'hide-sm')
installBtn.hidden = true
const clipsBtn = btn('film', 'Clips & effects (H)', () => togglePanel(), 'needs-media')
const settingsBtn = btn('gear', 'Settings', (e) => {
  e.stopPropagation()
  toggleSettings()
})
const exportBtn = h('button', { class: 'btn primary needs-media', html: icon('export') + '<span class="hide-sm">Export</span>', onclick: () => exportTrim() })

const topbar = h(
  'header',
  { class: 'topbar' },
  h('div', { class: 'brand glass' }, h('span', { class: 'logo', html: LOGO }), titleEl, badgeEl),
  h('div', { class: 'spacer' }),
  h(
    'div',
    { class: 'toolbar glass' },
    btn('open', 'Open video (Ctrl+O)', () => fileInput.click()),
    installBtn,
    h('span', { class: 'sep needs-media' }),
    h('button', { class: 'btn tool needs-media', title: 'Blur or pixelate part of the picture (B)', html: icon('blur') + '<span class="hide-md">Blur</span>', onclick: () => addBlur() }),
    h('button', { class: 'btn tool needs-media', title: 'Put an image or logo on the video', html: icon('image') + '<span class="hide-md">Image</span>', onclick: () => imageInput.click() }),
    clipsBtn,
    h('span', { class: 'sep' }),
    btn('help', 'Shortcuts (?)', () => help.classList.add('show'), 'hide-sm'),
    btn('full', 'Fullscreen (F)', () => toggleFullscreen(), 'hide-sm'),
    settingsBtn,
    h('span', { class: 'sep needs-media' }),
    exportBtn,
  ),
)
syncers.push(() => {
  const t = trim()
  exportBtn.title = `${isTrimmed() ? `Export the trimmed part (${formatLength(t.last - t.first + 1, player.fps)})` : 'Export the whole video'} · E`
})

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void document.documentElement.requestFullscreen()
}

// ------------------------------------------------------------------- settings window
const folderRow = h('div', { class: 'folder' })
syncers.push(() => {
  const useFolder = s.saveTo === 'folder' && outDir
  folderRow.replaceChildren(
    h('span', { class: 'ic', html: icon(useFolder ? 'open' : 'install') }),
    h('span', { class: 'name' }, useFolder ? outDir!.name : 'Browser downloads'),
    h('button', { class: 'btn', onclick: () => pickFolder() }, useFolder ? 'Change' : 'Pick folder'),
    useFolder ? h('button', { class: 'btn', title: 'Back to downloads', onclick: () => set({ saveTo: 'downloads' }) }, 'Reset') : '',
  )
})
const canPickFolder = 'showDirectoryPicker' in window
const settingsPop = h(
  'div',
  { class: 'pop glass', onclick: (e: MouseEvent) => e.stopPropagation() },
  h('div', { class: 'pop-head' }, h('h3', {}, 'Settings'), btn('close', 'Close', () => toggleSettings(false))),
  h(
    'div',
    { class: 'pop-body' },
    group(
      'Save frames to',
      folderRow,
      h(
        'p',
        { class: 'note' },
        canPickFolder
          ? 'Frames land here instantly, with no prompts. Exports ask where to save each time, starting here.'
          : 'This browser saves to Downloads. Chrome and Edge can also write straight into a folder.',
      ),
    ),
    group(
      'Playback',
      slider('Hold ← → to scrub at', 'scrubFps', 1, 60, 1, (v) => `${v} fps`),
      slider('Volume', 'volume', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
      seg('Time display', 'timeFormat', [['timecode', 'Timecode'], ['clock', 'Seconds'], ['frames', 'Frames']], true),
      toggle('Filmstrip thumbnails', 'thumbnails'),
    ),
    group(
      'Quality',
      h(
        'p',
        { class: 'note' },
        'Export lets you pick the quality each time and remembers your pick. Original, the default, copies plain cuts untouched, in a blink; clips with blur or images are re-encoded at full resolution above the original bitrate. High, Medium, Small and GIF trade quality for size. Frames save as lossless PNG.',
      ),
    ),
  ),
)
function toggleSettings(force?: boolean) {
  const open = force ?? !settingsPop.classList.contains('open')
  settingsPop.classList.toggle('open', open)
  settingsBtn.classList.toggle('on', open)
}

// ------------------------------------------------------------------- info card
const stats = h('aside', { class: 'stats glass needs-media' })
function renderStats() {
  if (!file) return
  const row = (a: string, b: string) => h('div', { class: 'row' }, h('span', {}, a), h('span', { title: b }, b))
  const i = media?.info
  const fps = player.fps
  const dur = player.duration - player.start
  stats.replaceChildren(
    row('File', file.name),
    row('Size', fmtBytes(file.size)),
    i ? row('Container', i.container) : '',
    i ? row('Video', i.codecString ? `${i.videoCodec} · ${i.codecString}` : i.videoCodec) : '',
    row('Resolution', `${video.videoWidth} × ${video.videoHeight}`),
    row('Frame rate', `${+fps.toFixed(3)} fps${i ? '' : ' (assumed)'}`),
    row('Duration', clock(dur, dur >= 3600)),
    row('Frames', player.frames.toLocaleString()),
    i?.keyInterval ? row('Key frames', `every ${i.keyInterval.toFixed(2)} s`) : '',
    i?.bitrate ? row('Video bitrate', `${(i.bitrate / 1e6).toFixed(2)} Mb/s`) : '',
    row('Audio', i ? (i.audio ? `${i.audio.codec} · ${i.audio.channels} ch · ${(i.audio.sampleRate / 1000).toFixed(1)} kHz` : 'None') : '—'),
    !media ? h('p', { class: 'note' }, 'This container can only be played, not cut: clip export and thumbnails are off.') : '',
  )
}
let statsOpen = false
function toggleStats(force?: boolean) {
  statsOpen = force ?? !statsOpen
  stats.classList.toggle('hidden', !statsOpen)
  stats.classList.toggle('mobile-show', statsOpen)
  badgeEl.classList.toggle('on', statsOpen)
}

// ------------------------------------------------------------------- transport
const playBtn = h('button', { class: 'btn icon play', title: 'Play / pause (Space)', onclick: () => player.toggle() })
const tcCur = h('span', { class: 'cur' })
const tcDur = h('span', { class: 'dur w2' })
const tcFno = h('span', { class: 'fno w1' })

// The trim, and the ways to adjust it. A hint stands in while the whole video is in.
const trimIn = h('button', { class: 'sel-t', title: 'Pick the start, then ← → move it a frame at a time ([)', onclick: () => pickHandle('in') })
const trimOut = h('button', { class: 'sel-t', title: 'Pick the end, then ← → move it a frame at a time (])', onclick: () => pickHandle('out') })
const trimLen = h('span', { class: 'sel-len' })
const trimName = h('span', { class: 'sel-name' })
const keepBtn = btn('keep', 'Keep as a clip (C)', () => keepClip())
const trimChip = h(
  'div',
  { class: 'sel' },
  btn('playRange', 'Play the trimmed part on a loop (P)', () => playTrim()),
  trimName,
  h('span', { class: 'sel-times' }, trimIn, h('span', { class: 'arrow' }, '→'), trimOut),
  trimLen,
  keepBtn,
  btn('close', 'Reset to the whole video (Esc)', () => resetTrim(), 'sel-x'),
)
const hint = h('div', { class: 'hint' }, h('b', {}, 'Drag the handles'), ' at the ends of the timeline to trim', h('span', { class: 'w1' }, ' · ', h('b', {}, 'I'), ' / ', h('b', {}, 'O'), ' at the playhead'))

const frameBtn = h('button', { class: 'btn', title: 'Save this frame as PNG (S) · Shift+S copies it', html: icon('camera') + '<span class="w2">Frame</span>', onclick: () => saveStill() })
const muteBtn = h('button', { class: 'btn mute', onclick: () => toggleMute() })
const speedBtn = h('button', { class: 'btn txt', title: 'Playback speed (< >)' })
const speedMenu = h(
  'div',
  { class: 'menu glass up narrow' },
  h('h6', {}, 'Speed'),
  ...SPEEDS.map((v) => h('button', { 'data-v': v, onclick: () => set({ rate: v }) }, h('b', {}, `${v}×`))),
)
speedBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  speedMenu.classList.toggle('open')
})
const fitBtn = h('button', { class: 'btn fit', title: 'Show the whole video (\\)', onclick: () => tl.fit(true) })

const transport = h(
  'div',
  { class: 'transport' },
  playBtn,
  btn('back', 'Previous frame (←, hold to scrub)', () => player.step(-1), 'step'),
  btn('fwd', 'Next frame (→, hold to scrub)', () => player.step(1), 'step'),
  h('div', { class: 'tc' }, tcCur, tcDur, tcFno),
  h('div', { class: 'mid' }, trimChip, hint),
  frameBtn,
  h('span', { class: 'sep' }),
  muteBtn,
  h('div', { class: 'menu-wrap' }, speedBtn, speedMenu),
  fitBtn,
)
const timeline = h('section', { class: 'timeline glass needs-media' }, transport, h('div', { class: 'tl-wrap' }, tl.canvas))
new ResizeObserver(() => app.style.setProperty('--tl-h', `${timeline.offsetHeight}px`)).observe(timeline)

function syncTime() {
  if (!file) return
  tcCur.textContent = fmtF(player.frame)
  tcDur.textContent = `/ ${fmtF(player.frames)}`
  tcFno.textContent = s.timeFormat === 'frames' ? '' : `#${player.frame}`
  tcFno.hidden = s.timeFormat === 'frames'
}
function syncPlay() {
  playBtn.innerHTML = icon(player.playing && !player.holding ? 'pause' : 'play')
}
function syncTrim() {
  const t = trim()
  const on = isTrimmed()
  trimChip.hidden = !on
  hint.hidden = on
  if (on) {
    trimIn.textContent = fmtF(t.first)
    trimOut.textContent = fmtF(t.last)
    trimLen.textContent = formatLength(t.last - t.first + 1, player.fps)
    const c = linkedClip()
    trimName.textContent = c?.name ?? ''
    trimName.hidden = !c
    trimName.style.setProperty('--c', c?.color ?? '')
    keepBtn.hidden = !!c
  }
  trimIn.classList.toggle('on', tl.activeHandle === 'in')
  trimOut.classList.toggle('on', tl.activeHandle === 'out')
  tl.invalidate()
  renderClipActive()
  sync()
}
function syncZoom() {
  const text = tl.isFitted ? '' : formatLength(Math.round(tl.visibleFrames), player.fps).replace(' s', 's')
  if (fitBtn.dataset.text === text && fitBtn.innerHTML) return
  fitBtn.dataset.text = text
  fitBtn.innerHTML = icon('fitW') + (text ? `<span>${text}</span>` : '')
  fitBtn.toggleAttribute('disabled', tl.isFitted)
}
syncers.push(() => {
  muteBtn.innerHTML = icon(s.muted ? 'mute' : 'vol') + `<span class="hide-sm">${s.muted ? 'Muted' : 'Sound'}</span>`
  muteBtn.classList.toggle('muted', s.muted)
  muteBtn.title = s.muted ? 'Unmute (M)' : 'Mute (M): exports leave the sound out too'
  speedBtn.textContent = `${s.rate}×`
  speedMenu.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('active', +b.dataset.v! === s.rate))
  syncTime()
})

player.onFrame = () => {
  syncTime()
  tl.follow(player.frame, player.playing)
  tl.invalidate()
  fx.render()
  persist()
}
player.onPlayState = () => syncPlay()

// ------------------------------------------------------------------- effect inspector (floats over the video)
const fxStyle = h('div', { class: 'seg' })
const fxShape = h('div', { class: 'seg' })
const fxScope = h('div', { class: 'seg' })
const fxRange = h('span', { class: 'fx-range' })
const fxAmount = h('input', { type: 'range', min: 0, max: 1, step: 0.01 }) as HTMLInputElement
const fxAmountLabel = h('label', {})
const fxBar = h(
  'div',
  { class: 'fx-bar glass', onclick: (e: MouseEvent) => e.stopPropagation() },
  fxStyle,
  fxShape,
  h('div', { class: 'fx-amount' }, fxAmountLabel, fxAmount),
  h('span', { class: 'sep' }),
  fxScope,
  fxRange,
  h('span', { class: 'sep' }),
  btn('trash', 'Delete (Del)', () => {
    const e = selectedEffect()
    if (e) deleteEffect(e)
  }),
  btn('check', 'Done (Esc)', () => fx.select(null)),
)
playerEl.append(fxBar)
const selectedEffect = () => (fx.selected ? (effects.find((e) => e.id === fx.selected) ?? null) : null)
const segBtns = (wrap: HTMLElement, items: [string, string, string, boolean, () => void][]) =>
  wrap.replaceChildren(...items.map(([ic, text, title, active, run]) => h('button', { class: active ? 'active' : '', title, html: (ic ? icon(ic) : '') + text, onclick: run })))
function syncFxBar() {
  const e = selectedEffect()
  fxBar.classList.toggle('show', !!e)
  renderEffects()
  if (!e) return
  const blur = e.kind === 'blur'
  fxStyle.hidden = fxShape.hidden = !blur
  if (blur) {
    segBtns(fxStyle, [
      ['blur', 'Blur', 'Soft blur', e.style === 'blur', () => editEffect(e, { style: 'blur' })],
      ['pixel', 'Pixelate', 'Big pixel blocks', e.style === 'pixelate', () => editEffect(e, { style: 'pixelate' })],
    ])
    segBtns(fxShape, [
      ['rect', '', 'Box', e.shape === 'rect', () => editEffect(e, { shape: 'rect' })],
      ['ellipse', '', 'Oval', e.shape === 'ellipse', () => editEffect(e, { shape: 'ellipse' })],
    ])
  }
  fxAmountLabel.textContent = blur ? 'Strength' : 'Opacity'
  fxAmount.value = String(blur ? e.strength : e.opacity)
  fxAmount.style.setProperty('--p', `${+fxAmount.value * 100}%`)
  segBtns(fxScope, [
    ['', 'Whole video', 'Show it for the whole video', !e.range, () => editEffect(e, { range: null })],
    ['', 'Trimmed part', 'Only between the trim handles', !!e.range, () => scopeToTrim(e)],
  ])
  fxRange.textContent = e.range ? `${fmtF(e.range.first)} → ${fmtF(e.range.last)}` : ''
}
fxAmount.addEventListener('input', () => {
  const e = selectedEffect()
  if (!e) return
  fxAmount.style.setProperty('--p', `${+fxAmount.value * 100}%`)
  editEffect(e, e.kind === 'blur' ? { strength: +fxAmount.value } : { opacity: +fxAmount.value }, false)
})
fxAmount.addEventListener('change', () => persist())
fx.onSelect = () => syncFxBar()
fx.onChange = (_e, done) => {
  if (done) persist()
}
fx.onContext = (e, x, y) =>
  showMenu(x, y, [
    e.kind === 'blur'
      ? { label: e.style === 'blur' ? 'Pixelate instead' : 'Blur instead', icon: e.style === 'blur' ? 'pixel' : 'blur', run: () => editEffect(e, { style: e.style === 'blur' ? 'pixelate' : 'blur' }) }
      : null,
    { label: e.range ? 'Show for the whole video' : 'Only the trimmed part', icon: 'fitW', run: () => (e.range ? editEffect(e, { range: null }) : scopeToTrim(e)) },
    '-',
    { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, run: () => deleteEffect(e) },
  ])

// ------------------------------------------------------------------- side panel: clips & effects
const clipsList = h('div', { class: 'clips' })
const clipsPage = h(
  'div',
  { class: 'tab-page' },
  group(
    null,
    clipsList,
    h('p', { class: 'note' }, 'Click a clip to zoom to it. Click its start or end time, then use ← → to move that edge a frame at a time. Right-click for more.'),
  ),
)
const thumbUrls = new Map<number, string>()
function clipThumb(img: HTMLImageElement, frame: number) {
  const url = thumbUrls.get(frame)
  if (url) return void (img.src = url)
  void thumbs?.still(frame).then((c) => {
    if (!c) return
    const u = (c as HTMLCanvasElement).toDataURL('image/jpeg', 0.85)
    thumbUrls.set(frame, u)
    img.src = u
  })
}

function renderClips() {
  if (!clips.length) {
    clipsList.replaceChildren(
      h('div', { class: 'empty' }, 'No clips yet.', h('br'), 'Trim the video, then press ', h('kbd', {}, 'C'), ' or the bookmark to keep it here.'),
    )
    return
  }
  clipsList.replaceChildren(
    ...clips.map((c) => {
      const name = h('input', { class: 'name', value: c.name, spellcheck: 'false', readonly: true }) as HTMLInputElement
      const rename = () => {
        name.readOnly = false
        name.focus()
        name.select()
      }
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        rename()
      })
      const commit = () => {
        name.readOnly = true
        const v = name.value.trim()
        if (v && v !== c.name) {
          c.name = v
          persist()
          tl.invalidate()
          syncTrim()
        } else name.value = c.name
      }
      name.addEventListener('blur', commit)
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          if (e.key === 'Escape') name.value = c.name
          name.blur()
        }
        e.stopPropagation()
      })
      const edge = (which: Handle, f: number) =>
        h(
          'button',
          {
            class: 'edge',
            'data-h': which,
            title: `Pick the ${which === 'in' ? 'start' : 'end'}, then ← → move it a frame at a time`,
            onclick: (e: MouseEvent) => {
              e.stopPropagation()
              selectClip(c, true)
              pickHandle(which)
            },
          },
          fmtF(f),
        )
      const img = h('img', { class: 'thumb', alt: '' }) as HTMLImageElement
      clipThumb(img, c.first)
      const n = c.last - c.first + 1
      const row = h(
        'div',
        {
          class: 'clip',
          'data-id': c.id,
          onclick: () => selectClip(c, true),
          ondblclick: () => player.playRangeFrames(c.first, c.last, true),
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault()
            clipMenu(c, e.clientX, e.clientY, rename)
          },
        },
        h('div', { class: 'thumb-wrap', style: { '--c': c.color } }, img, h('span', { class: 'len' }, formatLength(n, player.fps))),
        h('div', { class: 'meta' }, name, h('div', { class: 'range' }, edge('in', c.first), h('span', {}, '→'), edge('out', c.last))),
        h(
          'div',
          { class: 'acts' },
          btn('export', 'Export clip', (e) => {
            e.stopPropagation()
            exportClip(c)
          }),
          btn('trash', 'Delete clip', (e) => {
            e.stopPropagation()
            removeClip(c)
          }),
        ),
      )
      row.title = 'Click to zoom to it · double-click to play · right-click for more'
      return row
    }),
  )
  renderClipActive()
}
function renderClipActive() {
  clipsList.querySelectorAll<HTMLElement>('.clip').forEach((el) => {
    const on = el.dataset.id === linked
    el.classList.toggle('active', on)
    el.querySelectorAll<HTMLElement>('.edge').forEach((b) => b.classList.toggle('on', on && tl.activeHandle === b.dataset.h))
  })
}

const effectsList = h('div', { class: 'clips fx-list' })
const effectsPage = h(
  'div',
  { class: 'tab-page' },
  group(
    null,
    h(
      'div',
      { class: 'row-btns' },
      h('button', { class: 'btn', html: icon('blur') + 'Blur', onclick: () => addBlur() }),
      h('button', { class: 'btn', html: icon('image') + 'Image', onclick: () => imageInput.click() }),
    ),
    effectsList,
    h('p', { class: 'note' }, 'Drag a box on the video to move it, or its corners to resize. Effects are burned into exports and saved frames at full resolution.'),
  ),
)
function renderEffects() {
  if (!effects.length) {
    effectsList.replaceChildren(h('div', { class: 'empty' }, 'No effects yet.', h('br'), 'Blur faces, plates or screens, or drop a logo onto the video.'))
    return
  }
  effectsList.replaceChildren(
    ...effects.map((e) => {
      const img = e.kind === 'image' && e.image ? images.get(e.image) : null
      const ic = h('span', { class: 'fx-ic', html: img ? '' : icon(e.style === 'pixelate' ? 'pixel' : 'blur') })
      if (img) {
        const c = h('canvas', { width: 80, height: 80 }) as HTMLCanvasElement
        const k = Math.min(80 / img.width, 80 / img.height)
        c.getContext('2d')!.drawImage(img, (80 - img.width * k) / 2, (80 - img.height * k) / 2, img.width * k, img.height * k)
        ic.append(c)
      }
      return h(
        'div',
        {
          class: `clip fx-row${e.id === fx.selected ? ' active' : ''}`,
          onclick: () => focusEffect(e),
          oncontextmenu: (ev: MouseEvent) => {
            ev.preventDefault()
            focusEffect(e)
            fx.onContext(e, ev.clientX, ev.clientY)
          },
        },
        ic,
        h('div', { class: 'meta' }, h('div', { class: 'name' }, e.name), h('div', { class: 'range' }, e.range ? `${fmtF(e.range.first)} → ${fmtF(e.range.last)}` : 'Whole video')),
        h(
          'div',
          { class: 'acts' },
          btn('trash', 'Delete', (ev) => {
            ev.stopPropagation()
            deleteEffect(e)
          }),
        ),
      )
    }),
  )
}

const tabs: [string, string, HTMLElement][] = [
  ['Clips', 'film', clipsPage],
  ['Effects', 'blur', effectsPage],
]
const tabBtns = tabs.map(([name, ic, page], i) => {
  const b = h('button', { html: icon(ic) + name, onclick: () => selectTab(i) })
  return [b, page] as const
})
function selectTab(i: number) {
  tabBtns.forEach(([b, p], j) => {
    b.classList.toggle('active', i === j)
    p.classList.toggle('active', i === j)
  })
  try {
    localStorage.setItem('vidbandit.tab', String(i))
  } catch { /* ignore */ }
}
const panel = h('aside', { class: 'panel glass needs-media' }, h('div', { class: 'tabs' }, ...tabBtns.map(([b]) => b)), h('div', { class: 'panel-body' }, ...tabs.map((t) => t[2])))
let panelOpen = false
try {
  panelOpen = localStorage.getItem('vidbandit.panel') === '1' && matchMedia('(min-width: 761px)').matches
} catch { /* ignore */ }
function togglePanel(force?: boolean) {
  panelOpen = force ?? !panelOpen
  panel.classList.toggle('closed', !panelOpen)
  clipsBtn.classList.toggle('on', panelOpen)
  document.body.classList.toggle('panel-open', panelOpen)
  try {
    localStorage.setItem('vidbandit.panel', panelOpen ? '1' : '0')
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------- context menu
type MenuItem = { label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; run: () => void }
const ctxMenu = h('div', { class: 'menu glass ctx' })
function showMenu(x: number, y: number, items: (MenuItem | '-' | null)[]) {
  ctxMenu.replaceChildren(
    ...items
      .filter((i): i is MenuItem | '-' => i != null)
      .map((i) =>
        i === '-'
          ? h('hr')
          : h(
              'button',
              {
                class: i.danger ? 'danger' : '',
                disabled: i.disabled,
                onclick: () => {
                  hideMenu()
                  i.run()
                },
              },
              h('span', { class: 'ic', html: i.icon ? icon(i.icon) : '' }),
              h('b', {}, i.label),
              i.hint ? h('kbd', {}, i.hint) : '',
            ),
      ),
  )
  ctxMenu.classList.add('open')
  const r = ctxMenu.getBoundingClientRect()
  ctxMenu.style.left = `${clamp(x, 8, innerWidth - r.width - 8)}px`
  ctxMenu.style.top = `${y + r.height > innerHeight - 8 ? Math.max(8, y - r.height) : y}px`
}
const hideMenu = () => ctxMenu.classList.remove('open')

function timelineMenu(info: ContextInfo) {
  if (info.clip) return clipMenu(info.clip, info.clientX, info.clientY)
  const trimmed = isTrimmed()
  showMenu(info.clientX, info.clientY, [
    { label: 'Start here', icon: 'back', hint: 'I', run: () => setIn(info.frame) },
    { label: 'End here', icon: 'fwd', hint: 'O', run: () => setOut(info.frame) },
    { label: 'Reset to the whole video', icon: 'fitW', hint: 'Esc', disabled: !trimmed, run: () => resetTrim() },
    '-',
    { label: 'Keep as a clip', icon: 'keep', hint: 'C', disabled: !trimmed || !!linkedClip(), run: () => keepClip() },
    { label: trimmed ? 'Export the trimmed part' : 'Export the video', icon: 'export', hint: 'E', run: () => exportTrim() },
    '-',
    { label: 'Add a blur', icon: 'blur', hint: 'B', run: () => addBlur() },
    { label: 'Add an image or logo…', icon: 'image', run: () => imageInput.click() },
  ])
}
function clipMenu(c: Clip, x: number, y: number, rename?: () => void) {
  showMenu(x, y, [
    { label: 'Play', icon: 'play', run: () => player.playRangeFrames(c.first, c.last, true) },
    { label: 'Zoom to it', icon: 'fitW', run: () => selectClip(c, true) },
    rename ? { label: 'Rename', icon: 'pen', run: rename } : null,
    '-',
    { label: 'Export', icon: 'export', run: () => exportClip(c) },
    clips.length > 1 ? { label: `Export all ${clips.length} clips`, icon: 'export', hint: 'Shift+E', run: () => exportAll() } : null,
    '-',
    { label: 'Delete clip', icon: 'trash', hint: 'Del', danger: true, run: () => removeClip(c) },
  ])
}

// ------------------------------------------------------------------- overlays
const drop = h('div', { class: 'drop' }, h('div', {}, 'Drop a video to open it, or an image to put it on the video'))
const loadingMsg = h('div', { class: 'msg' })
const loadingFile = h('div', { class: 'file' })
const loading = h('div', { class: 'loading' }, h('div', { class: 'box glass' }, h('div', { class: 'spinner' }), loadingFile, loadingMsg))
const toasts = h('div', { class: 'toasts' })

const KEYS: [string, string][] = [
  ['Space / K', 'Play / pause'], ['← →', 'Step 1 frame (hold to scrub)'], ['Shift + ← →', 'Jump 1 s'], ['Ctrl + ← →', 'Jump 10 s'],
  ['J / L', 'Shuttle back / forward'], ['< >', 'Slower / faster'], ['Home / End', 'Start / end'], ['0–9', 'Jump to 0–90 %'],
  ['Drag the handles', 'Trim start / end'], ['[ / ]', 'Pick the start / end handle'], ['← → (handle picked)', 'Move it 1 frame'], ['I / O', 'Start / end at playhead'],
  ['Drag on the timeline', 'Scrub'], ['Esc', 'Let go / reset trim'], ['P', 'Play the trimmed part'], ['E', 'Export'],
  ['C', 'Keep as a clip'], ['Shift + E', 'Export all clips'], ['Del', 'Delete picked clip or effect'], ['Right-click', 'More options'],
  ['B', 'Add a blur'], ['S / Shift + S', 'Save / copy frame'], ['M', 'Mute (exports too)'], ['F', 'Fullscreen'],
  ['Scroll / pinch', 'Zoom at playhead'], ['Shift + scroll', 'Zoom at pointer'], ['Middle-drag', 'Pan the timeline'], ['Alt + scroll', 'Pan the timeline'],
  ['\\', 'Show whole video'], ['Z', 'Zoom to the trim'], ['H', 'Clips & effects'], ['D', 'Video info'],
]
const help = h(
  'div',
  { class: 'modal', onclick: (e: MouseEvent) => e.target === help && help.classList.remove('show') },
  h('div', { class: 'box glass', style: { width: 'min(680px, 100%)' } }, h('h3', {}, 'Keyboard & mouse'), h('div', { class: 'keys' }, ...KEYS.map(([k, d]) => h('div', {}, h('span', {}, d), h('kbd', {}, k))))),
)

const app = $('#app')
app.append(playerEl, topbar, settingsPop, stats, panel, timeline, drop, loading, toasts, help, ctxMenu, fileInput, imageInput)

function toast(msg: string, kind: 'ok' | 'err' | '' = '', ms = 3500) {
  const t = h('div', { class: `toast glass ${kind}` }, msg)
  toasts.append(t)
  setTimeout(() => t.remove(), ms)
}

document.addEventListener('click', (e) => {
  if (!speedMenu.contains(e.target as Node)) speedMenu.classList.remove('open')
  if (!ctxMenu.contains(e.target as Node)) hideMenu()
  if (!settingsPop.contains(e.target as Node)) toggleSettings(false)
})
document.addEventListener(
  'contextmenu',
  (e) => {
    if (!ctxMenu.contains(e.target as Node)) hideMenu()
  },
  true,
)
window.addEventListener('blur', hideMenu)
window.addEventListener('resize', hideMenu)

// ------------------------------------------------------------------- settings → app
function apply(patch: Partial<Settings>) {
  if ('muted' in patch || 'volume' in patch) {
    video.muted = s.muted
    video.volume = s.volume
  }
  if ('rate' in patch) player.setRate(s.rate)
  if ('thumbnails' in patch) {
    tl.showThumbs = s.thumbnails
    tl.relayout()
  }
  if ('timeFormat' in patch) {
    syncTrim()
    renderClips()
    renderEffects()
  }
  tl.invalidate()
}

function makeThumbs() {
  thumbs?.dispose()
  thumbs = null
  thumbUrls.clear()
  if (media?.info.canDecode) {
    thumbs = new Thumbnails(media, Math.round(THUMB_H * (window.devicePixelRatio || 1)))
    thumbs.onReady = () => tl.invalidate()
  }
  tl.reset()
}

// ------------------------------------------------------------------- open
function waitForMetadata(v: HTMLVideoElement) {
  return new Promise<void>((res, rej) => {
    const ok = () => {
      cleanup()
      res()
    }
    const bad = () => {
      cleanup()
      rej(v.error ?? new Error('unreadable'))
    }
    const cleanup = () => {
      v.removeEventListener('loadeddata', ok)
      v.removeEventListener('error', bad)
    }
    v.addEventListener('loadeddata', ok)
    v.addEventListener('error', bad)
  })
}

async function loadBitmap(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob)
  } catch {
    // SVG and a few other formats only decode through an <img>.
    const url = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      const w = Math.min(img.naturalWidth || 1024, 4096)
      const hgt = Math.round(w * ((img.naturalHeight || 1024) / (img.naturalWidth || 1024)))
      return await createImageBitmap(img, { resizeWidth: w, resizeHeight: hgt })
    } finally {
      URL.revokeObjectURL(url)
    }
  }
}

// While a launched file opens, the home screen gives way to the spinner (`opening` on <html>, set by index.html).
const root = document.documentElement
let launching = root.classList.contains('opening')
/** Ends a launch: the file is open, or won't come. */
function endLaunch() {
  if (!launching) return
  launching = false
  root.classList.remove('opening')
  if (!file) loading.classList.remove('show')
}

async function openFile(f: File | DesktopVideo) {
  // Picked and dropped files are Files; one the desktop app opened from the OS is streamed from disk by URL.
  const picked = f instanceof File ? f : null
  if (picked && (IMAGE_EXT.test(picked.name) || picked.type.startsWith('image/'))) {
    if (!file) return toast('Open a video first, then drop the image on it', '', 3500)
    return void addImage(picked)
  }
  if (picked && !picked.type.startsWith('video/') && !VIDEO_EXT.test(picked.name) && !picked.type.startsWith('audio/')) {
    return toast(`${picked.name} doesn't look like a video`, 'err')
  }
  player.stopHold()
  player.pause()
  loadingFile.textContent = f.name
  loadingMsg.textContent = 'Opening…'
  loading.classList.add('show')
  try {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    thumbs?.dispose()
    thumbs = null
    media?.dispose()
    media = null
    objectUrl = picked ? URL.createObjectURL(picked) : ''
    video.src = picked ? objectUrl : (f as DesktopVideo).url
    const [m, played] = await Promise.all([
      Media.open(picked ?? (f as DesktopVideo).url),
      waitForMetadata(video).then(
        () => null,
        (e) => e as Error,
      ),
    ])
    if (played) {
      m?.dispose()
      const codec = m?.info.videoCodec
      throw new Error(codec ? `This browser can't play ${codec} video. Try Chrome or Edge, or a hardware-decoding capable device.` : `${f.name} isn't a video this browser can play.`)
    }
    file = f
    media = m
    const duration = isFinite(video.duration) && video.duration > 0 ? video.duration : (m?.info.duration ?? 0)
    player.setup(m?.info.fps ?? 30, Math.max(0, m?.info.start ?? 0), duration)
    video.muted = s.muted
    video.volume = s.volume
    player.setRate(s.rate)

    const st = loadFileState(f)
    clips = st?.clips ?? []
    // Versions before effects saved a drag selection here, not a trim: don't bring that back as one.
    const fromTrimVersion = !!st && Array.isArray(st.effects)
    inPt = fromTrimVersion ? (st.inPt ?? null) : null
    outPt = fromTrimVersion ? (st.outPt ?? null) : null
    linked = null
    fx.select(null)
    tl.setHandle(null)
    images.clear()
    const saved = st?.effects ?? []
    await Promise.all(
      saved
        .filter((e) => e.kind === 'image' && e.image)
        .map(async (e) => {
          const blob = await loadImage(e.image!)
          const bmp = blob ? await loadBitmap(blob).catch(() => null) : null
          if (bmp) images.set(e.image!, bmp)
        }),
    )
    // An overlay whose picture is gone can't be shown or exported.
    effects = saved.filter((e) => e.kind !== 'image' || (e.image && images.has(e.image)))
    const resumeAt = st?.frame ? Math.min(st.frame, player.lastFrame) : 0

    document.body.classList.add('has-media')
    $('#hero')?.classList.add('gone')
    titleEl.textContent = f.name
    titleEl.title = f.name
    const height = Math.min(video.videoWidth, video.videoHeight) || video.videoHeight
    badgeEl.textContent = [m?.info.videoCodec, height ? `${height}p` : '', `${+player.fps.toFixed(2)}`].filter(Boolean).join(' · ')
    document.title = `${f.name} — VidBandit`
    makeThumbs()
    fx.layout()
    player.seek(resumeAt)
    if (resumeAt) tl.centerOn(resumeAt)
    renderStats()
    renderClips()
    renderEffects()
    syncTrim()
    syncPlay()
    syncZoom()
    if (resumeAt) toast(`Resumed at ${fmtF(resumeAt)}`, '', 2200)
    if (!m) toast('This format can be played but not cut. Clip export and thumbnails are off.', 'err', 6000)
  } catch (e) {
    console.error(e)
    toast((e as Error).message || 'Failed to open video', 'err', 7000)
  } finally {
    loading.classList.remove('show')
    endLaunch()
  }
}

let persistTimer = 0
function persist() {
  if (!file) return
  clearTimeout(persistTimer)
  const f = file
  persistTimer = window.setTimeout(() => saveFileState(f, { frame: player.frame, inPt, outPt, clips, effects }), 500)
}

// ------------------------------------------------------------------- trim & clips
/** Moves the fences. A picked clip follows along unless `keepLink` is false (a brand-new range). */
function setTrim(first: number, last: number, { keepLink = true, done = true } = {}) {
  inPt = first
  outPt = last
  if (!keepLink) linked = null
  const c = linkedClip()
  if (c && (c.first !== first || c.last !== last)) {
    c.first = first
    c.last = last
    if (done) {
      clips.sort((a, b) => a.first - b.first)
      renderClips()
    }
  }
  syncTrim()
  if (done) persist()
}
function setIn(f = player.frame) {
  const t = trim()
  setTrim(f, Math.max(f, t.last))
  flashOsd(`Start ${fmtF(f)}`)
}
function setOut(f = player.frame) {
  const t = trim()
  setTrim(Math.min(f, t.first), f)
  flashOsd(`End ${fmtF(f)}`)
}
function resetTrim() {
  if (!isTrimmed() && !linked) return false
  inPt = outPt = null
  linked = null
  tl.setHandle(null)
  syncTrim()
  persist()
  return true
}
/** Picks a fence so the arrow keys nudge it, and shows its frame. */
function pickHandle(which: Handle) {
  tl.setHandle(which)
  const t = trim()
  const f = which === 'in' ? t.first : t.last
  player.seek(f)
  tl.follow(f, false)
  syncTrim()
}
function nudgeHandle(which: Handle, delta: number) {
  if (player.playing) player.pause()
  const t = trim()
  if (which === 'in') setTrim(clamp(t.first + delta, 0, t.last), t.last)
  else setTrim(t.first, clamp(t.last + delta, t.first, player.lastFrame))
  const n = trim()
  const f = which === 'in' ? n.first : n.last
  player.seek(f)
  tl.follow(f, false)
}
function playTrim() {
  const t = trim()
  player.playRangeFrames(t.first, t.last, true)
}
function selectClip(c: Clip, zoom = false) {
  linked = c.id
  inPt = c.first
  outPt = c.last
  if (fx.selected) fx.select(null)
  player.seek(c.first)
  if (zoom) tl.zoomToRange(c, 0.75)
  else if (!tl.isFitted) tl.follow(c.first, false)
  syncTrim()
  persist()
}
function keepClip() {
  if (!isTrimmed()) return toast('Trim the video first: drag the handles at either end of the timeline', '', 3500)
  const t = trim()
  const same = clips.find((c) => c.first === t.first && c.last === t.last)
  if (same) {
    linked = same.id
    syncTrim()
    return toast(`That's already ${same.name}`, '', 2000)
  }
  const n = clips.length ? Math.max(...clips.map((c) => +(c.name.match(/^Clip (\d+)$/)?.[1] ?? 0))) + 1 : 1
  const c: Clip = { id: uid(), first: t.first, last: t.last, name: `Clip ${Math.max(n, clips.length + 1)}`, color: CLIP_COLORS[clips.length % CLIP_COLORS.length] }
  clips = [...clips, c].sort((a, b) => a.first - b.first)
  linked = c.id
  flashOsd(`Kept ${c.name}`, 'keep')
  renderClips()
  syncTrim()
  persist()
}
function removeClip(c: Clip) {
  clips = clips.filter((x) => x.id !== c.id)
  if (linked === c.id) {
    linked = null
    tl.setHandle(null)
  }
  renderClips()
  syncTrim()
  persist()
  const t = h('div', { class: 'toast glass update' }, h('span', {}, `Deleted ${c.name}`))
  t.append(
    h(
      'button',
      {
        class: 'btn',
        onclick: () => {
          clips = [...clips, c].sort((a, b) => a.first - b.first)
          renderClips()
          syncTrim()
          persist()
          t.remove()
        },
      },
      'Undo',
    ),
  )
  toasts.append(t)
  setTimeout(() => t.remove(), 5000)
}

function markers() {
  const t = trim()
  const m = new Set<number>([0, player.lastFrame, t.first, t.last])
  for (const c of clips) {
    m.add(c.first)
    m.add(c.last)
  }
  return [...m].sort((a, b) => a - b)
}
function jumpMarker(dir: 1 | -1) {
  const f = player.frame
  const m = markers()
  const next = dir > 0 ? m.find((x) => x > f) : [...m].reverse().find((x) => x < f)
  if (next != null) player.seek(next)
}

function toggleMute() {
  set({ muted: !s.muted })
}

// ------------------------------------------------------------------- effects
function effectsChanged(done = true) {
  fx.render()
  syncFxBar()
  if (done) persist()
}
function editEffect(e: Effect, patch: Partial<Effect>, done = true) {
  Object.assign(e, patch)
  effectsChanged(done)
}
/** New effects cover the trimmed part when there is one, otherwise the whole video. */
const newRange = (): Range | null => (isTrimmed() ? trim() : null)
function placeEffect(e: Effect) {
  effects = [...effects, e]
  // Make sure it's on screen to be adjusted.
  if (e.range && (player.frame < e.range.first || player.frame > e.range.last)) player.seek(e.range.first)
  fx.select(e.id)
  effectsChanged()
}
function addBlur(at?: { x: number; y: number }) {
  if (!file) return
  const aspect = (video.videoWidth || 16) / (video.videoHeight || 9)
  const w = 0.2
  const hh = Math.min(0.8, w * aspect)
  const cx = at?.x ?? 0.5
  const cy = at?.y ?? 0.5
  const n = effects.filter((e) => e.kind === 'blur').length + 1
  placeEffect({
    id: uid(), kind: 'blur', name: `Blur ${n}`,
    x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - hh / 2, 0, 1 - hh), w, h: hh,
    style: 'blur', shape: 'rect', strength: 0.6, opacity: 1, range: newRange(),
  })
}
async function addImage(f: File, at?: { x: number; y: number }) {
  if (!file) return
  try {
    const bmp = await loadBitmap(f)
    const id = uid()
    images.set(id, bmp)
    void saveImage(id, f)
    const aspect = (video.videoWidth || 16) / (video.videoHeight || 9)
    let w = 0.2
    let hh = (w * aspect * bmp.height) / bmp.width
    if (hh > 0.5) {
      hh = 0.5
      w = (hh * bmp.width) / bmp.height / aspect
    }
    const m = 0.03
    const x = at ? clamp(at.x - w / 2, 0, 1 - w) : 1 - w - m
    const y = at ? clamp(at.y - hh / 2, 0, 1 - hh) : m * aspect
    placeEffect({
      id: uid(), kind: 'image', name: f.name.replace(/\.[^.]+$/, '') || 'Image', image: id,
      x, y, w, h: hh, style: 'blur', shape: 'rect', strength: 0, opacity: 1, range: newRange(),
    })
  } catch (e) {
    toast(`Couldn't use that image: ${(e as Error).message}`, 'err', 5000)
  }
}
function deleteEffect(e: Effect) {
  effects = effects.filter((x) => x.id !== e.id)
  if (e.image && !effects.some((x) => x.image === e.image)) {
    images.delete(e.image)
    void deleteImage(e.image)
  }
  if (fx.selected === e.id) fx.select(null)
  effectsChanged()
}
function scopeToTrim(e: Effect) {
  if (!isTrimmed()) return toast('Trim the video first, then the effect can cover just that part', '', 3500)
  editEffect(e, { range: trim() })
}
function focusEffect(e: Effect) {
  if (e.range && (player.frame < e.range.first || player.frame > e.range.last)) player.seek(e.range.first)
  fx.select(e.id)
}

// ------------------------------------------------------------------- saving files
const baseName = () => (file?.name ?? 'video').replace(/\.[^.]+$/, '')
const safe = (n: string) => n.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'clip'
/** Exports carry sound exactly when the player does: the Mute button decides. */
const clipHasAudio = () => !!media?.audio && !s.muted

async function pickFolder() {
  const pick = (window as unknown as { showDirectoryPicker?: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker
  if (!pick) return toast('This browser saves to Downloads only. Chrome and Edge can save straight into a folder.', '', 4500)
  try {
    outDir = await pick.call(window, { id: 'vidbandit-out', mode: 'readwrite', startIn: 'videos' })
    await saveFolder(outDir)
    set({ saveTo: 'folder' })
    toast(`Frames now save to “${outDir.name}”, and exports start there`, 'ok')
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast(`Couldn't use that folder: ${(e as Error).message}`, 'err', 6000)
  }
}

type Perm = { queryPermission(o: object): Promise<PermissionState>; requestPermission(o: object): Promise<PermissionState> }
/** Resolves the folder to write to, asking for permission again if the browser dropped it. Call within a user gesture. */
async function writableFolder(): Promise<FileSystemDirectoryHandle | null> {
  if (s.saveTo !== 'folder' || !outDir) return null
  const p = outDir as unknown as Perm
  try {
    let state = await p.queryPermission({ mode: 'readwrite' })
    if (state === 'prompt') state = await p.requestPermission({ mode: 'readwrite' })
    if (state === 'granted') return outDir
  } catch { /* fall through */ }
  toast(`No access to “${outDir.name}”, saving to Downloads instead`, 'err', 4000)
  return null
}

/** A name not yet in the folder. `taken` holds names that clips being written alongside have already claimed. */
async function uniqueName(dir: FileSystemDirectoryHandle, name: string, taken = new Set<string>()) {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 0; i < 500; i++) {
    const n = i ? `${stem} (${i})${ext}` : name
    if (taken.has(n)) continue
    try {
      await dir.getFileHandle(n)
    } catch {
      // Checked again after the wait: the clip alongside may have claimed it meanwhile.
      if (taken.has(n)) continue
      taken.add(n)
      return n
    }
  }
  return `${stem} ${Date.now()}${ext}`
}

function download(blob: Blob, name: string) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
}

async function writeBlob(dir: FileSystemDirectoryHandle | null, name: string, blob: Blob) {
  if (dir) {
    const n = await uniqueName(dir, name)
    const w = await (await dir.getFileHandle(n, { create: true })).createWritable()
    await w.write(blob)
    await w.close()
    return n
  }
  download(blob, name)
  return name
}

// ------------------------------------------------------------------- stills
async function saveStill(copy = false) {
  if (!file || !video.videoWidth) return
  const dirP = copy ? null : writableFolder()
  const frame = player.frame
  flashEl.classList.remove('go')
  void flashEl.offsetWidth
  flashEl.classList.add('go')
  try {
    if (video.seeking) await new Promise((r) => video.addEventListener('seeked', r, { once: true }))
    // Full resolution, with any blur or overlay on this frame burned in.
    const c = renderStill(video, activeAt(effects, frame), images)
    const png = () => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/png'))
    if (copy) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })])
      return toast(`Copied frame ${fmtF(frame)} · ${c.width}×${c.height}`, 'ok', 2200)
    }
    const blob = await png()
    const name = await writeBlob(await dirP, `${safe(baseName())}_${stamp(frame, player.fps)}.png`, blob)
    toast(`Saved ${name} · ${c.width}×${c.height} · ${fmtBytes(blob.size)}`, 'ok', 2600)
  } catch (e) {
    console.error(e)
    toast(`Couldn't save the frame: ${(e as Error).message}`, 'err', 5000)
  }
}

// ------------------------------------------------------------------- export
/** Where an export lands: the file picked in a Save dialog, a picked folder (several clips), or Downloads. */
type Dest = { kind: 'file'; handle: FileSystemFileHandle } | { kind: 'dir'; handle: FileSystemDirectoryHandle } | { kind: 'download' }
/** One thing to export: the trim, a clip, or one of several clips. */
type Item = { range: Range; label?: string; whole?: boolean }

interface Job {
  range: Range
  name: string
  ext: string
  mime: string
  audio: boolean
  fx: Effect[]
  /** How a video export comes out; null for a GIF. */
  video: VideoPlan | null
  gif: GifOptions | null
  exp: { cancel(): void } | null
  canceled: boolean
  /** Being written now, and how far along, 0..1. */
  running: boolean
  p: number
}

/** One press of Export (or Export all): the dialog follows it from the first file to the last. */
interface Batch {
  jobs: Job[]
  dest: Dest
  /** What was saved and what wasn't; `i` is the job's place in the batch, as clips can finish out of order. */
  done: { name: string; bytes: number; i: number }[]
  failed: { name: string; why: string; i: number }[]
  /** File names claimed in the folder so far. */
  names: Set<string>
  t0: number
  t1: number
  canceled: boolean
}
let batch: Batch | null = null
/** Choosing how to export: the dialog is up and nothing has started yet. */
let setup: { items: Item[]; media: Media; picking: boolean } | null = null
const exporting = () => !!batch && !batch.canceled && batch.done.length + batch.failed.length < batch.jobs.length

type Pickers = {
  showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle>
  showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle>
}
const pickers = window as unknown as Pickers
/** The last place something was exported to, so the next Save dialog opens there. */
let lastSaved: FileSystemHandle | null = null

function exportTrim() {
  const c = linkedClip()
  openSetup([{ range: trim(), label: c?.name, whole: !isTrimmed() }])
}
function exportClip(c: Clip) {
  openSetup([{ range: c, label: c.name }])
}
function exportAll() {
  if (!clips.length) return toast('No clips yet. Trim the video and press C to keep one.', '', 3000)
  openSetup(clips.map((c) => ({ range: c, label: c.name })))
}

const QUALITY_NAMES: Record<VideoQuality, string> = { original: 'Original', high: 'High', medium: 'Medium', small: 'Small' }
const itemFrames = (it: Item) => it.range.last - it.range.first + 1
const num = (v: number) => String(+v.toFixed(2))
const fmtRate = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} Mbps` : `${Math.round(b / 1e3)} kbps`)

/** The GIF settings as they apply to this video: a size or rate it doesn't reach falls back to its own. */
function gifOptions(m: Media): GifOptions {
  const { width: W, height: H, fps } = m.info
  const rates = gifRates(fps)
  return {
    ...gifSize(W, H, s.gifSize || Infinity),
    fps: s.gifFps && s.gifFps < rates[0] - 0.01 ? s.gifFps : rates[0],
    colors: GIF_COLORS.includes(s.gifColors) ? s.gifColors : 256,
    dither: s.gifDither,
    loop: s.gifLoop,
  }
}

function makeJob(m: Media, it: Item, audio: boolean): Job {
  const r = it.range
  // A snapshot, so later edits to the effects don't change what this export renders.
  const used = touching(effects, r).map((e) => ({ ...e }))
  const stem = it.label
    ? `${safe(baseName())}_${safe(it.label)}`
    : it.whole
      ? safe(baseName())
      : `${safe(baseName())}_${stamp(r.first, player.fps)}-${stamp(r.last, player.fps)}`
  const base = { range: { ...r }, fx: used, exp: null, canceled: false, running: false, p: 0 }
  if (s.exportAs === 'gif') return { ...base, name: stem, ext: '.gif', mime: 'image/gif', audio: false, video: null, gif: gifOptions(m) }
  const plan = planVideo(m, s.videoQuality, used.length > 0)
  let name = `${stem}${plan.quality === 'original' ? '' : `_${plan.quality}`}${!audio && m.audio ? '_muted' : ''}`
  // The whole video never suggests the original's own name, so saving beside it can't replace it.
  if (it.whole && name === stem) name += plan.copy ? '_copy' : '_edited'
  return { ...base, name, ext: plan.ext, mime: plan.mime, audio, video: plan, gif: null }
}

/** Export, E, a clip's Export or Export all: the dialog opens on the choices first. */
function openSetup(items: Item[]) {
  if (!file || !media) return toast('This format can be played but not cut', 'err')
  if (dialogUp() || !items.length) return
  hideMenu()
  setup = { items, media, picking: false }
  showDialog()
  renderExport()
}

/**
 * Asks where to save, then runs the export. Reached straight from the Export button or Enter: the browser only opens
 * its Save dialog during a click or key press, so nothing here may wait before asking.
 */
async function confirmSetup() {
  const st = setup
  if (!st || st.picking) return
  const m = st.media
  if (media !== m) return dismissExport()
  const audio = clipHasAudio()
  const jobs = st.items.map((it) => makeJob(m, it, audio))
  let dest: Dest = { kind: 'download' }
  const startIn = lastSaved ?? (s.saveTo === 'folder' && outDir ? outDir : 'videos')
  st.picking = true
  try {
    if (jobs.length === 1 && pickers.showSaveFilePicker) {
      const j = jobs[0]
      const handle = await pickers.showSaveFilePicker({
        id: 'vidbandit-export',
        startIn,
        suggestedName: `${j.name}${j.ext}`,
        types: [{ description: j.gif ? 'GIF' : 'Video', accept: { [j.mime]: [j.ext] } }],
      })
      dest = { kind: 'file', handle }
    } else if (jobs.length > 1 && pickers.showDirectoryPicker) {
      const handle = await pickers.showDirectoryPicker({ id: 'vidbandit-export', mode: 'readwrite', startIn })
      dest = { kind: 'dir', handle }
    }
  } catch (e) {
    // Closing the Save dialog just goes back to the choices.
    if ((e as Error).name !== 'AbortError') toast(`Couldn't save there: ${(e as Error).message}`, 'err', 6000)
    return
  } finally {
    st.picking = false
  }
  if (setup !== st || media !== m) return
  if (dest.kind !== 'download') lastSaved = dest.handle
  setup = null
  const b: Batch = { jobs, dest, done: [], failed: [], names: new Set(), t0: performance.now(), t1: 0, canceled: false }
  batch = b
  renderExport()
  void runBatch(b)
}

// The dialog
const xIcon = h('div', { class: 'x-icon' })
const xTitle = h('h3', { id: 'x-title' })
const xClose = btn('close', 'Cancel export (Esc)', () => dismissExport())
const xName = h('div', { class: 'x-name' })
const xSub = h('div', { class: 'x-sub' })
const xOpts = h('div', { class: 'x-opts' })
const xFill = h('i')
const xPct = h('span', {})
const xEta = h('span', {})
const xProgress = h('div', { class: 'x-progress' }, h('div', { class: 'bar' }, xFill), h('div', { class: 'x-nums' }, xPct, xEta))
const xList = h('div', { class: 'x-list' })
const xAlt = h('button', { class: 'btn lg ghost x-alt', onclick: () => dismissExport() }, 'Cancel')
const xBtn = h('button', { class: 'btn lg', onclick: () => (setup ? void confirmSetup() : dismissExport()) })
const exportDlg = h(
  'div',
  {
    class: 'xmodal',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'x-title',
    // Clicking outside closes the choices or a finished export; while one runs only Cancel (or Esc) stops it.
    onclick: (e: MouseEvent) => e.target === exportDlg && !exporting() && dismissExport(),
  },
  h(
    'div',
    { class: 'xbox glass' },
    h('div', { class: 'x-head' }, xIcon, xTitle, xClose),
    xName,
    xSub,
    xOpts,
    xProgress,
    xList,
    h('div', { class: 'x-btns' }, xAlt, xBtn),
  ),
)
app.append(exportDlg)
const dialogUp = () => exportDlg.classList.contains('show')

function setInert(on: boolean) {
  for (const el of app.children) if (el !== exportDlg) (el as HTMLElement).inert = on
}

function showDialog() {
  player.stopHold()
  if (player.playing) player.pause()
  help.classList.remove('show')
  speedMenu.classList.remove('open')
  toggleSettings(false)
  fx.select(null)
  setInert(true)
  exportDlg.classList.add('show')
}
function hideDialog() {
  exportDlg.classList.remove('show', 'setup', 'done', 'failed')
  setInert(false)
}

/** Esc, ×, Cancel or Done: closes the choices, stops an export that's still running, or closes the finished one. */
function dismissExport() {
  if (setup) {
    // The Save dialog is open on top: it decides first.
    if (setup.picking) return
    setup = null
    return hideDialog()
  }
  const b = batch
  if (!b) return
  if (exporting()) {
    b.canceled = true
    for (const j of b.jobs) {
      j.canceled = true
      j.exp?.cancel()
    }
    toast(b.done.length ? `Export canceled. ${b.done.length} of ${b.jobs.length} saved.` : 'Export canceled', '', 2600)
  }
  batch = null
  hideDialog()
}

const fmtSecs = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`)
const fmtTook = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const where = (d: Dest) => (d.kind === 'download' ? 'your Downloads' : d.kind === 'dir' ? `“${d.handle.name}”` : '')

/** A segmented choice bound to a setting; picking one redraws the dialog. */
function xseg<K extends keyof Settings>(label: string | null, key: K, opts: [Settings[K], string, string?][], cur: Settings[K]) {
  const wrap = h(
    'div',
    { class: 'seg', role: 'radiogroup', 'aria-label': label ?? 'Format' },
    ...opts.map(([v, text, tip]) =>
      h(
        'button',
        {
          class: v === cur ? 'active' : '',
          role: 'radio',
          'aria-checked': String(v === cur),
          title: tip,
          onclick: () => {
            set({ [key]: v } as Partial<Settings>)
            renderExport()
          },
        },
        text,
      ),
    ),
  )
  return label ? h('div', { class: 'x-ctl' }, h('label', {}, label), wrap) : h('div', { class: 'x-kind' }, wrap)
}

function videoChoices(m: Media, items: Item[], secs: number) {
  const { width: W, height: H, fps } = m.info
  const anyFx = items.some((it) => touching(effects, it.range).length > 0)
  const audio = clipHasAudio()
  return h(
    'div',
    { class: 'x-q', role: 'radiogroup', 'aria-label': 'Quality' },
    ...VIDEO_QUALITIES.map((q) => {
      const plan = planVideo(m, q, anyFx)
      const est = estimateBytes(m, plan, secs, audio)
      const on = s.videoQuality === q
      const detail =
        q !== 'original'
          ? `${plan.width}×${plan.height}${plan.fps < fps - 0.01 ? ` · ${num(plan.fps)} fps` : ''} · ${fmtRate(plan.bitrate ?? 0)}`
          : plan.copy
            ? `${W}×${H} · the original, untouched`
            : `${plan.width}×${plan.height} · effects drawn in at a high bitrate`
      return h(
        'button',
        {
          class: `x-qrow${on ? ' on' : ''}`,
          role: 'radio',
          'aria-checked': String(on),
          onclick: () => {
            set({ videoQuality: q })
            renderExport()
          },
        },
        h('i', { class: 'dot' }),
        h('span', { class: 'what' }, h('span', { class: 'name' }, QUALITY_NAMES[q], q === 'original' ? h('em', {}, plan.copy ? 'No loss' : 'Best') : null), h('small', {}, detail)),
        h('span', { class: 'est' }, est != null ? `≈ ${fmtBytes(est)}` : ''),
      )
    }),
  )
}

function gifChoices(m: Media, items: Item[]) {
  const { width: W, height: H, fps } = m.info
  const short = Math.min(W, H)
  const o = gifOptions(m)
  const rates = gifRates(fps)
  const sizes: [number, string, string][] = [
    [0, 'Full', `${W}×${H}`],
    ...GIF_SIZES.filter((p) => p < short).map((p): [number, string, string] => {
      const d = gifSize(W, H, p)
      return [p, `${p}p`, `${d.width}×${d.height}`]
    }),
  ]
  const frames = items.reduce((a, it) => a + gifFrames(itemFrames(it) / player.fps, o.fps), 0)
  const heavy = o.width * o.height * frames > 150e6
  return h(
    'div',
    { class: 'x-gif' },
    xseg('Size', 'gifSize', sizes, s.gifSize && s.gifSize < short ? s.gifSize : 0),
    xseg(
      'Frame rate',
      'gifFps',
      [[0, num(rates[0]), 'As smooth as the video, up to 50 fps'], ...rates.slice(1).map((r): [number, string] => [r, String(r)])],
      s.gifFps && s.gifFps < rates[0] - 0.01 ? s.gifFps : 0,
    ),
    xseg('Colors', 'gifColors', GIF_COLORS.map((c): [number, string, string] => [c, String(c), c === 256 ? 'The most a GIF can hold' : 'Fewer colors, smaller file']), o.colors),
    xseg('Dithering', 'gifDither', [[true, 'On', 'Smoother gradients, slightly bigger file'], [false, 'Off', 'Flat color bands, smaller file']], s.gifDither),
    xseg('Loop', 'gifLoop', [[true, 'Forever'], [false, 'Once']], s.gifLoop),
    h('div', { class: 'x-info' }, `${o.width}×${o.height} · ${num(o.fps)} fps · ${frames.toLocaleString()} frame${frames === 1 ? '' : 's'}`),
    heavy ? h('div', { class: 'x-warn' }, 'That’s a big GIF: it can take a while and run to hundreds of MB. A smaller size or frame rate shrinks it fastest.') : null,
  )
}

function renderSetup(st: NonNullable<typeof setup>) {
  const m = st.media
  const { width: W, height: H, fps } = m.info
  const n = st.items.length
  const frames = st.items.reduce((a, it) => a + itemFrames(it), 0)
  const one = st.items[0]
  exportDlg.classList.add('setup')
  exportDlg.classList.remove('done', 'failed')
  xIcon.className = 'x-icon'
  xIcon.innerHTML = icon('export')
  xTitle.textContent = 'Export'
  xName.textContent = n > 1 ? `${n} clips` : (one.label ?? (one.whole ? 'Whole video' : 'Trimmed part'))
  xSub.textContent = `${formatLength(frames, player.fps)} · ${W}×${H} · ${num(fps)} fps`
  xOpts.replaceChildren(
    xseg(null, 'exportAs', [['video', 'Video'], ['gif', 'GIF']], s.exportAs),
    s.exportAs === 'gif' ? gifChoices(m, st.items) : videoChoices(m, st.items, frames / player.fps),
  )
  xClose.title = 'Close (Esc)'
  xClose.setAttribute('aria-label', xClose.title)
  xBtn.className = 'btn lg primary'
  const asks = n > 1 ? !!pickers.showDirectoryPicker : !!pickers.showSaveFilePicker
  xBtn.textContent = asks ? 'Export…' : 'Export'
}

function jobWhat(j: Job) {
  const n = j.fx.length
  const fxs = n ? `, with ${n === 1 ? 'the effect' : `${n} effects`}` : ''
  if (j.gif) return `Making a ${j.gif.width}×${j.gif.height} GIF at ${num(j.gif.fps)} fps${fxs}`
  const v = j.video!
  if (v.copy) return 'Copying the original video, frame for frame'
  if (v.quality === 'original') return `Burning in ${n === 1 ? 'the effect' : `${n} effects`} at the original resolution`
  return `Re-encoding at ${v.width}×${v.height}${fxs}`
}

function renderExport() {
  if (setup) return renderSetup(setup)
  const b = batch
  if (!b) return
  exportDlg.classList.remove('setup')
  xOpts.replaceChildren()
  const n = b.jobs.length
  const finished = b.done.length + b.failed.length
  if (finished < n) {
    // Usually two at once; before the first starts, the first.
    const running = b.jobs.filter((j) => j.running)
    const now = running.length ? running : [b.jobs[Math.min(finished, n - 1)]]
    const j = now[0]
    exportDlg.classList.remove('done', 'failed')
    xIcon.className = 'x-icon spinner sm'
    xIcon.innerHTML = ''
    xTitle.textContent = n > 1 ? `Exporting ${now.map((r) => b.jobs.indexOf(r) + 1).join(' and ')} of ${n}` : 'Exporting'
    if (b.dest.kind === 'file') xName.textContent = b.dest.handle.name
    else xName.replaceChildren(...now.map((r) => h('div', {}, `${r.name}${r.ext}`)))
    xSub.textContent = jobWhat(j)
    const f = Math.min(1, (finished + running.reduce((a, r) => a + r.p, 0)) / n)
    xFill.style.width = `${(f * 100).toFixed(1)}%`
    xPct.textContent = `${Math.floor(f * 100)}%`
    const secs = (performance.now() - b.t0) / 1000
    xEta.textContent = f > 0.02 && secs > 1.5 ? `about ${fmtSecs((secs * (1 - f)) / f)} left` : ''
    xClose.title = 'Cancel export (Esc)'
    xClose.setAttribute('aria-label', xClose.title)
    xBtn.className = 'btn lg'
    xBtn.textContent = 'Cancel'
    xList.replaceChildren()
    return
  }
  // Finished: what was saved, and anything that wasn't.
  if (!b.t1) b.t1 = performance.now()
  const ok = b.done.length
  exportDlg.classList.add('done')
  exportDlg.classList.toggle('failed', b.failed.length > 0)
  xIcon.className = 'x-icon'
  xIcon.innerHTML = icon(ok ? 'check' : 'close')
  xTitle.textContent = !b.failed.length ? (n > 1 ? `Exported ${n} clips` : 'Export complete') : ok ? `Exported ${ok} of ${n}` : 'Export failed'
  xName.textContent = ''
  const place = where(b.dest)
  xSub.textContent = ok ? `${place ? `Saved to ${place} · ` : ''}took ${fmtTook(b.t1 - b.t0)}` : ''
  const order = <T extends { i: number }>(list: T[]) => [...list].sort((a, c) => a.i - c.i)
  xList.replaceChildren(
    ...order(b.done).map((d) => h('div', { class: 'x-row' }, h('span', { class: 'n', title: d.name }, d.name), h('span', { class: 'b' }, fmtBytes(d.bytes)))),
    ...order(b.failed).map((d) => h('div', { class: 'x-row bad' }, h('span', { class: 'n', title: d.name }, d.name), h('span', { class: 'why' }, d.why))),
  )
  xClose.title = 'Close (Esc)'
  xClose.setAttribute('aria-label', xClose.title)
  xBtn.className = 'btn lg primary'
  xBtn.textContent = 'Done'
}

/**
 * Video clips are written two at a time: the graphics card has room for a second encode, and one clip's drawing
 * overlaps the other's encoding, about 10% faster than one by one (a third adds nothing). GIFs go one at a time, as
 * each already keeps every core busy.
 */
async function runBatch(b: Batch) {
  let next = 0
  const lane = async () => {
    while (!b.canceled && next < b.jobs.length) {
      await runJob(b, b.jobs[next++])
      if (batch === b) renderExport()
    }
  }
  await Promise.all(Array.from({ length: b.jobs[0]?.gif ? 1 : 2 }, lane))
}

async function runJob(b: Batch, job: Job) {
  const m = media
  if (!m || job.canceled) return
  const i = b.jobs.indexOf(job)
  job.running = true
  job.p = 0
  let written = null as FileSystemFileHandle | null
  let savedName = ''
  try {
    const { start, end } = await m.exactRange(job.range.first, job.range.last)
    const first = job.range.first
    const onProgress = (p: number) => {
      job.p = p
      if (batch === b) renderExport()
    }
    const clip = (gpu: boolean) =>
      new ClipExport(m, {
        start,
        end,
        audio: job.audio,
        plan: job.video!,
        gpu,
        // Drawn at the output size: frames arrive full size and are shrunk as they're drawn.
        process: job.fx.length ? new FxFrames(job.fx, images, first, m.info.fps, { width: job.video!.width, height: job.video!.height }).process : undefined,
        onProgress,
      })
    let exp = job.gif ? new GifExport(m, { start, end, first, opts: job.gif, fx: job.fx, images, onProgress }) : clip(true)
    job.exp = exp
    if (job.canceled) throw new ConversionCanceledError()
    const target: ClipTarget = {
      open: async (ext) => {
        // A retry writes over the file the first try started.
        if (written) return written.createWritable()
        if (b.dest.kind === 'file') written = b.dest.handle
        else if (b.dest.kind === 'dir') {
          savedName = await uniqueName(b.dest.handle, `${job.name}${ext}`, b.names)
          written = await b.dest.handle.getFileHandle(savedName, { create: true })
        } else return null
        savedName = written.name
        return written.createWritable()
      },
    }
    let res
    try {
      res = await exp.run(target)
    } catch (e) {
      // The graphics card can turn an encode down partway (a driver hiccup, too many at once): one more try, with the
      // browser choosing how.
      if (!(exp instanceof ClipExport && exp.usedGpu) || job.canceled || e instanceof ConversionCanceledError) throw e
      console.warn('Export on the graphics card failed; trying again without asking for it', e)
      job.p = 0
      exp = job.exp = clip(false)
      res = await exp.run(target)
    }
    if (job.canceled) throw new ConversionCanceledError()
    if (res.blob) {
      savedName = `${job.name}${res.ext}`
      download(res.blob, savedName)
    }
    b.done.push({ name: savedName, bytes: res.bytes, i })
  } catch (e) {
    // Don't leave an empty or half-written file where the user asked for a clip.
    if (written) await removeFile(b.dest, written)
    if (e instanceof ConversionCanceledError || job.canceled) return
    console.error(e)
    b.failed.push({ name: savedName || `${job.name}${job.ext}`, why: (e as Error).message || 'Something went wrong', i })
  } finally {
    job.running = false
    job.p = 0
  }
}

async function removeFile(dest: Dest, f: FileSystemFileHandle) {
  try {
    if (dest.kind === 'dir') await dest.handle.removeEntry(f.name)
    else await (f as unknown as { remove?: () => Promise<void> }).remove?.()
  } catch { /* already gone, or the browser won't let us */ }
}

// Leaving mid-export would lose it.
window.addEventListener('beforeunload', (e) => {
  if (!exporting()) return
  e.preventDefault()
  e.returnValue = ''
})

// ------------------------------------------------------------------- drag & drop, paste
let dragDepth = 0
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files') || dialogUp()) return
  e.preventDefault()
  dragDepth++
  drop.classList.add('show')
})
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0
    drop.classList.remove('show')
  }
})
window.addEventListener('drop', (e) => {
  e.preventDefault()
  dragDepth = 0
  drop.classList.remove('show')
  if (dialogUp()) return
  const files = [...(e.dataTransfer?.files ?? [])]
  const vid = files.find((x) => x.type.startsWith('video/') || VIDEO_EXT.test(x.name))
  if (vid) return void openFile(vid)
  const img = files.find((x) => x.type.startsWith('image/') || IMAGE_EXT.test(x.name))
  if (img && file) {
    // Dropped onto the picture: put it where it landed.
    const r = fx.layer.getBoundingClientRect()
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
    return void addImage(img, inside ? { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height } : undefined)
  }
  if (files[0]) openFile(files[0])
})
window.addEventListener('paste', (e) => {
  const f = [...(e.clipboardData?.files ?? [])][0]
  if (f && !dialogUp()) openFile(f)
})

// Buttons never keep focus, so Space and Enter always reach the player instead of re-clicking the last button.
document.addEventListener('mousedown', (e) => {
  if ((e.target as Element).closest('button')) e.preventDefault()
})

// ------------------------------------------------------------------- keyboard
let holdKey: string | null = null
const STEP_KEYS: Record<string, 1 | -1> = { arrowleft: -1, arrowright: 1, ',': -1, '.': 1 }

window.addEventListener('keydown', (e) => {
  // The export dialog takes every key: Esc closes or cancels it, Enter exports (or closes it once done), nothing
  // reaches the app.
  if (dialogUp()) {
    const inDialog = exportDlg.contains(e.target as Node)
    if (e.key === 'Escape') dismissExport()
    else if (e.key === 'Enter' && !inDialog) {
      if (setup) void confirmSetup()
      else if (!exporting()) dismissExport()
    } else if (setup && s.exportAs === 'video' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Up and down walk the quality list.
      const i = VIDEO_QUALITIES.indexOf(s.videoQuality) + (e.key === 'ArrowUp' ? -1 : 1)
      set({ videoQuality: VIDEO_QUALITIES[clamp(i, 0, VIDEO_QUALITIES.length - 1)] })
      renderExport()
      e.preventDefault()
    } else if (!inDialog && e.key !== 'Tab' && !e.ctrlKey && !e.metaKey) e.preventDefault()
    return
  }
  const tag = (e.target as HTMLElement).tagName
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    if ((e.target as HTMLInputElement).type !== 'checkbox' && (e.target as HTMLInputElement).type !== 'range') return
  }
  const k = e.key.toLowerCase()
  const mod = e.ctrlKey || e.metaKey
  if (mod && k === 'o') {
    e.preventDefault()
    return fileInput.click()
  }
  if (k === '?' || (k === '/' && e.shiftKey)) {
    help.classList.toggle('show')
    return e.preventDefault()
  }
  if (k === 'escape') {
    // Peel back one layer at a time.
    if (ctxMenu.classList.contains('open')) hideMenu()
    else if (help.classList.contains('show') || speedMenu.classList.contains('open') || settingsPop.classList.contains('open')) {
      help.classList.remove('show')
      speedMenu.classList.remove('open')
      toggleSettings(false)
    } else if (fx.selected) fx.select(null)
    else if (tl.activeHandle) tl.setHandle(null)
    else if (!resetTrim() && statsOpen) toggleStats(false)
    return
  }
  if (!file) {
    if (k === 'o' && !mod) fileInput.click()
    return
  }
  const handle = tl.activeHandle
  if (mod) {
    if (k === 'arrowleft' || k === 'arrowright') {
      const d = (k === 'arrowleft' ? -1 : 1) * Math.round(BIG_JUMP * player.fps)
      if (handle) nudgeHandle(handle, d)
      else player.seek(player.frame + d)
    } else if (k === 'c' && !window.getSelection()?.toString()) saveStill(true)
    else if (k === 's') saveStill()
    else return
    return e.preventDefault()
  }
  if (e.altKey) return

  if (k in STEP_KEYS) {
    e.preventDefault()
    const dir = STEP_KEYS[k]
    // A picked trim handle (or clip edge) moves instead of the playhead; holding the key keeps it going.
    if (handle) return nudgeHandle(handle, e.shiftKey ? dir * Math.round(JUMP * player.fps) : dir)
    if (e.shiftKey && k.startsWith('arrow')) return player.seek(player.frame + dir * Math.round(JUMP * player.fps))
    if (e.repeat) return
    holdKey = k
    player.startHold(dir, s.scrubFps, HOLD_DELAY)
    return
  }
  if (e.repeat && !['+', '=', '-', '_', '<', '>'].includes(k)) return e.preventDefault()

  const shiftDigit = /^digit\d$/i.test(e.code) ? +e.code.slice(5) : null
  switch (k) {
    case ' ':
    case 'k':
      player.toggle()
      break
    case 'l':
      flashOsd(`▶ ${player.shuttle(1, s.scrubFps)}×`)
      break
    case 'j':
      flashOsd(`◀ ${-player.shuttle(-1, Math.max(10, s.scrubFps))}×`)
      break
    case 'arrowup':
      jumpMarker(-1)
      break
    case 'arrowdown':
      jumpMarker(1)
      break
    case 'home':
      player.seek(0)
      break
    case 'end':
      player.seek(player.lastFrame)
      break
    case '[':
      pickHandle('in')
      break
    case ']':
      pickHandle('out')
      break
    case 'i':
      if (e.shiftKey) pickHandle('in')
      else setIn()
      break
    case 'o':
      if (e.shiftKey) pickHandle('out')
      else setOut()
      break
    case 'p':
      playTrim()
      break
    case 'e':
      if (e.shiftKey) exportAll()
      else exportTrim()
      break
    case 'c':
      keepClip()
      break
    case 'b':
      addBlur()
      break
    case 'delete':
    case 'backspace': {
      const fxSel = selectedEffect()
      const c = linkedClip()
      if (fxSel) deleteEffect(fxSel)
      else if (c) removeClip(c)
      break
    }
    case 's':
      saveStill(e.shiftKey)
      break
    case 'm':
      toggleMute()
      break
    case '<':
    case '>': {
      const i = SPEEDS.indexOf(s.rate)
      const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 3 : i) + (k === '>' ? 1 : -1)))]
      set({ rate: next })
      flashOsd(`Speed ${next}×`)
      break
    }
    case '+':
    case '=':
      tl.zoomBy(1.6)
      break
    case '-':
    case '_':
      tl.zoomBy(1 / 1.6)
      break
    case '\\':
      tl.fit(true)
      break
    case 'z':
      if (isTrimmed()) tl.zoomToRange(trim(), 0.75)
      else tl.zoomBy(8)
      break
    case 'f':
      toggleFullscreen()
      break
    case 'h':
      togglePanel()
      break
    case 'd':
      toggleStats()
      break
    default:
      if (shiftDigit != null && !e.shiftKey) {
        player.seek(Math.round((shiftDigit / 10) * player.lastFrame))
        break
      }
      return
  }
  e.preventDefault()
})
window.addEventListener('keyup', (e) => {
  if (holdKey && e.key.toLowerCase() === holdKey) {
    holdKey = null
    player.stopHold(s.muted)
  }
})
window.addEventListener('blur', () => {
  holdKey = null
  player.stopHold(s.muted)
})

// ------------------------------------------------------------------- hero buttons
document.querySelectorAll<HTMLElement>('[data-action="open"]').forEach((el) => el.addEventListener('click', () => fileInput.click()))

// ------------------------------------------------------------------- PWA install + file handling
let installPrompt: (Event & { prompt: () => void }) | null = null
const runningInstalled = () =>
  matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches || (navigator as any).standalone === true
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  installPrompt = e as any
  installBtn.hidden = runningInstalled()
})
window.addEventListener('appinstalled', () => {
  installPrompt = null
  installBtn.hidden = true
})

// Installed PWA: OS "Open with VidBandit" hands us files via the launch queue.
const lq = (window as any).launchQueue
if (lq?.setConsumer) {
  lq.setConsumer(async (params: { files: FileSystemFileHandle[] }) => {
    if (!params.files?.length) return endLaunch()
    openFile(await params.files[0].getFile())
  })
}

// Desktop app: videos opened from the OS (streamed from disk, however big), and downloaded updates.
if (desktop) {
  desktop.onOpen((v, error) => {
    if (!v) {
      toast(error || "Couldn't open that file", 'err', 6000)
      return endLaunch()
    }
    void openFile(v)
  })
  desktop.onUpdate((u) => {
    if (u.state === 'ready')
      offerUpdate(`Version ${u.version} is ready to install.`, 'Restart and update', () => desktop.restartToUpdate(), {
        later: 'It will install when you close VidBandit.',
      })
    else if (u.url) offerUpdate(`Version ${u.version} is available.`, 'Download', () => window.open(u.url, '_blank'))
  })
}

// ------------------------------------------------------------------- init
// Launched with a file (the desktop app, or "Open with" on the installed web app): index.html shows a spinner instead
// of the home screen from the first paint. Swap in the real one until the file arrives.
document.querySelector('.loading.boot')?.remove()
if (launching) {
  loadingFile.textContent = root.dataset.opening ?? ''
  loadingMsg.textContent = 'Opening…'
  loading.classList.add('show')
  setTimeout(endLaunch, 15000) // nothing came: back to the home screen
}
apply(s)
let tab = 0
try {
  tab = +(localStorage.getItem('vidbandit.tab') ?? 0) || 0
} catch { /* ignore */ }
selectTab(Math.min(tab, tabs.length - 1))
togglePanel(panelOpen)
toggleStats(false)
syncPlay()
syncTrim()
syncFxBar()
sync()
void loadFolder().then((d) => {
  outDir = d
  if (!d && s.saveTo === 'folder') set({ saveTo: 'downloads' })
  sync()
})

// Queued files and update news arrive once everything above is ready for them.
desktop?.ready()

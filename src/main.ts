import './style.css'
import { registerSW } from 'virtual:pwa-register'
import { ClipExport, ConversionCanceledError, Media, Thumbnails } from './media'
import type { ClipTarget } from './media'
import { Player } from './player'
import { Timeline } from './timeline'
import type { Clip, Range } from './timeline'
import { DEFAULTS, loadFileState, loadFolder, loadSettings, saveFileState, saveFolder, saveSettings } from './store'
import type { Settings } from './store'
import { clock, fmtBytes, formatFrame, formatLength, stamp, timecode } from './time'
import { createDemoVideo } from './demo'

// Updates never reload on their own: with nothing open they apply at once, otherwise the user picks when.
// An update that's put off installs by itself the next time the app is opened.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (!file && !loading.classList.contains('show')) return void updateSW(true)
    const note = h(
      'div',
      { class: 'toast glass update' },
      h('span', {}, 'A new version is ready.'),
      h('button', { class: 'btn', onclick: () => updateSW(true) }, 'Reload'),
      h('button', { class: 'btn ghost', onclick: () => note.remove() }, 'Later'),
    )
    toasts.append(note)
  },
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
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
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
  sliders: '<path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1M15 4v4M9 10v4M17 16v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  install: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z"/>',
  pause: '<path d="M6.5 4h4v16h-4zM13.5 4h4v16h-4z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="M18 6v12l-8.5-6zM6 6v12"/>',
  fwd: '<path d="M6 6v12l8.5-6zM18 6v12"/>',
  scissors: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5 20 17M8 16.5 20 7"/>',
  vol: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5m0-5-5 5"/>',
  keep: '<path d="M7 4h10v16l-5-3.5L7 20z"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  zoomIn: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.8-4.8M10.5 7.5v6M7.5 10.5h6"/>',
  zoomOut: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.8-4.8M7.5 10.5h6"/>',
  fitW: '<path d="M3 5v14M21 5v14M7 12h10M7 12l3-3M7 12l3 3M17 12l-3-3M17 12l-3 3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  playRange: '<path d="M4 5v14M20 5v14M8.5 8v8l7-4z"/>',
  clear: '<path d="M5 12h14"/>',
  gauge: '<path d="M4.5 16.5a8.5 8.5 0 1 1 15 0"/><path d="m12 13 4-4.5"/>',
}
const icon = (n: string) => `<svg viewBox="0 0 24 24">${ICON[n]}</svg>`
const LOGO = $('.hero-logo')!.innerHTML
const CLIP_COLORS = ['#5ee7ff', '#8b5cf6', '#ec4899', '#ffd166', '#6ee7a0', '#ff7a87', '#38bdf8', '#f472b6']
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8]
const THUMB_SIZES = { sm: 40, md: 54, lg: 72 } as const
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|3gp|avi|ts|mts|m2ts)$/i

// ------------------------------------------------------------------- state
const s: Settings = loadSettings()
let file: File | null = null
let media: Media | null = null
let thumbs: Thumbnails | null = null
let objectUrl = ''
let inPt: number | null = null
let outPt: number | null = null
let clips: Clip[] = []
let outDir: FileSystemDirectoryHandle | null = null

const selection = (): Range | null => {
  if (inPt == null && outPt == null) return null
  const a = inPt ?? 0
  const b = outPt ?? player.lastFrame
  return { first: Math.min(a, b), last: Math.max(a, b) }
}
const activeClip = () => {
  const r = selection()
  return r ? (clips.find((c) => c.first === r.first && c.last === r.last) ?? null) : null
}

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

const group = (title: string | Node, ...kids: (Node | null | false)[]) =>
  h('div', { class: 'group' }, typeof title === 'string' ? h('h5', {}, title) : title, ...kids)

const btn = (name: string, title: string, onclick: (e: MouseEvent) => void, cls = '') =>
  h('button', { class: `btn icon ${cls}`, title, 'aria-label': title, html: icon(name), onclick })

// ------------------------------------------------------------------- player
const video = h('video', { playsinline: true, preload: 'auto', disablepictureinpicture: true }) as HTMLVideoElement
const osd = h('div', { class: 'osd glass' })
const flashEl = h('div', { class: 'frame-flash' })
const playerEl = h('div', { class: 'player needs-media' }, video, flashEl, osd)
const player = new Player(video)
video.addEventListener('click', () => player.toggle())
video.addEventListener('dblclick', () => toggleFullscreen())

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
    get selection() {
      return selection()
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
    select: (r, preview, done) => {
      inPt = r?.first ?? null
      outPt = r?.last ?? null
      if (s.previewEdges && preview != null) player.seek(preview)
      syncSelection()
      if (done) persist()
    },
    clip: (c, open) => {
      selectClip(c)
      if (open) player.playRangeFrames(c.first, c.last, s.loop)
    },
  },
)
tl.onView = () => syncZoom()

// ------------------------------------------------------------------- topbar
const fileInput = h('input', { type: 'file', accept: 'video/*,.mkv,.mov,.m4v', hidden: true }) as HTMLInputElement
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) openFile(fileInput.files[0])
  fileInput.value = ''
})

const titleEl = h('span', { class: 'title' }, 'VidBandit')
const badgeEl = h('span', { class: 'badge' })

const clipItem = h('button', { onclick: () => exportSelection() }, h('b', {}, 'Selection'), h('span', {}))
const allItem = h('button', { onclick: () => exportAll() }, h('b', {}, 'All clips'), h('span', {}))
const stripAudio = h('input', { type: 'checkbox' }) as HTMLInputElement
stripAudio.addEventListener('change', () => set({ clipAudio: stripAudio.checked ? 'mute' : 'keep' }))
const stillItem = h('button', { onclick: () => saveStill() }, h('b', {}, 'PNG'), h('span', {}, 'Full-res still · S'))
const folderItem = h('button', { onclick: () => pickFolder() }, h('b', {}, 'Save to'), h('span', {}))
const exportMenu = h(
  'div',
  { class: 'menu glass' },
  h('h6', {}, 'Clip'),
  clipItem,
  allItem,
  h('label', { class: 'menu-toggle' }, h('span', {}, 'Strip audio'), h('span', { class: 'switch' }, stripAudio, h('i'))),
  h('hr'),
  h('h6', {}, 'Still frame'),
  stillItem,
  h('button', { onclick: () => saveStill(true) }, h('b', {}, 'Copy'), h('span', {}, 'Frame to clipboard · Shift+S')),
  h('hr'),
  folderItem,
)
syncers.push(() => {
  const audio = clipHasAudio()
  const r = selection()
  ;(clipItem.lastChild as HTMLElement).textContent = r
    ? `${formatLength(r.last - r.first + 1, player.fps)} → ${containerLabel()}${audio ? '' : ' · muted'} · E`
    : 'Select a range first · E'
  ;(allItem.lastChild as HTMLElement).textContent = clips.length ? `${clips.length} kept clip${clips.length > 1 ? 's' : ''} · Shift+E` : 'No kept clips yet'
  allItem.toggleAttribute('disabled', !clips.length)
  stripAudio.checked = !audio
  ;(stillItem.firstChild as HTMLElement).textContent = s.frameFormat.toUpperCase()
  ;(folderItem.lastChild as HTMLElement).textContent = s.saveTo === 'folder' && outDir ? `“${outDir.name}” folder` : 'Downloads · pick a folder…'
})
const exportBtn = h('button', { class: 'btn primary needs-media', html: icon('export') + '<span class="hide-sm">Export</span>' })
exportBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  exportMenu.classList.toggle('open')
  speedMenu.classList.remove('open')
})
document.addEventListener('click', (e) => {
  if (!exportMenu.contains(e.target as Node)) exportMenu.classList.remove('open')
  if (!speedMenu.contains(e.target as Node)) speedMenu.classList.remove('open')
})

const installBtn = btn('install', 'Install app', () => installPrompt?.prompt(), 'hide-sm')
installBtn.hidden = true
const statsBtn = btn('info', 'Video info (D)', () => toggleStats(), 'needs-media')
const panelBtn = btn('sliders', 'Clips & settings panel (H)', () => togglePanel(), 'needs-media')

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
    btn('help', 'Shortcuts (?)', () => help.classList.add('show'), 'hide-sm'),
    btn('full', 'Fullscreen (F)', () => toggleFullscreen(), 'hide-sm'),
    statsBtn,
    panelBtn,
    h('span', { class: 'sep needs-media' }),
    h('div', { class: 'menu-wrap needs-media' }, exportBtn, exportMenu),
  ),
)

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void document.documentElement.requestFullscreen()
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
  statsBtn.classList.toggle('on', statsOpen)
}

// ------------------------------------------------------------------- transport
const playBtn = h('button', { class: 'btn icon play', title: 'Play / pause (Space)', onclick: () => player.toggle() })
const tcCur = h('span', { class: 'cur' })
const tcDur = h('span', { class: 'dur w2' })
const tcFno = h('span', { class: 'fno w3' })
const inBtn = h('button', { class: 'btn', title: 'Set In at playhead (I) · Shift-click to go there', onclick: (e: MouseEvent) => (e.shiftKey ? goIn() : setIn()) })
const outBtn = h('button', { class: 'btn', title: 'Set Out at playhead (O) · Shift-click to go there', onclick: (e: MouseEvent) => (e.shiftKey ? goOut() : setOut()) })
const lenEl = h('span', { class: 'len' })
const clearBtn = btn('close', 'Clear selection (Esc)', () => clearSelection())
const keepBtn = btn('keep', 'Keep selection as a clip (C)', () => keepClip())
const playSelBtn = btn('playRange', 'Play selection (P)', () => playSelection(), 'w2')
const clipBtn = h('button', { class: 'btn primary', title: 'Export selection (E)', onclick: () => exportSelection() })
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
  exportMenu.classList.remove('open')
})
const zoomReadout = h('span', { class: 'zoom-readout w1', title: 'Visible span of the timeline' })

const transport = h(
  'div',
  { class: 'transport' },
  playBtn,
  btn('back', 'Previous frame (←, hold to scrub)', () => player.step(-1)),
  btn('fwd', 'Next frame (→, hold to scrub)', () => player.step(1)),
  h('div', { class: 'tc' }, tcCur, tcDur, tcFno),
  h('div', { class: 'spacer' }),
  h('div', { class: 'inout' }, inBtn, outBtn, lenEl, clearBtn),
  keepBtn,
  playSelBtn,
  clipBtn,
  h('span', { class: 'sep' }),
  btn('camera', 'Save still frame (S) · Shift+S copies it', () => saveStill()),
  h('span', { class: 'sep' }),
  muteBtn,
  h('div', { class: 'menu-wrap' }, speedBtn, speedMenu),
  h('span', { class: 'sep w3' }),
  btn('zoomOut', 'Zoom out (−)', () => tl.zoomBy(1 / 1.6), 'w2'),
  zoomReadout,
  btn('fitW', 'Fit whole video (\\)', () => tl.fit()),
  btn('zoomIn', 'Zoom in (+)', () => tl.zoomBy(1.6), 'w2'),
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
function syncSelection() {
  const r = selection()
  const time = (f: number | null, tag: string, effective: number | null) =>
    `<i>${tag}</i>${f == null ? (effective == null ? '--:--' : fmtF(effective)) : fmtF(f)}`
  inBtn.innerHTML = time(inPt, 'IN', r ? r.first : null)
  outBtn.innerHTML = time(outPt, 'OUT', r ? r.last : null)
  inBtn.classList.toggle('unset', inPt == null)
  outBtn.classList.toggle('unset', outPt == null)
  lenEl.textContent = r ? `${formatLength(r.last - r.first + 1, player.fps)} · ${r.last - r.first + 1}f` : ''
  clearBtn.hidden = !r
  const audio = clipHasAudio()
  clipBtn.innerHTML = icon('scissors') + '<span class="w2 hide-sm">Clip</span>' + (audio ? '' : '<span class="badge-mute">MUTED</span>')
  clipBtn.title = `Export selection (E)${audio ? '' : ' — without audio'}`
  keepBtn.toggleAttribute('disabled', !r)
  clipBtn.toggleAttribute('disabled', !r || !media)
  playSelBtn.toggleAttribute('disabled', !r)
  tl.invalidate()
  renderClipActive()
  sync()
}
function syncZoom() {
  zoomReadout.textContent = tl.isFitted ? 'Whole video' : formatLength(Math.round(tl.visibleFrames), player.fps).replace(' s', 's')
}
syncers.push(() => {
  muteBtn.innerHTML = icon(s.muted ? 'mute' : 'vol') + `<span class="w1 hide-sm">${s.muted ? 'Muted' : 'Sound'}</span>`
  muteBtn.classList.toggle('muted', s.muted)
  muteBtn.title = s.muted ? 'Unmute (M) — clips export without audio' : 'Mute (M) — muted clips export without audio'
  speedBtn.textContent = `${s.rate}×`
  speedMenu.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('active', +b.dataset.v! === s.rate))
  syncTime()
})

player.onFrame = () => {
  syncTime()
  if (s.follow) tl.follow(player.frame, player.playing)
  tl.invalidate()
  persist()
}
player.onPlayState = () => syncPlay()

// ------------------------------------------------------------------- panel: clips
const clipsList = h('div', { class: 'clips' })
const clipsTitle = h('h5', {}, 'Clips')
const exportAllBtn = h('button', { class: 'btn', html: icon('export') + 'Export all', onclick: () => exportAll() })
const clearClipsBtn = h('button', { class: 'h5-btn', title: 'Remove all kept clips', onclick: () => removeAllClips() }, 'Clear')
const clipsPage = h(
  'div',
  { class: 'tab-page' },
  group(
    h('h5', {}, clipsTitle, clearClipsBtn),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn', html: icon('keep') + 'Keep selection', onclick: () => keepClip() }), exportAllBtn),
    clipsList,
  ),
  group(
    'Quick keys',
    h(
      'p',
      { class: 'note' },
      'Drag on the filmstrip to select, or press ',
      h('kbd', {}, 'I'),
      ' and ',
      h('kbd', {}, 'O'),
      '. ',
      h('kbd', {}, 'E'),
      ' exports it now, ',
      h('kbd', {}, 'C'),
      ' keeps it here for later, ',
      h('kbd', {}, 'S'),
      ' saves the frame on screen.',
    ),
  ),
)

function renderClips() {
  clipsTitle.textContent = clips.length ? `Clips · ${clips.length}` : 'Clips'
  exportAllBtn.toggleAttribute('disabled', !clips.length || !media)
  clearClipsBtn.hidden = !clips.length
  if (!clips.length) {
    clipsList.replaceChildren(h('div', { class: 'empty' }, 'No clips kept yet.', h('br'), 'Select a range, then press ', h('kbd', {}, 'C'), '.'))
    return
  }
  clipsList.replaceChildren(
    ...clips.map((c) => {
      const name = h('input', { class: 'name', value: c.name, spellcheck: 'false', readonly: true }) as HTMLInputElement
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        name.readOnly = false
        name.focus()
        name.select()
      })
      const commit = () => {
        name.readOnly = true
        const v = name.value.trim()
        if (v && v !== c.name) {
          c.name = v
          persist()
          tl.invalidate()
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
      const n = c.last - c.first + 1
      const row = h(
        'div',
        { class: 'clip', 'data-id': c.id, onclick: () => selectClip(c), ondblclick: () => player.playRangeFrames(c.first, c.last, s.loop) },
        h('span', { class: 'dot', style: { background: c.color } }),
        h('div', { class: 'meta' }, name, h('div', { class: 'range' }, `${fmtF(c.first)} → ${fmtF(c.last)} · ${formatLength(n, player.fps)}`)),
        h(
          'div',
          { class: 'acts' },
          btn('play', 'Play clip', (e) => {
            e.stopPropagation()
            player.playRangeFrames(c.first, c.last, s.loop)
          }),
          btn('export', 'Export clip', (e) => {
            e.stopPropagation()
            enqueueClip(c, c.name)
          }),
          btn('trash', 'Remove clip', (e) => {
            e.stopPropagation()
            removeClip(c)
          }),
        ),
      )
      row.title = 'Click to select · double-click to play · double-click the name to rename'
      return row
    }),
  )
  renderClipActive()
}
function renderClipActive() {
  const a = activeClip()
  clipsList.querySelectorAll<HTMLElement>('.clip').forEach((el) => el.classList.toggle('active', el.dataset.id === a?.id))
}

// ------------------------------------------------------------------- panel: export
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
const qualityCtl = seg('Re-encode quality', 'quality', [['medium', 'Medium'], ['high', 'High'], ['max', 'Max']])
const frameQualityCtl = slider('Still quality', 'frameQuality', 0.5, 1, 0.01, (v) => `${Math.round(v * 100)}%`)
const modeNote = h('p', { class: 'note' })
syncers.push(() => {
  qualityCtl.style.display = s.clipMode === 'encode' ? '' : 'none'
  frameQualityCtl.style.display = s.frameFormat === 'png' ? 'none' : ''
  modeNote.textContent =
    s.clipMode === 'copy'
      ? 'Instant copies the original packets: no quality loss, done in a blink. Players start on your exact In frame (the clip carries a hidden lead-in to the previous key frame).'
      : 'Re-encode renders exactly your frames to H.264 with your GPU. Slower, but every app and upload site cuts it the same way.'
})
const exportPage = h(
  'div',
  { class: 'tab-page' },
  group(
    'Clips',
    seg('Audio', 'clipAudio', [['follow', 'Like player'], ['mute', 'Muted'], ['keep', 'Keep']]),
    seg('Mode', 'clipMode', [['copy', 'Instant'], ['encode', 'Re-encode']]),
    modeNote,
    qualityCtl,
    seg('Container', 'container', [['auto', 'Auto'], ['mp4', 'MP4'], ['mov', 'MOV'], ['webm', 'WebM']]),
  ),
  group('Stills', seg('Format', 'frameFormat', [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']]), frameQualityCtl),
  group(
    'Save to',
    folderRow,
    h(
      'p',
      { class: 'note' },
      canPickFolder
        ? 'Pick a folder once and every clip and still lands there instantly, with no download prompts.'
        : 'This browser saves to Downloads. Chrome and Edge can also write straight into a folder.',
    ),
  ),
)

// ------------------------------------------------------------------- panel: playback
const playbackPage = h(
  'div',
  { class: 'tab-page' },
  group('Sound', toggle('Mute', 'muted'), slider('Volume', 'volume', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`)),
  group(
    'Frame stepping',
    slider('Hold ←/→ to scrub at', 'scrubFps', 1, 60, 1, (v) => `${v} fps`),
    slider('Hold delay', 'holdDelay', 0, 600, 10, (v) => `${v} ms`),
    seg('Shift + ←/→', 'jump', [[0.5, '½ s'], [1, '1 s'], [2, '2 s'], [5, '5 s'], [10, '10 s']], true),
    seg('Ctrl + ←/→', 'bigJump', [[10, '10 s'], [30, '30 s'], [60, '1 min'], [300, '5 min']], true),
  ),
  group(
    'Timeline',
    seg('Wheel / vertical swipe', 'wheel', [['zoom', 'Zoom'], ['scroll', 'Scroll']], true),
    seg('Time display', 'timeFormat', [['timecode', 'Timecode'], ['clock', 'Seconds'], ['frames', 'Frames']], true),
    toggle('Thumbnails', 'thumbnails'),
    seg('Thumbnail size', 'thumbSize', [['sm', 'S'], ['md', 'M'], ['lg', 'L']]),
    toggle('Follow playhead', 'follow'),
    toggle('Snap to playhead & clips', 'snapping'),
    toggle('Show frame under dragged edge', 'previewEdges'),
  ),
  group('Playing a selection', toggle('Loop', 'loop'), toggle('Resume where I left off', 'resume')),
)

const tabs: [string, string, HTMLElement][] = [
  ['Clips', 'film', clipsPage],
  ['Export', 'export', exportPage],
  ['Playback', 'gauge', playbackPage],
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
let panelOpen = matchMedia('(min-width: 1100px)').matches
try {
  const saved = localStorage.getItem('vidbandit.panel')
  if (saved != null) panelOpen = saved === '1' && matchMedia('(min-width: 761px)').matches
} catch { /* ignore */ }
function togglePanel(force?: boolean) {
  panelOpen = force ?? !panelOpen
  panel.classList.toggle('closed', !panelOpen)
  panelBtn.classList.toggle('on', panelOpen)
  document.body.classList.toggle('panel-open', panelOpen)
  try {
    localStorage.setItem('vidbandit.panel', panelOpen ? '1' : '0')
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------- overlays
const drop = h('div', { class: 'drop' }, h('div', {}, 'Drop to open'))
const loadingMsg = h('div', { class: 'msg' })
const loadingFile = h('div', { class: 'file' })
const loading = h('div', { class: 'loading' }, h('div', { class: 'box glass' }, h('div', { class: 'spinner' }), loadingFile, loadingMsg))
const toasts = h('div', { class: 'toasts' })
const jobsEl = h('div', { class: 'jobs' })

const KEYS: [string, string][] = [
  ['Space / K', 'Play / pause'], ['← →', 'Step 1 frame (hold to scrub)'], [', .', 'Step 1 frame'], ['Shift + ← →', 'Jump (1 s)'],
  ['Ctrl + ← →', 'Big jump (10 s)'], ['↑ ↓', 'Previous / next marker'], ['J / L', 'Shuttle back / forward'], ['Home / End', 'Start / end'],
  ['I / O', 'Set In / Out'], ['Shift + I / O', 'Go to In / Out'], ['Esc', 'Clear selection'], ['P', 'Play selection'],
  ['E', 'Export selection'], ['Shift + E', 'Export all clips'], ['C / Enter', 'Keep selection as clip'], ['Del', 'Remove selected clip'],
  ['S', 'Save still frame'], ['Shift + S', 'Copy frame'], ['M', 'Mute / unmute'], ['< >', 'Slower / faster'],
  ['+ / −', 'Zoom timeline'], ['\\', 'Fit whole video'], ['Z', 'Zoom to selection'], ['0–9', 'Jump to 0–90 %'],
  ['Pinch / Ctrl+wheel', 'Zoom at cursor'], ['Swipe sideways', 'Pan timeline'], ['Drag filmstrip', 'Select range'], ['Shift + click', 'Extend selection'],
  ['Alt + drag', 'Drag without snapping'], ['F', 'Fullscreen'], ['H', 'Panel'], ['D', 'Video info'], ['Ctrl + O', 'Open video'],
]
const help = h(
  'div',
  { class: 'modal', onclick: (e: MouseEvent) => e.target === help && help.classList.remove('show') },
  h('div', { class: 'box glass', style: { width: 'min(640px, 100%)' } }, h('h3', {}, 'Keyboard shortcuts'), h('div', { class: 'keys' }, ...KEYS.map(([k, d]) => h('div', {}, h('span', {}, d), h('kbd', {}, k))))),
)

const app = $('#app')
app.append(playerEl, topbar, stats, panel, timeline, jobsEl, drop, loading, toasts, help, fileInput)

function toast(msg: string, kind: 'ok' | 'err' | '' = '', ms = 3500) {
  const t = h('div', { class: `toast glass ${kind}` }, msg)
  toasts.append(t)
  setTimeout(() => t.remove(), ms)
}

// ------------------------------------------------------------------- settings → app
function apply(patch: Partial<Settings>) {
  if ('muted' in patch || 'volume' in patch) {
    video.muted = s.muted
    video.volume = s.volume
  }
  if ('rate' in patch) player.setRate(s.rate)
  if ('wheel' in patch) tl.wheelMode = s.wheel
  if ('snapping' in patch) tl.snapping = s.snapping
  if ('thumbnails' in patch || 'thumbSize' in patch) {
    tl.showThumbs = s.thumbnails
    tl.thumbH = THUMB_SIZES[s.thumbSize]
    if ('thumbSize' in patch) makeThumbs()
    tl.relayout()
  }
  if ('timeFormat' in patch) {
    syncSelection()
    renderClips()
  }
  if ('clipAudio' in patch || 'muted' in patch) syncSelection()
  tl.invalidate()
}

function makeThumbs() {
  thumbs?.dispose()
  thumbs = null
  if (media?.info.canDecode) {
    thumbs = new Thumbnails(media, Math.round(THUMB_SIZES[s.thumbSize] * (window.devicePixelRatio || 1)))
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

async function openFile(f: File) {
  if (!f.type.startsWith('video/') && !VIDEO_EXT.test(f.name) && !f.type.startsWith('audio/')) {
    return toast(`${f.name} doesn't look like a video`, 'err')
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
    objectUrl = URL.createObjectURL(f)
    video.src = objectUrl
    const [m, played] = await Promise.all([
      Media.open(f),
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
    inPt = st?.inPt ?? null
    outPt = st?.outPt ?? null
    const resumeAt = s.resume && st?.frame ? Math.min(st.frame, player.lastFrame) : 0

    document.body.classList.add('has-media')
    $('#hero')?.classList.add('gone')
    titleEl.textContent = f.name
    titleEl.title = f.name
    const height = Math.min(video.videoWidth, video.videoHeight) || video.videoHeight
    badgeEl.textContent = [m?.info.videoCodec, height ? `${height}p` : '', `${+player.fps.toFixed(2)}`].filter(Boolean).join(' · ')
    document.title = `${f.name} — VidBandit`
    makeThumbs()
    player.seek(resumeAt)
    if (resumeAt) tl.centerOn(resumeAt)
    renderStats()
    renderClips()
    syncSelection()
    syncPlay()
    syncZoom()
    if (resumeAt) toast(`Resumed at ${fmtF(resumeAt)}`, '', 2200)
    if (!m) toast('This format can be played but not cut. Clip export and thumbnails are off.', 'err', 6000)
  } catch (e) {
    console.error(e)
    toast((e as Error).message || 'Failed to open video', 'err', 7000)
  } finally {
    loading.classList.remove('show')
  }
}

let persistTimer = 0
function persist() {
  if (!file) return
  clearTimeout(persistTimer)
  const f = file
  persistTimer = window.setTimeout(() => saveFileState(f, { frame: player.frame, inPt, outPt, clips }), 500)
}

// ------------------------------------------------------------------- selection & clips
function setIn(f = player.frame) {
  inPt = f
  if (outPt != null && outPt < f) outPt = null
  flashOsd(`In ${fmtF(f)}`)
  syncSelection()
  persist()
}
function setOut(f = player.frame) {
  outPt = f
  if (inPt != null && inPt > f) inPt = null
  flashOsd(`Out ${fmtF(f)}`)
  syncSelection()
  persist()
}
function goIn() {
  const r = selection()
  if (r) player.seek(r.first)
}
function goOut() {
  const r = selection()
  if (r) player.seek(r.last)
}
function clearSelection() {
  if (inPt == null && outPt == null) return false
  inPt = outPt = null
  syncSelection()
  persist()
  return true
}
function playSelection() {
  const r = selection()
  if (!r) return toast('Select a range first: drag on the filmstrip, or press I and O', '', 3000)
  player.playRangeFrames(r.first, r.last, s.loop)
}
function selectClip(c: Clip) {
  inPt = c.first
  outPt = c.last
  player.seek(c.first)
  if (!tl.isFitted) tl.follow(c.first, false)
  syncSelection()
  persist()
}
function keepClip() {
  const r = selection()
  if (!r) return toast('Select a range first: drag on the filmstrip, or press I and O', '', 3000)
  if (clips.some((c) => c.first === r.first && c.last === r.last)) return toast('That range is already kept', '', 2000)
  const n = clips.length ? Math.max(...clips.map((c) => +(c.name.match(/^Clip (\d+)$/)?.[1] ?? 0))) + 1 : 1
  const c: Clip = { id: crypto.randomUUID(), first: r.first, last: r.last, name: `Clip ${Math.max(n, clips.length + 1)}`, color: CLIP_COLORS[clips.length % CLIP_COLORS.length] }
  clips = [...clips, c].sort((a, b) => a.first - b.first)
  flashOsd(`Kept ${c.name}`, 'keep')
  renderClips()
  syncSelection()
  persist()
}
function removeClip(c: Clip) {
  clips = clips.filter((x) => x.id !== c.id)
  renderClips()
  syncSelection()
  persist()
}
function removeAllClips() {
  if (!clips.length) return
  const removed = clips
  clips = []
  renderClips()
  syncSelection()
  persist()
  const t = h('div', { class: 'toast glass update' }, h('span', {}, `Removed ${removed.length} clip${removed.length > 1 ? 's' : ''}`))
  t.append(
    h('button', {
      class: 'btn',
      onclick: () => {
        clips = removed
        renderClips()
        syncSelection()
        persist()
        t.remove()
      },
    }, 'Undo'),
  )
  toasts.append(t)
  setTimeout(() => t.remove(), 6000)
}

function markers() {
  const m = new Set<number>([0, player.lastFrame])
  if (inPt != null) m.add(inPt)
  if (outPt != null) m.add(outPt)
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
  flashOsd(s.muted ? 'Muted — clips export silent' : 'Sound on', s.muted ? 'mute' : 'vol')
}

// ------------------------------------------------------------------- saving files
const baseName = () => (file?.name ?? 'video').replace(/\.[^.]+$/, '')
const safe = (n: string) => n.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'clip'
const clipHasAudio = () => !!media?.audio && (s.clipAudio === 'keep' || (s.clipAudio === 'follow' && !s.muted))
const containerLabel = () => (s.container === 'auto' ? (s.clipMode === 'encode' ? 'MP4' : media?.video.codec === 'vp8' ? 'WebM' : 'MP4') : s.container.toUpperCase())

async function pickFolder() {
  exportMenu.classList.remove('open')
  const pick = (window as unknown as { showDirectoryPicker?: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker
  if (!pick) return toast('This browser saves to Downloads only. Chrome and Edge can save straight into a folder.', '', 4500)
  try {
    outDir = await pick.call(window, { id: 'vidbandit-out', mode: 'readwrite', startIn: 'videos' })
    await saveFolder(outDir)
    set({ saveTo: 'folder' })
    toast(`Clips and stills now save to “${outDir.name}”`, 'ok')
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

async function uniqueName(dir: FileSystemDirectoryHandle, name: string) {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 0; i < 500; i++) {
    const n = i ? `${stem} (${i})${ext}` : name
    try {
      await dir.getFileHandle(n)
    } catch {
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
async function currentFrameCanvas() {
  if (video.seeking) await new Promise((r) => video.addEventListener('seeked', r, { once: true }))
  const c = document.createElement('canvas')
  c.width = video.videoWidth
  c.height = video.videoHeight
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
  return c
}

async function saveStill(copy = false) {
  exportMenu.classList.remove('open')
  if (!file || !video.videoWidth) return
  const dirP = copy ? null : writableFolder()
  const frame = player.frame
  flashEl.classList.remove('go')
  void flashEl.offsetWidth
  flashEl.classList.add('go')
  try {
    const c = await currentFrameCanvas()
    if (copy) {
      const png = new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
      return toast(`Copied frame ${fmtF(frame)} · ${c.width}×${c.height}`, 'ok', 2200)
    }
    const type = `image/${s.frameFormat}`
    const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, s.frameFormat === 'png' ? undefined : s.frameQuality))
    const ext = s.frameFormat === 'jpeg' ? 'jpg' : s.frameFormat
    const name = await writeBlob(await dirP, `${safe(baseName())}_${stamp(frame, player.fps)}.${ext}`, blob)
    toast(`Saved ${name} · ${c.width}×${c.height} · ${fmtBytes(blob.size)}`, 'ok', 2600)
  } catch (e) {
    console.error(e)
    toast(`Couldn't save the frame: ${(e as Error).message}`, 'err', 5000)
  }
}

// ------------------------------------------------------------------- clip export queue
interface Job {
  range: Range
  name: string
  audio: boolean
  el: HTMLElement
  bar: HTMLElement
  pct: HTMLElement
  exp: ClipExport | null
  canceled: boolean
  dir: Promise<FileSystemDirectoryHandle | null>
}
const queue: Job[] = []
let running = false

function exportSelection() {
  exportMenu.classList.remove('open')
  const r = selection()
  if (!r) return toast('Select a range first: drag on the filmstrip, or press I and O', '', 3000)
  const c = activeClip()
  enqueueClip(r, c?.name)
}
function exportAll() {
  exportMenu.classList.remove('open')
  if (!clips.length) return toast('No kept clips yet. Select a range and press C.', '', 3000)
  const dir = writableFolder()
  for (const c of clips) enqueueClip(c, c.name, dir)
}

function enqueueClip(r: Range, label?: string, dir?: Promise<FileSystemDirectoryHandle | null>) {
  if (!file || !media) return toast('This format can be played but not cut', 'err')
  const audio = clipHasAudio()
  const stem = label ? `${safe(baseName())}_${safe(label)}` : `${safe(baseName())}_${stamp(r.first, player.fps)}-${stamp(r.last, player.fps)}`
  const name = `${stem}${!audio && media.audio ? '_muted' : ''}`
  const bar = h('i', { style: { width: '0%' } })
  const pct = h('em', {}, 'queued')
  const job: Job = { range: { ...r }, name, audio, el: null!, bar, pct, exp: null, canceled: false, dir: dir ?? writableFolder() }
  job.el = h(
    'div',
    { class: 'job glass queued' },
    h('div', { class: 'top' }, h('span', { title: name }, name), pct, btn('close', 'Cancel', () => cancelJob(job))),
    h('div', { class: 'bar' }, bar),
  )
  jobsEl.append(job.el)
  queue.push(job)
  void runQueue()
}

function cancelJob(job: Job) {
  job.canceled = true
  job.exp?.cancel()
  job.el.remove()
  const i = queue.indexOf(job)
  if (i >= 0) queue.splice(i, 1)
}

async function runQueue() {
  if (running) return
  running = true
  try {
    while (queue.length) {
      const job = queue[0]
      await runJob(job)
      queue.shift()
    }
  } finally {
    running = false
  }
}

async function runJob(job: Job) {
  if (!media || job.canceled) return
  const m = media
  job.el.classList.remove('queued')
  job.pct.textContent = '0%'
  const t0 = performance.now()
  let savedName = ''
  let dir: FileSystemDirectoryHandle | null = null
  try {
    dir = await job.dir
    const { start, end } = await m.exactRange(job.range.first, job.range.last)
    const exp = new ClipExport(m, {
      start,
      end,
      audio: job.audio,
      mode: s.clipMode,
      container: s.container,
      quality: s.quality,
      onProgress: (p) => {
        job.bar.style.width = `${Math.round(p * 100)}%`
        job.pct.textContent = `${Math.round(p * 100)}%`
      },
    })
    job.exp = exp
    const target: ClipTarget = {
      open: async (ext) => {
        if (!dir) return null
        savedName = await uniqueName(dir, `${job.name}${ext}`)
        return (await dir.getFileHandle(savedName, { create: true })).createWritable()
      },
    }
    const res = await exp.run(target)
    if (job.canceled) return
    if (res.blob) {
      savedName = `${job.name}${res.ext}`
      download(res.blob, savedName)
    }
    const ms = performance.now() - t0
    toast(`Saved ${savedName} · ${fmtBytes(res.bytes)} · ${ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`}`, 'ok', 3200)
  } catch (e) {
    // Don't leave a half-written file behind in the export folder.
    if (dir && savedName) await dir.removeEntry(savedName).catch(() => {})
    if (e instanceof ConversionCanceledError || job.canceled) return
    console.error(e)
    toast(`Export failed: ${(e as Error).message}`, 'err', 7000)
  } finally {
    job.el.remove()
  }
}

// ------------------------------------------------------------------- drag & drop, paste
let dragDepth = 0
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return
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
  const files = [...(e.dataTransfer?.files ?? [])]
  const f = files.find((x) => x.type.startsWith('video/') || VIDEO_EXT.test(x.name)) ?? files[0]
  if (f) openFile(f)
})
window.addEventListener('paste', (e) => {
  const f = [...(e.clipboardData?.files ?? [])][0]
  if (f) openFile(f)
})

// Buttons never keep focus, so Space and Enter always reach the player instead of re-clicking the last button.
document.addEventListener('mousedown', (e) => {
  if ((e.target as Element).closest('button')) e.preventDefault()
})

// ------------------------------------------------------------------- keyboard
let holdKey: string | null = null
const STEP_KEYS: Record<string, 1 | -1> = { arrowleft: -1, arrowright: 1, ',': -1, '.': 1 }

window.addEventListener('keydown', (e) => {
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
    if (help.classList.contains('show') || exportMenu.classList.contains('open') || speedMenu.classList.contains('open')) {
      help.classList.remove('show')
      exportMenu.classList.remove('open')
      speedMenu.classList.remove('open')
    } else if (!clearSelection() && statsOpen) toggleStats(false)
    return
  }
  if (!file) {
    if (k === 'o' && !mod) fileInput.click()
    return
  }
  if (mod) {
    if (k === 'arrowleft' || k === 'arrowright') player.seek(player.frame + (k === 'arrowleft' ? -1 : 1) * Math.round(s.bigJump * player.fps))
    else if (k === 'c' && !window.getSelection()?.toString()) saveStill(true)
    else if (k === 's') saveStill()
    else return
    return e.preventDefault()
  }
  if (e.altKey) return

  if (k in STEP_KEYS) {
    e.preventDefault()
    if (e.shiftKey && k.startsWith('arrow')) return player.seek(player.frame + STEP_KEYS[k] * Math.round(s.jump * player.fps))
    if (e.repeat) return
    holdKey = k
    player.startHold(STEP_KEYS[k], s.scrubFps, s.holdDelay)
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
    case 'i':
      if (e.shiftKey) goIn()
      else setIn()
      break
    case 'o':
      if (e.shiftKey) goOut()
      else setOut()
      break
    case 'p':
      playSelection()
      break
    case 'e':
      if (e.shiftKey) exportAll()
      else exportSelection()
      break
    case 'c':
    case 'enter':
      keepClip()
      break
    case 'delete':
    case 'backspace': {
      const c = activeClip()
      if (c) removeClip(c)
      else clearSelection()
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
      flashOsd(`Speed ${next}×`, 'gauge')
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
      tl.fit()
      break
    case 'z': {
      const r = selection()
      if (r) tl.zoomToRange(r)
      else tl.zoomBy(8)
      break
    }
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
document.querySelectorAll<HTMLElement>('[data-action]').forEach((el) =>
  el.addEventListener('click', async () => {
    if (el.dataset.action === 'open') fileInput.click()
    if (el.dataset.action === 'demo') {
      loadingFile.textContent = 'Demo video'
      loadingMsg.textContent = 'Rendering on your device…'
      loading.classList.add('show')
      try {
        const f = await createDemoVideo((p) => (loadingMsg.textContent = `Rendering on your device… ${Math.round(p * 100)}%`))
        await openFile(f)
      } catch (e) {
        loading.classList.remove('show')
        toast((e as Error).message, 'err', 6000)
      }
    }
  }),
)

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
    if (!params.files?.length) return
    openFile(await params.files[0].getFile())
  })
}

// ------------------------------------------------------------------- init
Object.assign(s, loadSettings())
apply(s)
let tab = 0
try {
  tab = +(localStorage.getItem('vidbandit.tab') ?? 0) || 0
} catch { /* ignore */ }
selectTab(Math.min(tab, tabs.length - 1))
togglePanel(panelOpen)
toggleStats(false)
syncPlay()
syncSelection()
sync()
void loadFolder().then((d) => {
  outDir = d
  if (!d && s.saveTo === 'folder') set({ saveTo: 'downloads' })
  sync()
})

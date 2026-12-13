import { activeAt, drawEffects } from './effects'
import type { Effect, Images } from './effects'

type Mode = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
interface Grab {
  e: Effect
  mode: Mode
  px: number
  py: number
  box: { x: number; y: number; w: number; h: number }
  moved: boolean
}

const MIN = 0.02
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

/**
 * Live preview of effects over the <video>, plus the boxes that move and resize them. The preview is drawn from the
 * video element with the same code that burns effects into exports, so what you see is what gets saved.
 */
export class FxLayer {
  readonly canvas = document.createElement('canvas')
  readonly layer = document.createElement('div')
  private ctx = this.canvas.getContext('2d')!
  private rect = { x: 0, y: 0, w: 0, h: 0 }
  private boxes = new Map<string, HTMLElement>()
  private grab: Grab | null = null
  private drawn = false
  selected: string | null = null
  onSelect: (id: string | null) => void = () => {}
  onChange: (e: Effect, done: boolean) => void = () => {}
  onContext: (e: Effect, x: number, y: number) => void = () => {}

  constructor(
    private host: HTMLElement,
    private video: HTMLVideoElement,
    private state: () => { list: Effect[]; frame: number; images: Images },
  ) {
    this.canvas.className = 'fx-canvas'
    this.layer.className = 'fx-layer'
    host.append(this.canvas, this.layer)
    new ResizeObserver(() => this.layout()).observe(host)
    video.addEventListener('loadedmetadata', () => this.layout())
    window.addEventListener('pointermove', (e) => this.drag(e))
    window.addEventListener('pointerup', () => this.release())
    window.addEventListener('pointercancel', () => this.release())
  }

  /** Lines the overlay up with the picture inside the letterboxed <video>. */
  layout() {
    const hw = this.host.clientWidth
    const hh = this.host.clientHeight
    const vw = this.video.videoWidth
    const vh = this.video.videoHeight
    if (!vw || !vh || !hw || !hh) {
      this.rect = { x: 0, y: 0, w: 0, h: 0 }
    } else {
      const s = Math.min(hw / vw, hh / vh)
      const w = vw * s
      const h = vh * s
      this.rect = { x: (hw - w) / 2, y: (hh - h) / 2, w, h }
    }
    const { x, y, w, h } = this.rect
    for (const el of [this.canvas, this.layer]) Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
    const dpr = window.devicePixelRatio || 1
    this.canvas.width = Math.max(1, Math.round(w * dpr))
    this.canvas.height = Math.max(1, Math.round(h * dpr))
    this.drawn = true
    this.render()
  }

  render() {
    const { list, frame, images } = this.state()
    const active = activeAt(list, frame)
    const { ctx, canvas, video } = this
    if (this.drawn) ctx.clearRect(0, 0, canvas.width, canvas.height)
    this.drawn = false
    if (active.length && video.readyState >= 2 && video.videoWidth) {
      drawEffects(ctx, video, video.videoWidth, video.videoHeight, canvas.width, canvas.height, active, images)
      this.drawn = true
    }
    this.syncBoxes(active)
  }

  select(id: string | null) {
    if (this.selected === id) return
    this.selected = id
    this.onSelect(id)
    this.render()
  }

  private syncBoxes(active: Effect[]) {
    const keep = new Set<string>()
    for (const e of active) {
      keep.add(e.id)
      let el = this.boxes.get(e.id)
      if (!el) {
        el = this.makeBox(e)
        this.boxes.set(e.id, el)
        this.layer.append(el)
      }
      el.className = `fx-box ${e.kind}${e.id === this.selected ? ' sel' : ''}`
      Object.assign(el.style, { left: `${e.x * 100}%`, top: `${e.y * 100}%`, width: `${e.w * 100}%`, height: `${e.h * 100}%` })
      el.style.borderRadius = e.kind === 'blur' && e.shape === 'ellipse' ? '50%' : ''
    }
    for (const [id, el] of this.boxes) {
      if (!keep.has(id)) {
        el.remove()
        this.boxes.delete(id)
      }
    }
  }

  private makeBox(e: Effect) {
    const el = document.createElement('div')
    el.dataset.id = e.id
    const modes: Mode[] = e.kind === 'image' ? ['nw', 'ne', 'se', 'sw'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
    for (const m of modes) {
      const g = document.createElement('i')
      g.dataset.h = m
      el.append(g)
    }
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return
      ev.stopPropagation()
      ev.preventDefault()
      const cur = this.state().list.find((x) => x.id === e.id)
      if (!cur) return
      this.select(cur.id)
      const mode = ((ev.target as HTMLElement).dataset.h as Mode) || 'move'
      this.grab = { e: cur, mode, px: ev.clientX, py: ev.clientY, box: { x: cur.x, y: cur.y, w: cur.w, h: cur.h }, moved: false }
      document.body.classList.add('fx-dragging')
    })
    el.addEventListener('click', (ev) => ev.stopPropagation())
    el.addEventListener('dblclick', (ev) => ev.stopPropagation())
    el.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      const cur = this.state().list.find((x) => x.id === e.id)
      if (!cur) return
      this.select(cur.id)
      this.onContext(cur, ev.clientX, ev.clientY)
    })
    return el
  }

  private drag(ev: PointerEvent) {
    const g = this.grab
    if (!g || !this.rect.w) return
    const dx = (ev.clientX - g.px) / this.rect.w
    const dy = (ev.clientY - g.py) / this.rect.h
    if (!g.moved && Math.abs(ev.clientX - g.px) + Math.abs(ev.clientY - g.py) < 2) return
    g.moved = true
    const b = g.box
    const e = g.e
    if (g.mode === 'move') {
      e.x = clamp(b.x + dx, 0, 1 - b.w)
      e.y = clamp(b.y + dy, 0, 1 - b.h)
    } else {
      let l = b.x
      let t = b.y
      let r = b.x + b.w
      let btm = b.y + b.h
      if (g.mode.includes('w')) l = clamp(b.x + dx, 0, r - MIN)
      if (g.mode.includes('e')) r = clamp(b.x + b.w + dx, l + MIN, 1)
      if (g.mode.includes('n')) t = clamp(b.y + dy, 0, btm - MIN)
      if (g.mode.includes('s')) btm = clamp(b.y + b.h + dy, t + MIN, 1)
      if (e.kind === 'image') {
        // Images keep their shape: size follows the horizontal drag, anchored at the opposite corner.
        const aspect = b.w / b.h
        let w = r - l
        let h = w / aspect
        const maxH = g.mode.includes('n') ? b.y + b.h : 1 - b.y
        if (h > maxH) {
          h = maxH
          w = h * aspect
        }
        if (g.mode.includes('w')) l = b.x + b.w - w
        r = l + w
        if (g.mode.includes('n')) t = b.y + b.h - h
        btm = t + h
      }
      e.x = l
      e.y = t
      e.w = r - l
      e.h = btm - t
    }
    this.render()
    this.onChange(e, false)
  }

  private release() {
    const g = this.grab
    if (!g) return
    this.grab = null
    document.body.classList.remove('fx-dragging')
    if (g.moved) this.onChange(g.e, true)
  }
}

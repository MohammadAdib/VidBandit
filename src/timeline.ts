import type { Thumbnails } from './media'

/** Inclusive frame range. */
export interface Range {
  first: number
  last: number
}
export interface Clip extends Range {
  id: string
  name: string
  color: string
}

export interface TimelineSource {
  fps: number
  frames: number
  frame: number
  selection: Range | null
  clips: Clip[]
  thumbs: Thumbnails | null
  keyInterval: number | null
  label(frame: number, fine: boolean): string
}

export interface TimelineEvents {
  /** Playhead moved by the user (ruler scrub, click, overview). */
  seek(frame: number): void
  /** Selection changed by dragging; `preview` is the frame under the moving edge. */
  select(range: Range | null, preview: number | null, done: boolean): void
  clip(clip: Clip, open: boolean): void
}

// Layout, in CSS pixels
const OV_H = 10
const RULER_Y = 18
const RULER_H = 22
const THUMB_Y = RULER_Y + RULER_H
const CLIP_GAP = 4
const EDGE_HIT = 7
const SNAP_PX = 8
const MAX_PX_PER_FRAME = 220

const MONO = "11px ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace"
const ACCENT = '#5ee7ff'

type Drag =
  | { kind: 'ov'; offset: number }
  | { kind: 'ovscrub' }
  | { kind: 'scrub' }
  | { kind: 'pending'; x: number; b0: number; inside: boolean }
  | { kind: 'range'; fixed: number; last: number }
  | { kind: 'close' }
  | { kind: 'none' }

/** A zoom in flight: `pps` is the target zoom; the time `t` glides to screen position `x` as it zooms. */
interface ZoomAnim {
  pps: number
  t: number
  x: number
  tau: number
}

export class Timeline {
  readonly canvas = document.createElement('canvas')
  private ctx = this.canvas.getContext('2d')!
  private w = 0
  private h = 0
  private dpr = 1
  /** Seconds (relative to the first frame) at the left edge. */
  private viewStart = 0
  /** Pixels per second. */
  private pps = 1
  private fitted = true
  private raf = 0
  private hoverX: number | null = null
  private drag: Drag | null = null
  private dragX = 0
  private autoRaf = 0
  private req = { per: 0, exact: false, k0: 0, k1: -1 }
  private anim: ZoomAnim | null = null
  private animRaf = 0
  private animLast = 0
  private hoverClose = false
  private touches = new Map<number, { x: number; y: number }>()
  private pinch: { d: number; mid: number } | null = null
  thumbH = 54
  clipH = 18

  snapping = true
  showThumbs = true
  onView: () => void = () => {}

  constructor(private src: TimelineSource, private on: TimelineEvents) {
    const c = this.canvas
    c.className = 'tl-canvas'
    c.addEventListener('pointerdown', (e) => this.down(e))
    c.addEventListener('pointermove', (e) => this.move(e))
    c.addEventListener('pointerup', (e) => this.up(e))
    c.addEventListener('pointercancel', (e) => this.up(e))
    c.addEventListener('pointerleave', () => {
      if (!this.drag) {
        this.hoverX = null
        this.invalidate()
      }
    })
    c.addEventListener('dblclick', (e) => this.dbl(e))
    c.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
    new ResizeObserver(() => this.resize()).observe(c)
  }

  // ----------------------------------------------------------------- geometry
  private get length() {
    return this.src.frames / this.src.fps
  }
  private get stripH() {
    return this.showThumbs ? this.thumbH : 26
  }
  /** The clips lane only exists once a clip has been kept. */
  private get lane() {
    return this.src.clips.length > 0
  }
  private get clipY() {
    return THUMB_Y + this.stripH + CLIP_GAP
  }
  /** Bottom of everything the selection and playhead span. */
  private get bottom() {
    return this.lane ? this.clipY + this.clipH : THUMB_Y + this.stripH
  }
  get height() {
    return this.bottom + 4
  }
  private get minPps() {
    return this.w / Math.max(1e-6, this.length)
  }
  private get maxPps() {
    return Math.max(this.minPps, this.src.fps * MAX_PX_PER_FRAME)
  }
  private get visible() {
    return this.w / this.pps
  }
  private xOf(frame: number) {
    return (frame / this.src.fps - this.viewStart) * this.pps
  }
  private frameAtX(x: number) {
    const f = Math.floor((this.viewStart + x / this.pps) * this.src.fps)
    return Math.max(0, Math.min(this.src.frames - 1, f))
  }
  /** Nearest frame boundary (0..frames) to x. */
  private boundaryAtX(x: number) {
    const b = Math.round((this.viewStart + x / this.pps) * this.src.fps)
    return Math.max(0, Math.min(this.src.frames, b))
  }
  private ovX(frame: number) {
    return (frame / Math.max(1, this.src.frames)) * this.w
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const wasFitted = this.fitted
    this.w = Math.max(1, r.width)
    this.h = this.height
    this.dpr = dpr
    this.canvas.style.height = `${this.h}px`
    this.canvas.width = Math.round(this.w * dpr)
    this.canvas.height = Math.round(this.h * dpr)
    if (wasFitted) this.fit()
    else this.clampView()
    this.req.per = 0
    this.draw()
  }

  relayout() {
    this.resize()
  }

  reset() {
    this.req.per = 0
    this.stopAnim()
    this.fit()
  }

  // ----------------------------------------------------------------- view
  private clampView() {
    this.pps = Math.max(this.minPps, Math.min(this.maxPps, this.pps))
    const maxStart = Math.max(0, this.length - this.visible)
    this.viewStart = Math.max(0, Math.min(maxStart, this.viewStart))
    this.fitted = this.pps <= this.minPps * 1.0001
  }

  /** Shows the whole video; `animate` glides there instead of jumping. */
  fit(animate = false) {
    if (animate && this.src.frames) {
      const a = this.playheadAnchor()
      return this.animateTo(this.minPps, a.t, a.x, 90)
    }
    this.stopAnim()
    this.pps = this.minPps
    this.viewStart = 0
    this.fitted = true
    this.changed()
  }

  /**
   * Smoothly zooms by `factor`. The playhead stays put on screen (or glides to the centre if it was off screen);
   * pass `mouseX` to hold the time under the pointer instead. `tau` is the easing time constant in ms.
   */
  zoomBy(factor: number, mouseX?: number, tau = 90) {
    if (!this.src.frames) return
    const base = this.anim ? this.anim.pps : this.pps
    const a = mouseX == null ? this.playheadAnchor() : { t: this.viewStart + mouseX / this.pps, x: mouseX }
    this.animateTo(base * factor, a.t, a.x, tau)
  }

  zoomToRange(r: Range) {
    const len = (r.last - r.first + 1) / this.src.fps
    const t = (r.first + r.last + 1) / 2 / this.src.fps
    this.animateTo((this.w * 0.8) / Math.max(len, 1 / this.src.fps), t, this.w / 2, 90)
  }

  /** Where zooming pivots by default: the playhead, kept where it is on screen, or brought to the centre. */
  private playheadAnchor() {
    const t = this.src.frame / this.src.fps
    if (this.anim && Math.abs(this.anim.t - t) < 1e-9) return { t, x: this.anim.x }
    const x = (t - this.viewStart) * this.pps
    return { t, x: x >= 0 && x <= this.w ? x : this.w / 2 }
  }

  private animateTo(pps: number, t: number, x: number, tau: number) {
    this.anim = { pps: Math.max(this.minPps, Math.min(this.maxPps, pps)), t, x, tau }
    if (!this.animRaf) {
      this.animLast = performance.now()
      this.animRaf = requestAnimationFrame(this.animTick)
    }
  }

  private animTick = (now: number) => {
    this.animRaf = 0
    if (!this.anim) return
    const dt = Math.max(1, Math.min(50, now - this.animLast))
    this.animLast = now
    this.stepAnim(1 - Math.exp(-dt / this.anim.tau))
    // Paint in this same frame rather than queueing another one behind it.
    if (this.raf) {
      cancelAnimationFrame(this.raf)
      this.draw()
    }
    if (this.anim) this.animRaf = requestAnimationFrame(this.animTick)
  }

  /** Eases zoom (in log space) and the anchor's screen position toward the target by fraction `k`. */
  private stepAnim(k: number) {
    const a = this.anim
    if (!a) return
    const p0 = this.pps
    const s0 = this.viewStart
    const curX = (a.t - s0) * p0
    const pps = Math.abs(Math.log(a.pps / p0)) < 0.002 ? a.pps : p0 * (a.pps / p0) ** k
    const x = Math.abs(a.x - curX) < 0.5 ? a.x : curX + (a.x - curX) * k
    this.pps = pps
    this.viewStart = a.t - x / pps
    this.clampView()
    // Done once the zoom has landed and the anchor has arrived (or can't move further because of an edge).
    if (this.pps === a.pps && (x === a.x || Math.abs(this.viewStart - s0) * this.pps < 0.05)) this.anim = null
    this.changed()
  }

  private stopAnim() {
    this.anim = null
    cancelAnimationFrame(this.animRaf)
    this.animRaf = 0
  }

  /** Brings a frame into view: `page` jumps a screen ahead (playback), otherwise scrolls just enough. */
  follow(frame: number, page: boolean) {
    if (this.fitted || this.drag || this.anim) return
    const t = frame / this.src.fps
    const margin = this.visible * 0.08
    if (t >= this.viewStart + margin && t <= this.viewStart + this.visible - margin) return
    if (page) this.viewStart = t - margin
    else if (t < this.viewStart + margin) this.viewStart = t - margin
    else this.viewStart = t - this.visible + margin
    this.clampView()
    this.changed()
  }

  centerOn(frame: number) {
    this.stopAnim()
    this.viewStart = frame / this.src.fps - this.visible / 2
    this.clampView()
    this.changed()
  }

  get pxPerFrame() {
    return this.pps / this.src.fps
  }
  /** Frames that fit across the timeline at the current zoom. */
  get visibleFrames() {
    return this.visible * this.src.fps
  }
  get isFitted() {
    return this.fitted
  }

  private changed() {
    this.onView()
    this.invalidate()
  }

  invalidate() {
    if (!this.raf) this.raf = requestAnimationFrame(() => this.draw())
  }

  // ----------------------------------------------------------------- input
  private zone(y: number): 'ov' | 'ruler' | 'thumbs' | 'clips' {
    if (y < RULER_Y - 2) return 'ov'
    if (y < THUMB_Y) return 'ruler'
    if (!this.lane || y < this.clipY - CLIP_GAP / 2) return 'thumbs'
    return 'clips'
  }

  private selEdges() {
    const s = this.src.selection
    if (!s) return null
    return { a: this.xOf(s.first), b: this.xOf(s.last + 1) }
  }

  /** The × that clears the selection: top-right of its visible part, when there's room for it. */
  private closeBtn() {
    const e = this.selEdges()
    if (!e) return null
    const a = Math.max(0, e.a)
    const b = Math.min(this.w, e.b)
    if (b - a < 44) return null
    return { x: b - 17, y: THUMB_Y + 12, r: 9 }
  }
  private overClose(x: number, y: number) {
    const c = this.closeBtn()
    return !!c && Math.hypot(x - c.x, y - c.y) <= c.r + 3
  }

  private clipAt(x: number): Clip | null {
    const f = this.frameAtX(x)
    const tol = 3 / this.pxPerFrame
    return this.src.clips.find((c) => f >= c.first - tol && f <= c.last + tol) ?? null
  }

  private snap(b: number, x: number, altKey: boolean) {
    if (!this.snapping || altKey) return b
    const s = this.src
    const cands = [0, s.frames, s.frame, s.frame + 1]
    for (const c of s.clips) cands.push(c.first, c.last + 1)
    let best = b
    let bestD = SNAP_PX
    for (const c of cands) {
      const d = Math.abs(this.xOf(c) - x)
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    return best
  }

  private pos(e: PointerEvent | MouseEvent | WheelEvent) {
    const r = this.canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  /** Two fingers on a touch screen: pinch to zoom, slide to pan. Returns true while a pinch owns the gesture. */
  private touch(e: PointerEvent, phase: 'down' | 'move' | 'up') {
    if (e.pointerType !== 'touch') return false
    if (phase === 'up') {
      this.touches.delete(e.pointerId)
      if (this.touches.size < 2) this.pinch = null
      return false
    }
    if (phase === 'move' && !this.touches.has(e.pointerId)) return false
    this.touches.set(e.pointerId, this.pos(e))
    if (this.touches.size !== 2) return !!this.pinch
    const [a, b] = [...this.touches.values()]
    const d = Math.max(10, Math.abs(a.x - b.x))
    const mid = (a.x + b.x) / 2
    if (!this.pinch) {
      this.drag = null
      this.stopAuto()
    } else {
      // Fingers map straight onto the view: no easing, or it would lag behind them.
      this.stopAnim()
      const t = this.viewStart + this.pinch.mid / this.pps
      this.pps = Math.max(this.minPps, Math.min(this.maxPps, (this.pps * d) / this.pinch.d))
      this.viewStart = t - mid / this.pps
      this.clampView()
      this.changed()
    }
    this.pinch = { d, mid }
    return true
  }

  private down(e: PointerEvent) {
    if (this.touch(e, 'down')) return
    if (e.button !== 0 || !this.src.frames) return
    const { x, y } = this.pos(e)
    this.canvas.setPointerCapture(e.pointerId)
    this.dragX = x
    this.hoverX = null
    this.stopAnim()
    const zone = this.zone(y)
    if (zone === 'ov') {
      const a = (this.viewStart / this.length) * this.w
      const b = ((this.viewStart + this.visible) / this.length) * this.w
      if (x >= a - 4 && x <= b + 4 && !this.fitted) {
        this.drag = { kind: 'ov', offset: x - a }
      } else {
        this.drag = { kind: 'ovscrub' }
        this.dragMove(x)
      }
      return
    }
    if (zone === 'ruler') {
      this.drag = { kind: 'scrub' }
      this.on.seek(this.frameAtX(x))
      this.startAuto()
      return
    }
    if (this.overClose(x, y)) {
      this.drag = { kind: 'close' }
      return
    }
    const sel = this.src.selection
    const edges = this.selEdges()
    if (sel && edges) {
      const da = Math.abs(x - edges.a)
      const db = Math.abs(x - edges.b)
      if (Math.min(da, db) <= EDGE_HIT) {
        // Grab the nearer edge; the other edge stays put.
        this.drag = da < db ? { kind: 'range', fixed: sel.last + 1, last: sel.first } : { kind: 'range', fixed: sel.first, last: sel.last + 1 }
        this.startAuto()
        return
      }
    }
    if (e.shiftKey) {
      const b = this.snap(this.boundaryAtX(x), x, e.altKey)
      const fixed = sel ? (Math.abs(b - sel.first) < Math.abs(b - (sel.last + 1)) ? sel.last + 1 : sel.first) : this.src.frame
      this.drag = { kind: 'range', fixed, last: b }
      this.applyRange(b, false)
      this.startAuto()
      return
    }
    if (zone === 'clips') {
      const c = this.clipAt(x)
      if (c) {
        this.on.clip(c, false)
        this.drag = { kind: 'none' }
        return
      }
    }
    const f = this.frameAtX(x)
    const inside = !!sel && f >= sel.first && f <= sel.last
    this.drag = { kind: 'pending', x, b0: this.snap(this.boundaryAtX(x), x, e.altKey), inside }
  }

  private move(e: PointerEvent) {
    if (this.touch(e, 'move')) return
    const { x, y } = this.pos(e)
    this.dragX = x
    const d = this.drag
    if (!d) {
      this.hoverClose = this.overClose(x, y)
      this.hoverX = y >= RULER_Y - 2 && !this.hoverClose ? x : null
      this.updateCursor(x, y)
      this.invalidate()
      return
    }
    this.dragMove(x, e.altKey)
  }

  private dragMove(x: number, altKey = false) {
    const d = this.drag
    if (!d) return
    if (d.kind === 'ov') {
      this.viewStart = ((x - d.offset) / this.w) * this.length
      this.clampView()
      this.changed()
    } else if (d.kind === 'ovscrub') {
      const f = Math.max(0, Math.min(this.src.frames - 1, Math.floor((x / this.w) * this.src.frames)))
      this.on.seek(f)
      if (!this.fitted) this.centerOn(f)
    } else if (d.kind === 'scrub') {
      this.on.seek(this.frameAtX(x))
    } else if (d.kind === 'pending') {
      if (Math.abs(x - d.x) > 4) {
        this.drag = { kind: 'range', fixed: d.b0, last: d.b0 }
        this.startAuto()
        this.dragMove(x, altKey)
      }
    } else if (d.kind === 'range') {
      const b = this.snap(this.boundaryAtX(x), x, altKey)
      d.last = b
      this.applyRange(b, false)
    }
  }

  private applyRange(moving: number, done: boolean) {
    const d = this.drag
    if (!d || d.kind !== 'range') return
    let a = d.fixed
    let b = moving
    if (a === b) b = a + (this.boundaryAtX(this.dragX) >= a ? 1 : -1)
    if (b < 0) b = 1
    const first = Math.max(0, Math.min(a, b))
    const last = Math.min(this.src.frames - 1, Math.max(a, b) - 1)
    const preview = b > a ? last : first
    this.on.select({ first, last }, preview, done)
  }

  private up(e: PointerEvent) {
    const pinching = !!this.pinch
    this.touch(e, 'up')
    if (pinching) {
      this.drag = null
      return
    }
    const d = this.drag
    this.drag = null
    this.stopAuto()
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId)
    if (!d) return
    const { x, y } = this.pos(e)
    if (d.kind === 'close') {
      if (this.overClose(x, y)) this.on.select(null, null, true)
    } else if (d.kind === 'pending') {
      // A plain click outside the selection lets go of it, like clicking off a text selection.
      if (!d.inside && this.src.selection) this.on.select(null, null, true)
      this.on.seek(this.frameAtX(x))
    } else if (d.kind === 'range') {
      this.drag = d
      this.applyRange(d.last, true)
      this.drag = null
    }
    this.invalidate()
  }

  private dbl(e: MouseEvent) {
    const { x, y } = this.pos(e)
    if (this.zone(y) === 'clips') {
      const c = this.clipAt(x)
      if (c) this.on.clip(c, true)
    }
  }

  private updateCursor(x: number, y: number) {
    const zone = this.zone(y)
    let cur = 'default'
    if (zone === 'ov') cur = this.fitted ? 'pointer' : 'grab'
    else if (zone === 'ruler') cur = 'col-resize'
    else if (this.overClose(x, y)) cur = 'pointer'
    else {
      const edges = this.selEdges()
      if (edges && Math.min(Math.abs(x - edges.a), Math.abs(x - edges.b)) <= EDGE_HIT) cur = 'ew-resize'
      else if (zone === 'clips' && this.clipAt(x)) cur = 'pointer'
      else cur = 'crosshair'
    }
    this.canvas.style.cursor = cur
  }

  /** While dragging near an edge, keep the view moving so long selections need no wheel. */
  private startAuto() {
    if (this.autoRaf) return
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(50, now - last)
      last = now
      const x = this.dragX
      const zoneW = 36
      let v = 0
      if (x < zoneW) v = -(zoneW - x) / zoneW
      else if (x > this.w - zoneW) v = (x - (this.w - zoneW)) / zoneW
      if (v && !this.fitted) {
        this.viewStart += v * Math.min(2.5, Math.abs(v) * 2.5) * this.visible * (dt / 1000)
        this.clampView()
        this.changed()
        this.dragMove(Math.max(0, Math.min(this.w, x)))
      }
      this.autoRaf = requestAnimationFrame(tick)
    }
    this.autoRaf = requestAnimationFrame(tick)
  }
  private stopAuto() {
    cancelAnimationFrame(this.autoRaf)
    this.autoRaf = 0
  }

  /**
   * Wheel, vertical swipe and pinch zoom around the playhead; with Shift they zoom around the pointer.
   * Sideways swipes (or Alt + wheel) pan.
   */
  private wheel(e: WheelEvent) {
    e.preventDefault()
    if (!this.src.frames) return
    const { x } = this.pos(e)
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.w : 1
    const dx = e.deltaX * unit
    const dy = e.deltaY * unit
    const pinch = e.ctrlKey || e.metaKey // trackpad pinch arrives as ctrl+wheel
    if (e.altKey || (!pinch && !e.shiftKey && Math.abs(dx) > Math.abs(dy))) {
      const s = (Math.abs(dx) > Math.abs(dy) ? dx : dy) / this.pps
      this.viewStart += s
      if (this.anim) this.anim.t += s
      this.clampView()
      return this.changed()
    }
    // Windows turns Shift + wheel into a sideways delta, so take whichever axis moved.
    const d = Math.abs(dy) >= Math.abs(dx) ? dy : dx
    if (!d) return
    // A mouse wheel moves in big notches: give each one a fixed step and ease into it. Trackpads send a stream of
    // small deltas: follow them closely.
    const notch = !pinch && Math.abs(d) >= 50
    const factor = notch ? Math.exp(-Math.sign(d) * 0.5) : Math.exp(-Math.max(-50, Math.min(50, d)) * 0.01)
    this.zoomBy(factor, e.shiftKey ? x : undefined, notch ? 80 : 35)
  }

  // ----------------------------------------------------------------- drawing
  private draw() {
    this.raf = 0
    const { ctx, w, dpr } = this
    const h = this.height
    if (h !== this.h) {
      this.h = h
      this.canvas.style.height = `${h}px`
      this.canvas.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const s = this.src
    if (!s.frames) return
    this.drawOverview()
    this.drawRuler()
    this.drawThumbs()
    if (this.lane) this.drawClips()
    this.drawSelection()
    this.drawPlayhead()
    this.drawHover()
  }

  private rr(x: number, y: number, w: number, h: number, r: number) {
    const c = this.ctx
    r = Math.max(0, Math.min(r, w / 2, h / 2))
    c.beginPath()
    c.roundRect(x, y, w, h, r)
  }

  private drawOverview() {
    const { ctx, w } = this
    const s = this.src
    this.rr(0, 0, w, OV_H, OV_H / 2)
    ctx.fillStyle = 'rgba(255,255,255,.06)'
    ctx.fill()
    for (const c of s.clips) {
      ctx.fillStyle = c.color
      ctx.globalAlpha = 0.75
      ctx.fillRect(this.ovX(c.first), 2, Math.max(2, this.ovX(c.last + 1) - this.ovX(c.first)), OV_H - 4)
    }
    ctx.globalAlpha = 1
    if (s.selection) {
      ctx.fillStyle = ACCENT
      ctx.fillRect(this.ovX(s.selection.first), 1, Math.max(2, this.ovX(s.selection.last + 1) - this.ovX(s.selection.first)), OV_H - 2)
    }
    if (!this.fitted) {
      const a = (this.viewStart / this.length) * w
      const bw = Math.max(6, (this.visible / this.length) * w)
      this.rr(a, 0, bw, OV_H, 4)
      ctx.fillStyle = 'rgba(255,255,255,.14)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,.55)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    const px = this.ovX(s.frame)
    ctx.fillStyle = '#fff'
    ctx.fillRect(Math.round(px) - 1, 0, 2, OV_H)
  }

  private drawRuler() {
    const { ctx, w } = this
    const s = this.src
    ctx.fillStyle = 'rgba(255,255,255,.035)'
    ctx.fillRect(0, RULER_Y, w, RULER_H)

    const pxf = this.pxPerFrame
    // Major step: the smallest "nice" interval whose labels have room.
    const frameSteps = [1, 2, 5, 10, 15].map((n) => n / s.fps).filter((v) => v < 1)
    const secSteps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800]
    const steps = [...frameSteps, ...secSteps]
    const minLabel = 92
    const major = steps.find((st) => st * this.pps >= minLabel) ?? steps[steps.length - 1]
    let minor = major
    for (const div of [10, 5, 4, 2]) {
      const m = major / div
      if (m * this.pps >= 7 && (major >= 1 || (m * s.fps) % 1 < 1e-6)) {
        minor = m
        break
      }
    }
    if (major < 1 && pxf >= 7) minor = 1 / s.fps

    const t0 = this.viewStart
    const t1 = this.viewStart + this.visible
    ctx.strokeStyle = 'rgba(255,255,255,.16)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const x = Math.round((t - t0) * this.pps) + 0.5
      ctx.moveTo(x, RULER_Y + RULER_H - 5)
      ctx.lineTo(x, RULER_Y + RULER_H)
    }
    ctx.stroke()

    ctx.font = MONO
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.strokeStyle = 'rgba(255,255,255,.4)'
    ctx.beginPath()
    const fine = major < 1
    for (let i = Math.floor(t0 / major); i * major <= t1; i++) {
      const t = i * major
      const x = Math.round((t - t0) * this.pps) + 0.5
      ctx.moveTo(x, RULER_Y + 4)
      ctx.lineTo(x, RULER_Y + RULER_H)
      const f = Math.round(t * s.fps)
      if (f > s.frames) continue
      ctx.fillStyle = 'rgba(232,235,242,.62)'
      ctx.fillText(s.label(f, fine), x + 4, RULER_Y + RULER_H / 2 - 2)
    }
    ctx.stroke()
  }

  private drawThumbs() {
    const { ctx, w } = this
    const s = this.src
    const y = THUMB_Y
    const th = this.stripH
    ctx.fillStyle = 'rgba(0,0,0,.35)'
    ctx.fillRect(0, y, w, th)
    const pxf = this.pxPerFrame
    const thumbs = this.showThumbs ? s.thumbs : null

    if (thumbs) {
      const tw = thumbs.width / this.dpr
      // Frames per slot: a power of two, so zooming re-uses cached thumbnails. Slots end up 0.7–1.4× a thumbnail
      // wide; each shows its own frame once (side-cropped or centred), never a repeated image.
      const per = Math.max(1, 2 ** Math.round(Math.log2(Math.max(1e-9, tw / pxf))))
      const k0 = Math.floor(this.frameAtX(0) / per)
      const k1 = Math.floor(this.frameAtX(w) / per)
      const exact = !s.keyInterval || per / s.fps < s.keyInterval * 0.9
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, y, w, th)
      ctx.clip()
      for (let k = k0; k <= k1; k++) {
        const f = k * per
        if (f >= s.frames) break
        const x0 = this.xOf(f)
        const x1 = this.xOf(Math.min(s.frames, f + per))
        // Until its own frame is decoded, a slot borrows the nearest coarser one, so zooming never flashes empty.
        let img = thumbs.get(f)
        for (let st = per * 2; !img && st <= per * 4096; st *= 2) img = thumbs.get(Math.floor(f / st) * st)
        if (img) {
          const sw = x1 - x0
          if (sw <= tw) {
            // Narrower than a thumbnail: crop the sides.
            const crop = ((tw - sw) / tw) * thumbs.width
            ctx.drawImage(img, crop / 2, 0, thumbs.width - crop, thumbs.height, x0, y, sw, th)
          } else {
            ctx.drawImage(img, 0, 0, thumbs.width, thumbs.height, x0 + (sw - tw) / 2, y, tw, th)
          }
        } else {
          ctx.fillStyle = 'rgba(255,255,255,.04)'
          ctx.fillRect(x0 + 1, y + 1, Math.max(0, x1 - x0 - 2), th - 2)
        }
        if (per > 1 || pxf >= tw) {
          ctx.fillStyle = 'rgba(0,0,0,.55)'
          ctx.fillRect(Math.round(x0), y, 1, th)
        }
      }
      ctx.restore()
      this.requestThumbs(thumbs, per, k0, k1, exact)
    }

    // Frame cells when zoomed right in
    if (pxf >= 10) {
      ctx.fillStyle = 'rgba(255,255,255,.07)'
      for (let f = this.frameAtX(0); f <= this.frameAtX(w) + 1; f++) ctx.fillRect(Math.round(this.xOf(f)), y, 1, th)
    }
  }

  /**
   * Asks for the visible slots plus a screen either side, but only when the view has outgrown the last request,
   * and never mid-zoom: each new request restarts the decoder, so it waits for the zoom to settle.
   */
  private requestThumbs(thumbs: Thumbnails, per: number, k0: number, k1: number, exact: boolean) {
    const r = this.req
    if (per === r.per && exact === r.exact && k0 >= r.k0 && k1 <= r.k1) return
    if (this.anim) return
    const frames = this.src.frames
    const span = k1 - k0 + 1
    const slots = (a: number, b: number) => {
      const out: number[] = []
      for (let k = Math.max(0, a); k <= b && k * per < frames; k++) out.push(k * per)
      return out
    }
    thumbs.request([slots(k0, k1), slots(k1 + 1, k1 + span), slots(k0 - span, k0 - 1)], exact)
    this.req = { per, exact, k0: k0 - span, k1: k1 + span }
  }

  private drawClips() {
    const { ctx, w } = this
    const s = this.src
    const y = this.clipY
    const h = this.clipH
    ctx.fillStyle = 'rgba(255,255,255,.03)'
    ctx.fillRect(0, y, w, h)
    ctx.font = "600 10.5px ui-sans-serif, system-ui, 'Segoe UI', sans-serif"
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    const sel = s.selection
    for (const c of s.clips) {
      const x0 = this.xOf(c.first)
      const x1 = this.xOf(c.last + 1)
      if (x1 < 0 || x0 > w) continue
      const cw = Math.max(3, x1 - x0)
      this.rr(x0, y + 1, cw, h - 2, 5)
      ctx.fillStyle = c.color
      ctx.globalAlpha = 0.85
      ctx.fill()
      ctx.globalAlpha = 1
      if (sel && sel.first === c.first && sel.last === c.last) {
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
      if (cw > 28) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(Math.max(0, x0) + 6, y, Math.min(cw, w) - 10, h)
        ctx.clip()
        ctx.fillStyle = '#0a0b10'
        ctx.fillText(c.name, Math.max(0, x0) + 6, y + h / 2 + 0.5)
        ctx.restore()
      }
    }
  }

  private drawSelection() {
    const s = this.src.selection
    if (!s) return
    const { ctx, w } = this
    const a = this.xOf(s.first)
    const b = this.xOf(s.last + 1)
    if (b < -20 || a > w + 20) return
    const top = RULER_Y
    const bottom = this.bottom
    ctx.fillStyle = 'rgba(94,231,255,.13)'
    ctx.fillRect(a, top, b - a, bottom - top)
    ctx.fillStyle = 'rgba(94,231,255,.35)'
    ctx.fillRect(a, RULER_Y + RULER_H - 3, b - a, 3)
    ctx.fillStyle = ACCENT
    ctx.fillRect(Math.round(a) - 1, top, 2, bottom - top)
    ctx.fillRect(Math.round(b) - 1, top, 2, bottom - top)
    // Grips
    const gy = THUMB_Y + this.stripH / 2 - 11
    for (const x of [a, b]) {
      this.rr(x - 4, gy, 8, 22, 4)
      ctx.fillStyle = '#fff'
      ctx.fill()
      ctx.fillStyle = 'rgba(10,11,16,.5)'
      ctx.fillRect(x - 1, gy + 6, 2, 10)
    }
    const c = this.closeBtn()
    if (c) {
      ctx.beginPath()
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2)
      ctx.fillStyle = this.hoverClose ? '#fff' : 'rgba(10,11,16,.78)'
      ctx.fill()
      ctx.strokeStyle = this.hoverClose ? '#fff' : 'rgba(94,231,255,.7)'
      ctx.lineWidth = 1
      ctx.stroke()
      const d = 3.5
      ctx.beginPath()
      ctx.moveTo(c.x - d, c.y - d)
      ctx.lineTo(c.x + d, c.y + d)
      ctx.moveTo(c.x + d, c.y - d)
      ctx.lineTo(c.x - d, c.y + d)
      ctx.strokeStyle = this.hoverClose ? '#0a0b10' : '#fff'
      ctx.lineWidth = 1.75
      ctx.lineCap = 'round'
      ctx.stroke()
      ctx.lineCap = 'butt'
    }
  }

  private drawPlayhead() {
    const { ctx } = this
    const s = this.src
    const x = this.xOf(s.frame)
    const pxf = this.pxPerFrame
    const bottom = this.bottom
    if (x < -pxf || x > this.w + 1) return
    if (pxf >= 4) {
      ctx.fillStyle = 'rgba(255,255,255,.16)'
      ctx.fillRect(x, RULER_Y, pxf, bottom - RULER_Y)
    }
    ctx.fillStyle = '#fff'
    ctx.shadowColor = 'rgba(0,0,0,.6)'
    ctx.shadowBlur = 4
    ctx.fillRect(Math.round(x) - 1, RULER_Y, 2, bottom - RULER_Y)
    ctx.shadowBlur = 0
    ctx.beginPath()
    const cx = Math.round(x)
    ctx.moveTo(cx - 6, RULER_Y)
    ctx.lineTo(cx + 6, RULER_Y)
    ctx.lineTo(cx + 6, RULER_Y + 8)
    ctx.lineTo(cx, RULER_Y + 13)
    ctx.lineTo(cx - 6, RULER_Y + 8)
    ctx.closePath()
    ctx.fill()
  }

  private drawHover() {
    if (this.hoverX == null || this.drag) return
    const { ctx } = this
    const x = this.hoverX
    const f = this.frameAtX(x)
    const fx = this.xOf(f)
    const bottom = this.bottom
    ctx.fillStyle = 'rgba(255,255,255,.35)'
    ctx.fillRect(Math.round(this.pxPerFrame >= 4 ? fx : x), RULER_Y, 1, bottom - RULER_Y)
    const text = this.src.label(f, true)
    ctx.font = MONO
    const tw = ctx.measureText(text).width + 12
    let bx = x + 8
    if (bx + tw > this.w) bx = x - 8 - tw
    this.rr(bx, RULER_Y + 1, tw, RULER_H - 2, 6)
    ctx.fillStyle = 'rgba(14,16,22,.95)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,.14)'
    ctx.stroke()
    ctx.fillStyle = '#e8ebf2'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(text, bx + 6, RULER_Y + RULER_H / 2)
  }
}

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

export type Handle = 'in' | 'out'

export interface TimelineSource {
  fps: number
  frames: number
  frame: number
  /** What gets exported: the whole video until the handles are moved. */
  trim: Range
  clips: Clip[]
  thumbs: Thumbnails | null
  keyInterval: number | null
  label(frame: number, fine: boolean): string
}

export interface ContextInfo {
  frame: number
  clip: Clip | null
  clientX: number
  clientY: number
}

export interface TimelineEvents {
  /** Playhead moved by the user (ruler scrub, click, scrollbar). */
  seek(frame: number): void
  /** Trim changed by dragging; `preview` is the frame under the moving edge. */
  trim(range: Range, preview: number | null, done: boolean): void
  /** A trim handle was picked (arrow keys then nudge it) or let go. */
  handle(which: Handle | null): void
  clip(clip: Clip, open: boolean): void
  context(info: ContextInfo): void
}

// Layout, in CSS pixels
const RULER_Y = 0
const RULER_H = 22
const THUMB_Y = RULER_Y + RULER_H
const CLIP_GAP = 4
const OV_GAP = 8
const OV_H = 10
const GRIP = 12
const SNAP_PX = 8
const MAX_PX_PER_FRAME = 220

const MONO = "11px ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace"
const ACCENT = '#5ee7ff'

type Drag =
  | { kind: 'ov'; offset: number }
  | { kind: 'ovscrub' }
  | { kind: 'scrub' }
  | { kind: 'pan'; x0: number; start0: number }
  | { kind: 'pending'; x: number; b0: number }
  | { kind: 'range'; fixed: number; last: number }
  | { kind: 'handle'; which: Handle; moved: boolean }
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
  /** Playhead when a drag began: the edge being dragged moves the playhead, so it can't be a snap target. */
  private snapFrame = 0
  private req = { per: 0, exact: false, k0: 0, k1: -1 }
  private anim: ZoomAnim | null = null
  private animRaf = 0
  private animLast = 0
  private touches = new Map<number, { x: number; y: number }>()
  private pinch: { d: number; mid: number } | null = null
  thumbH = 54
  clipH = 18
  /** The trim handle that arrow keys nudge, if one is picked. */
  activeHandle: Handle | null = null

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
    // The middle button pans; stop the browser's autoscroll from claiming it.
    c.addEventListener('mousedown', (e) => e.button === 1 && e.preventDefault())
    c.addEventListener('auxclick', (e) => e.button === 1 && e.preventDefault())
    c.addEventListener('contextmenu', (e) => this.context(e))
    new ResizeObserver(() => this.resize()).observe(c)
  }

  // ----------------------------------------------------------------- geometry
  private get length() {
    return this.src.frames / this.src.fps
  }
  private get stripH() {
    return this.showThumbs ? this.thumbH : 26
  }
  private get stripBottom() {
    return THUMB_Y + this.stripH
  }
  /** The clips lane only exists once a clip has been kept. */
  private get lane() {
    return this.src.clips.length > 0
  }
  private get clipY() {
    return this.stripBottom + CLIP_GAP
  }
  /** Bottom of everything the trim and playhead span. */
  private get bottom() {
    return this.lane ? this.clipY + this.clipH : this.stripBottom
  }
  /** The scrollbar runs along the very bottom. */
  private get ovY() {
    return this.bottom + OV_GAP
  }
  get height() {
    return this.ovY + OV_H + 2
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

  /** Glides so `r` is centred and fills `fill` of the width. */
  zoomToRange(r: Range, fill = 0.8) {
    const len = (r.last - r.first + 1) / this.src.fps
    const t = (r.first + r.last + 1) / 2 / this.src.fps
    this.animateTo((this.w * fill) / Math.max(len, 1 / this.src.fps), t, this.w / 2, 90)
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
    if (y < THUMB_Y) return 'ruler'
    if (y < this.stripBottom + (this.lane ? CLIP_GAP / 2 : OV_GAP / 2)) return 'thumbs'
    if (this.lane && y < this.bottom + OV_GAP / 2) return 'clips'
    return 'ov'
  }

  /** Where the two trim grips sit. They point inward, or outward when the trim is too short to hold both. */
  private grips() {
    const t = this.src.trim
    const a = this.xOf(t.first)
    const b = this.xOf(t.last + 1)
    const inside = b - a >= GRIP * 2 + 4
    return {
      in: inside ? { x0: a, x1: a + GRIP } : { x0: a - GRIP, x1: a },
      out: inside ? { x0: b - GRIP, x1: b } : { x0: b, x1: b + GRIP },
      a,
      b,
    }
  }

  private handleAt(x: number, y: number): Handle | null {
    if (y < THUMB_Y - 2 || y > this.stripBottom + 2) return null
    const g = this.grips()
    const hitIn = x >= g.in.x0 - 4 && x <= g.in.x1 + 4
    const hitOut = x >= g.out.x0 - 4 && x <= g.out.x1 + 4
    if (hitIn && hitOut) return Math.abs(x - (g.in.x0 + g.in.x1) / 2) <= Math.abs(x - (g.out.x0 + g.out.x1) / 2) ? 'in' : 'out'
    return hitIn ? 'in' : hitOut ? 'out' : null
  }

  /** Picks (or lets go of) the handle the arrow keys nudge. */
  setHandle(which: Handle | null) {
    if (this.activeHandle === which) return
    this.activeHandle = which
    this.on.handle(which)
    this.invalidate()
  }

  /** A clip's start or end edge in the clips lane, which picks up like a trim handle. */
  private clipEdgeAt(x: number): { clip: Clip; which: Handle } | null {
    let best: { clip: Clip; which: Handle } | null = null
    let bestD = 6
    for (const c of this.src.clips) {
      for (const [which, f] of [['in', c.first], ['out', c.last + 1]] as const) {
        const d = Math.abs(this.xOf(f) - x)
        if (d <= bestD) {
          bestD = d
          best = { clip: c, which }
        }
      }
    }
    return best
  }

  private clipAt(x: number): Clip | null {
    const f = this.frameAtX(x)
    const tol = 3 / this.pxPerFrame
    return this.src.clips.find((c) => f >= c.first - tol && f <= c.last + tol) ?? null
  }

  private snap(b: number, x: number, altKey: boolean) {
    if (!this.snapping || altKey) return b
    const s = this.src
    const cands = [0, s.frames, this.snapFrame, this.snapFrame + 1]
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
    if (!this.src.frames) return
    const { x, y } = this.pos(e)
    if (e.button === 1) {
      // Middle button: grab the timeline and slide it.
      e.preventDefault()
      this.canvas.setPointerCapture(e.pointerId)
      this.stopAnim()
      this.drag = { kind: 'pan', x0: x, start0: this.viewStart }
      this.canvas.style.cursor = 'grabbing'
      return
    }
    if (e.button !== 0) return
    this.canvas.setPointerCapture(e.pointerId)
    this.dragX = x
    this.hoverX = null
    this.stopAnim()
    this.snapFrame = this.src.frame
    const zone = this.zone(y)
    if (zone === 'ov') {
      this.setHandle(null)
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
      this.setHandle(null)
      this.drag = { kind: 'scrub' }
      this.on.seek(this.frameAtX(x))
      this.startAuto()
      return
    }
    const t = this.src.trim
    const hit = this.handleAt(x, y)
    if (hit) {
      this.setHandle(hit)
      this.drag = { kind: 'handle', which: hit, moved: false }
      this.on.seek(hit === 'in' ? t.first : t.last)
      this.startAuto()
      return
    }
    this.setHandle(null)
    if (e.shiftKey) {
      // Shift-click moves whichever end of the trim is nearer.
      const b = this.snap(this.boundaryAtX(x), x, e.altKey)
      const fixed = Math.abs(b - t.first) < Math.abs(b - (t.last + 1)) ? t.last + 1 : t.first
      this.drag = { kind: 'range', fixed, last: b }
      this.applyRange(b, false)
      this.startAuto()
      return
    }
    if (zone === 'clips') {
      // A clip's edge: select the clip, then its edge behaves exactly like a trim handle.
      const edge = this.clipEdgeAt(x)
      if (edge) {
        this.on.clip(edge.clip, false)
        this.setHandle(edge.which)
        this.drag = { kind: 'handle', which: edge.which, moved: false }
        this.on.seek(edge.which === 'in' ? edge.clip.first : edge.clip.last)
        this.startAuto()
        return
      }
      const c = this.clipAt(x)
      if (c) {
        this.on.clip(c, false)
        this.drag = { kind: 'none' }
        return
      }
    }
    this.drag = { kind: 'pending', x, b0: this.snap(this.boundaryAtX(x), x, e.altKey) }
  }

  private move(e: PointerEvent) {
    if (this.touch(e, 'move')) return
    const { x, y } = this.pos(e)
    this.dragX = x
    const d = this.drag
    if (!d) {
      this.hoverX = y < this.bottom + 2 ? x : null
      this.updateCursor(x, y)
      this.invalidate()
      return
    }
    this.dragMove(x, e.altKey)
  }

  private dragMove(x: number, altKey = false) {
    const d = this.drag
    if (!d) return
    if (d.kind === 'pan') {
      this.viewStart = d.start0 - (x - d.x0) / this.pps
      this.clampView()
      this.changed()
    } else if (d.kind === 'ov') {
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
    } else if (d.kind === 'handle') {
      const t = this.src.trim
      const b = this.snap(this.boundaryAtX(x), x, altKey)
      d.moved = true
      if (d.which === 'in') {
        const first = Math.min(b, t.last)
        this.on.trim({ first, last: t.last }, first, false)
      } else {
        const last = Math.max(t.first, Math.min(this.src.frames - 1, b - 1))
        this.on.trim({ first: t.first, last }, last, false)
      }
    }
  }

  private applyRange(moving: number, done: boolean) {
    const d = this.drag
    if (!d || d.kind !== 'range') return
    const a = d.fixed
    let b = moving
    if (a === b) b = a + (this.boundaryAtX(this.dragX) >= a ? 1 : -1)
    if (b < 0) b = 1
    const first = Math.max(0, Math.min(a, b))
    const last = Math.min(this.src.frames - 1, Math.max(a, b) - 1)
    this.on.trim({ first, last }, b > a ? last : first, done)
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
    if (d.kind === 'pending') this.on.seek(this.frameAtX(x))
    else if (d.kind === 'range') {
      this.drag = d
      this.applyRange(d.last, true)
      this.drag = null
    } else if (d.kind === 'handle' && d.moved) this.on.trim(this.src.trim, null, true)
    this.updateCursor(x, y)
    this.invalidate()
  }

  private dbl(e: MouseEvent) {
    const { x, y } = this.pos(e)
    if (this.zone(y) === 'clips') {
      const c = this.clipAt(x)
      if (c) this.on.clip(c, true)
    }
  }

  private context(e: MouseEvent) {
    e.preventDefault()
    if (!this.src.frames || this.drag) return
    const { x, y } = this.pos(e)
    const zone = this.zone(y)
    this.on.context({
      frame: zone === 'ov' ? Math.min(this.src.frames - 1, Math.floor((x / this.w) * this.src.frames)) : this.frameAtX(x),
      clip: zone === 'clips' ? this.clipAt(x) : null,
      clientX: e.clientX,
      clientY: e.clientY,
    })
  }

  private updateCursor(x: number, y: number) {
    const zone = this.zone(y)
    let cur = 'default'
    if (zone === 'ov') cur = this.fitted ? 'pointer' : 'grab'
    else if (zone === 'ruler') cur = 'col-resize'
    else if (this.handleAt(x, y) || (zone === 'clips' && this.clipEdgeAt(x))) cur = 'ew-resize'
    else if (zone === 'clips' && this.clipAt(x)) cur = 'pointer'
    else cur = 'crosshair'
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
    this.drawRuler()
    this.drawThumbs()
    if (this.lane) this.drawClips()
    this.drawTrim()
    this.drawOverview()
    this.drawPlayhead()
    this.drawHover()
  }

  private rr(x: number, y: number, w: number, h: number, r: number | number[]) {
    const c = this.ctx
    c.beginPath()
    c.roundRect(x, y, w, h, r)
  }

  private drawOverview() {
    const { ctx, w } = this
    const s = this.src
    const y = this.ovY
    this.rr(0, y, w, OV_H, OV_H / 2)
    ctx.fillStyle = 'rgba(255,255,255,.06)'
    ctx.fill()
    for (const c of s.clips) {
      ctx.fillStyle = c.color
      ctx.globalAlpha = 0.75
      ctx.fillRect(this.ovX(c.first), y + 2, Math.max(2, this.ovX(c.last + 1) - this.ovX(c.first)), OV_H - 4)
    }
    ctx.globalAlpha = 1
    const t = s.trim
    if (t.first > 0 || t.last < s.frames - 1) {
      ctx.fillStyle = 'rgba(94,231,255,.55)'
      ctx.fillRect(this.ovX(t.first), y + 1, Math.max(2, this.ovX(t.last + 1) - this.ovX(t.first)), OV_H - 2)
    }
    if (!this.fitted) {
      const a = (this.viewStart / this.length) * w
      const bw = Math.max(8, (this.visible / this.length) * w)
      this.rr(a, y, bw, OV_H, 4)
      ctx.fillStyle = 'rgba(255,255,255,.16)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,.6)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.fillStyle = '#fff'
    ctx.fillRect(Math.round(this.ovX(s.frame)) - 1, y, 2, OV_H)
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
    const sel = s.trim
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
      if (sel.first === c.first && sel.last === c.last) {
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

  /** The trim: a bright frame with a grip at each end; everything outside it is dimmed. */
  private drawTrim() {
    const { ctx, w } = this
    const s = this.src
    const t = s.trim
    const g = this.grips()
    const top = THUMB_Y
    const sb = this.stripBottom
    ctx.fillStyle = 'rgba(6,7,10,.66)'
    if (g.a > 0) ctx.fillRect(0, top, Math.min(g.a, w), sb - top)
    if (g.b < w) ctx.fillRect(Math.max(0, g.b), top, w - Math.max(0, g.b), sb - top)

    const x0 = Math.max(-GRIP, g.a)
    const x1 = Math.min(w + GRIP, g.b)
    ctx.fillStyle = ACCENT
    if (x1 > x0) {
      ctx.fillRect(x0, top, x1 - x0, 2)
      ctx.fillRect(x0, sb - 2, x1 - x0, 2)
    }
    // Faint guides up through the ruler, so the times line up.
    ctx.fillStyle = 'rgba(94,231,255,.45)'
    for (const x of [g.a, g.b]) if (x >= -1 && x <= w + 1) ctx.fillRect(Math.round(x) - 0.5, RULER_Y + 4, 1, THUMB_Y - RULER_Y - 4)

    for (const which of ['in', 'out'] as const) {
      const r = g[which]
      if (r.x1 < -2 || r.x0 > w + 2) continue
      const active = this.activeHandle === which
      // Rounded on the outside, so each grip reads as a bracket.
      const radii = which === 'in' ? [5, 0, 0, 5] : [0, 5, 5, 0]
      if (active) {
        ctx.shadowColor = 'rgba(94,231,255,.9)'
        ctx.shadowBlur = 10
      }
      this.rr(r.x0, top, GRIP, sb - top, radii)
      ctx.fillStyle = active ? '#fff' : ACCENT
      ctx.fill()
      ctx.shadowBlur = 0
      // Chevron
      const cx = (r.x0 + r.x1) / 2
      const cy = (top + sb) / 2
      const d = which === 'in' ? 1 : -1
      ctx.beginPath()
      ctx.moveTo(cx + 2 * d, cy - 5)
      ctx.lineTo(cx - 2 * d, cy)
      ctx.lineTo(cx + 2 * d, cy + 5)
      ctx.strokeStyle = '#0a0b10'
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke()
      ctx.lineCap = 'butt'
    }

    // The picked handle shows its frame, since the arrow keys are now moving it.
    if (this.activeHandle) {
      const f = this.activeHandle === 'in' ? t.first : t.last
      const x = this.activeHandle === 'in' ? g.a : g.b
      if (x >= -1 && x <= w + 1) this.bubble(x, `${this.activeHandle === 'in' ? 'Start' : 'End'} ${s.label(f, true)}`, true)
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

  private bubble(x: number, text: string, accent = false) {
    const { ctx } = this
    ctx.font = MONO
    const tw = ctx.measureText(text).width + 12
    let bx = x + 8
    if (bx + tw > this.w) bx = x - 8 - tw
    bx = Math.max(0, bx)
    this.rr(bx, RULER_Y + 1, tw, RULER_H - 2, 6)
    ctx.fillStyle = accent ? ACCENT : 'rgba(14,16,22,.95)'
    ctx.fill()
    if (!accent) {
      ctx.strokeStyle = 'rgba(255,255,255,.14)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.fillStyle = accent ? '#061016' : '#e8ebf2'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(text, bx + 6, RULER_Y + RULER_H / 2)
  }

  private drawHover() {
    if (this.hoverX == null || this.drag) return
    const { ctx } = this
    const x = this.hoverX
    const f = this.frameAtX(x)
    const fx = this.xOf(f)
    ctx.fillStyle = 'rgba(255,255,255,.35)'
    ctx.fillRect(Math.round(this.pxPerFrame >= 4 ? fx : x), RULER_Y, 1, this.bottom - RULER_Y)
    if (!this.activeHandle) this.bubble(x, this.src.label(f, true))
  }
}

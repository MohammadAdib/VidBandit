/**
 * Frame-accurate control of an HTMLVideoElement.
 *
 * Frames are addressed by index on a constant grid (start + n / fps). Seeks aim at the middle of a frame so
 * rounding in 29.97 fps timestamps can never land on a neighbour, and they coalesce: while one seek is in
 * flight only the latest target is kept, so scrubbing never builds a backlog.
 */
export class Player {
  fps = 30
  start = 0
  duration = 0
  /** The frame the UI should show as current (the seek target while seeking). */
  frame = 0
  onFrame: () => void = () => {}
  onPlayState: () => void = () => {}

  private pending: number | null = null
  private presented = -1
  private hold: { dir: number; started: number; next: number; raf: number; viaPlayback: boolean } | null = null
  private shuttleDir = 0
  private shuttleTimer = 0
  private playRange: { from: number; to: number; loop: boolean } | null = null
  /** Rate the user picked; hold-scrubbing borrows playbackRate and restores this. */
  rate = 1

  constructor(readonly el: HTMLVideoElement) {
    el.addEventListener('seeked', () => {
      if (this.pending != null) {
        const n = this.pending
        this.pending = null
        this.seekNow(n)
      } else this.onFrame()
    })
    el.addEventListener('timeupdate', () => {
      if (!el.seeking && !el.paused) this.syncFromTime()
    })
    el.addEventListener('play', () => this.onPlayState())
    el.addEventListener('pause', () => {
      this.onPlayState()
      if (!this.hold) this.syncFromTime()
    })
    el.addEventListener('ended', () => this.onPlayState())
    this.watchFrames()
  }

  get frames() {
    return Math.max(1, Math.floor((this.duration - this.start) * this.fps + 1e-6))
  }
  get lastFrame() {
    return this.frames - 1
  }
  get playing() {
    return !this.el.paused && !this.el.ended
  }
  get shuttling() {
    return this.shuttleDir !== 0
  }
  get holding() {
    return !!this.hold
  }
  timeOf(frame: number) {
    return this.start + frame / this.fps
  }
  frameAt(t: number) {
    return this.clamp(Math.floor((t - this.start) * this.fps + 1e-6))
  }
  clamp(n: number) {
    return Math.max(0, Math.min(this.lastFrame, Math.round(n)))
  }

  setup(fps: number, start: number, duration: number) {
    this.fps = fps
    this.start = start
    this.duration = duration
    this.frame = 0
    this.presented = -1
    this.pending = null
    this.playRange = null
    this.stopHold()
    this.stopShuttle()
  }

  // ----------------------------------------------------------------- seeking
  seek(frame: number) {
    const n = this.clamp(frame)
    // Jumping outside a selection that is playing ends that selection playback.
    if (this.playRange && (n < this.playRange.from || n > this.playRange.to)) this.playRange = null
    this.frame = n
    if (this.playing) {
      this.el.currentTime = this.start + (n + 0.5) / this.fps
      return this.onFrame()
    }
    if (this.el.seeking) this.pending = n
    else this.seekNow(n)
    this.onFrame()
  }

  private seekNow(n: number) {
    const t = this.start + (n + 0.5) / this.fps
    if (Math.abs(this.el.currentTime - t) < 1e-4 && this.presented === n) return this.onFrame()
    this.el.currentTime = t
  }

  step(delta: number) {
    if (this.playing) this.pause()
    this.seek(this.frame + delta)
  }

  private syncFromTime() {
    const n = this.frameAt(this.el.currentTime)
    if (n !== this.frame) {
      this.frame = n
      this.onFrame()
    }
    this.checkRange()
  }

  /** requestVideoFrameCallback reports the exact presented frame, including after seeks. */
  private watchFrames() {
    const el = this.el as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number
    }
    if (!el.requestVideoFrameCallback) return
    const tick = (_now: number, meta: { mediaTime: number }) => {
      const n = this.clamp(Math.round((meta.mediaTime - this.start) * this.fps))
      this.presented = n
      if (this.playing && !this.hold) {
        if (n !== this.frame) {
          this.frame = n
          this.onFrame()
        }
        this.checkRange()
      }
      el.requestVideoFrameCallback!(tick)
    }
    el.requestVideoFrameCallback(tick)
  }

  // ----------------------------------------------------------------- playback
  play() {
    this.stopShuttle()
    if (this.frame >= this.lastFrame) this.seek(0)
    this.el.playbackRate = this.rate
    void this.el.play().catch(() => {})
  }
  pause() {
    this.stopShuttle()
    this.playRange = null
    if (!this.el.paused) this.el.pause()
    // Land exactly on a frame so stepping continues from what is on screen.
    this.seek(this.frameAt(this.el.currentTime))
  }
  toggle() {
    if (this.playing || this.shuttling) this.pause()
    else this.play()
  }
  setRate(r: number) {
    this.rate = r
    if (!this.hold) this.el.playbackRate = r
  }

  /** Plays first..last (inclusive) once, or looping. */
  playRangeFrames(first: number, last: number, loop: boolean) {
    this.stopShuttle()
    this.playRange = { from: first, to: last, loop }
    this.seek(first)
    this.el.playbackRate = this.rate
    void this.el.play().catch(() => {})
  }
  private checkRange() {
    const r = this.playRange
    if (!r || !this.playing) return
    if (this.frame > r.to || this.frame < r.from - 1) {
      if (r.loop) this.seek(r.from)
      else {
        this.playRange = null
        this.el.pause()
        this.seek(r.to)
      }
    }
  }

  // ----------------------------------------------------------------- hold-to-scrub
  /**
   * Arrow key held: one step at once, then after `delay` ms keeps stepping at `fps` frames per second. Forward
   * holds play the video at a reduced rate (smooth, no seek cost); backward holds seek frame by frame and never
   * skip a frame, waiting for each seek to finish.
   */
  startHold(dir: number, fps: number, delay: number) {
    this.stopHold()
    this.stopShuttle()
    if (this.playing) {
      this.playRange = null
      this.el.pause()
    }
    this.seek(this.frame + dir)
    const started = performance.now()
    const h = { dir, started, next: started + delay, raf: 0, viaPlayback: false }
    this.hold = h
    const interval = 1000 / Math.max(1, fps)
    const loop = (now: number) => {
      if (this.hold !== h) return
      if (now >= h.next) {
        if (dir > 0 && !h.viaPlayback && !this.el.seeking) {
          // Forward: hand over to playback at the requested frame rate.
          h.viaPlayback = true
          this.el.muted = true
          this.el.playbackRate = Math.min(16, Math.max(0.0625, fps / this.fps))
          void this.el.play().catch(() => {})
        } else if (dir < 0 && !this.el.seeking) {
          if (this.frame <= 0) return this.stopHold()
          this.seek(this.frame - 1)
          h.next = now + interval
        }
      }
      if (h.viaPlayback) {
        const n = this.frameAt(this.el.currentTime)
        if (n !== this.frame) {
          this.frame = n
          this.onFrame()
        }
        if (this.el.ended) return this.stopHold()
      }
      h.raf = requestAnimationFrame(loop)
    }
    h.raf = requestAnimationFrame(loop)
  }

  stopHold(restoreMuted?: boolean) {
    const h = this.hold
    if (!h) return
    this.hold = null
    cancelAnimationFrame(h.raf)
    if (h.viaPlayback) {
      this.el.pause()
      this.el.playbackRate = this.rate
      if (restoreMuted !== undefined) this.el.muted = restoreMuted
      this.seek(this.frameAt(this.el.currentTime))
    }
  }

  // ----------------------------------------------------------------- J/K/L shuttle
  /** L: play forward, faster on each press. J: run backward by seeking, faster on each press. */
  shuttle(dir: 1 | -1, baseFps: number) {
    if (dir > 0) {
      if (this.shuttleDir < 0) this.stopShuttle()
      const next = this.playing ? Math.min(16, this.el.playbackRate * 2) : 1
      this.el.playbackRate = next
      void this.el.play().catch(() => {})
      return next
    }
    if (this.playing) this.el.pause()
    const speed = this.shuttleDir < 0 ? Math.min(8, -this.shuttleDir * 2) : 1
    this.stopShuttle()
    this.shuttleDir = -speed
    const interval = 1000 / (baseFps * speed)
    const tick = () => {
      if (this.shuttleDir >= 0) return
      if (this.frame <= 0) return this.stopShuttle()
      if (!this.el.seeking) this.seek(this.frame - 1)
      this.shuttleTimer = window.setTimeout(tick, interval)
    }
    tick()
    this.onPlayState()
    return -speed
  }
  stopShuttle() {
    if (!this.shuttleDir) return
    this.shuttleDir = 0
    clearTimeout(this.shuttleTimer)
    this.onPlayState()
  }
}

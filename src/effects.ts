import type { VideoSample } from 'mediabunny'
import type { Range } from './timeline'

/** A blur/pixelate box or an image overlay, placed in 0..1 frame coordinates. */
export interface Effect {
  id: string
  kind: 'blur' | 'image'
  x: number
  y: number
  w: number
  h: number
  /** Blur boxes: soft blur or big pixel blocks. */
  style: 'blur' | 'pixelate'
  shape: 'rect' | 'ellipse'
  /** 0..1 */
  strength: number
  /** Image overlays, 0..1 */
  opacity: number
  /** IndexedDB key of the overlay image. */
  image?: string
  name: string
  /** Frames it applies to (inclusive), or null for the whole video. */
  range: Range | null
}

export type Images = Map<string, ImageBitmap>

export const activeAt = (list: Effect[], frame: number) =>
  list.filter((e) => !e.range || (frame >= e.range.first && frame <= e.range.last))

/** Effects that show up anywhere inside `r`. */
export const touching = (list: Effect[], r: Range) =>
  list.filter((e) => !e.range || (e.range.first <= r.last && e.range.last >= r.first))

let filterOk: boolean | null = null
/** Canvas `filter` gives a true Gaussian blur; Safari lacks it, so there's a fallback. */
function canFilter() {
  if (filterOk == null) {
    const c = document.createElement('canvas').getContext('2d')!
    c.filter = 'blur(2px)'
    filterOk = c.filter === 'blur(2px)'
  }
  return filterOk
}

const scratch = document.createElement('canvas')

/**
 * Draws effects onto `ctx`, whose canvas shows the frame at dstW × dstH. Blur and pixelate read from `src`, the clean
 * frame at srcW × srcH (its display size), so the live overlay (src = the <video>) and exports (src = the decoded frame)
 * come out the same, just at different scales.
 */
export function drawEffects(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  list: Effect[],
  images: Images,
) {
  const k = dstW / srcW
  const side = Math.min(srcW, srcH)
  for (const e of list) {
    const sx = e.x * srcW
    const sy = e.y * srcH
    const sw = e.w * srcW
    const sh = e.h * srcH
    const dx = e.x * dstW
    const dy = e.y * dstH
    const dw = e.w * dstW
    const dh = e.h * dstH
    if (sw < 1 || sh < 1) continue
    ctx.save()
    if (e.kind === 'image') {
      const img = e.image ? images.get(e.image) : undefined
      if (img) {
        ctx.globalAlpha = e.opacity
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, dx, dy, dw, dh)
      }
      ctx.restore()
      continue
    }
    ctx.beginPath()
    if (e.shape === 'ellipse') ctx.ellipse(dx + dw / 2, dy + dh / 2, dw / 2, dh / 2, 0, 0, Math.PI * 2)
    else ctx.rect(dx, dy, dw, dh)
    ctx.clip()
    if (e.style === 'pixelate') {
      // Blocks are measured in source pixels and anchored to the box, so preview and export match.
      const block = Math.max(3, (0.012 + e.strength * 0.06) * side)
      const cw = Math.max(1, Math.round(sw / block))
      const ch = Math.max(1, Math.round(sh / block))
      const t = shrink(src, sx, sy, sw, sh, cw, ch)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(t, 0, 0, cw, ch, dx, dy, dw, dh)
    } else {
      const r = Math.max(1, (0.006 + e.strength * 0.05) * side)
      // A shrunken copy underneath first: it hides everything on its own and covers the edges, where the Gaussian
      // pass fades out near the frame border.
      const cw = Math.max(1, Math.round(sw / (r * 1.2)))
      const ch = Math.max(1, Math.round(sh / (r * 1.2)))
      const t = shrink(src, sx, sy, sw, sh, cw, ch)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(t, 0, 0, cw, ch, dx, dy, dw, dh)
      if (canFilter()) {
        // Sample well beyond the box so its edges blur into real pixels, not transparency.
        const pad = r * 3
        const ax = Math.max(0, sx - pad)
        const ay = Math.max(0, sy - pad)
        const bx = Math.min(srcW, sx + sw + pad)
        const by = Math.min(srcH, sy + sh + pad)
        ctx.filter = `blur(${(r * k).toFixed(2)}px)`
        ctx.drawImage(src, ax, ay, bx - ax, by - ay, ax * k, ay * k, (bx - ax) * k, (by - ay) * k)
        ctx.filter = 'none'
      }
    }
    ctx.restore()
  }
}

/** Averages a source region down to cw × ch pixels. */
function shrink(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, cw: number, ch: number) {
  // Halve in steps: one big jump would just sample a few pixels instead of averaging them.
  let w = Math.max(cw, Math.round(sw))
  let h = Math.max(ch, Math.round(sh))
  scratch.width = Math.max(w, 1)
  scratch.height = Math.max(h, 1)
  const t = scratch.getContext('2d')!
  t.imageSmoothingEnabled = true
  t.imageSmoothingQuality = 'high'
  t.drawImage(src, sx, sy, sw, sh, 0, 0, w, h)
  while (w > cw * 2 || h > ch * 2) {
    const nw = Math.max(cw, Math.round(w / 2))
    const nh = Math.max(ch, Math.round(h / 2))
    t.drawImage(scratch, 0, 0, w, h, 0, 0, nw, nh)
    w = nw
    h = nh
  }
  if (w !== cw || h !== ch) t.drawImage(scratch, 0, 0, w, h, 0, 0, cw, ch)
  return scratch
}

/**
 * Burns effects into decoded frames during an export, at the frame's own size or at `size`. Frames arrive in order, so
 * the source frame number is counted from the first one rather than trusted to the output timestamps.
 */
export class FxFrames {
  private base = document.createElement('canvas')
  private out = document.createElement('canvas')
  private t0: number | null = null

  constructor(
    private list: Effect[],
    private images: Images,
    private first: number,
    private fps: number,
    private size?: { width: number; height: number },
  ) {}

  process = (sample: VideoSample) => {
    const w = this.size?.width ?? sample.displayWidth
    const h = this.size?.height ?? sample.displayHeight
    if (this.base.width !== w || this.base.height !== h) {
      this.base.width = this.out.width = w
      this.base.height = this.out.height = h
    }
    const b = this.base.getContext('2d')!
    b.imageSmoothingQuality = 'high'
    sample.draw(b, 0, 0, w, h)
    if (this.t0 == null) this.t0 = sample.timestamp
    const frame = this.first + Math.round((sample.timestamp - this.t0) * this.fps)
    const o = this.out.getContext('2d')!
    o.drawImage(this.base, 0, 0)
    drawEffects(o, this.base, w, h, w, h, activeAt(this.list, frame), this.images)
    return this.out
  }
}

/** Renders the frame on screen at full resolution with its effects, for stills. */
export function renderStill(video: HTMLVideoElement, list: Effect[], images: Images) {
  const w = video.videoWidth
  const h = video.videoHeight
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.drawImage(video, 0, 0, w, h)
  if (list.length) {
    const base = document.createElement('canvas')
    base.width = w
    base.height = h
    base.getContext('2d')!.drawImage(c, 0, 0)
    drawEffects(ctx, base, w, h, w, h, list, images)
  }
  return c
}

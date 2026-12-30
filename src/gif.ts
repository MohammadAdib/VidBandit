import { GIFEncoder, quantize } from 'gifenc'
import type { Palette } from 'gifenc'
import { ConversionCanceledError, VideoSampleSink } from 'mediabunny'
import { FxFrames } from './effects'
import type { Effect, Images } from './effects'
import type { ClipResult, ClipTarget, Media } from './media'

export interface GifOptions {
  width: number
  height: number
  fps: number
  /** Palette size per frame, up to 256. */
  colors: number
  /** Ordered dithering: smoother gradients for a slightly bigger file. */
  dither: boolean
  loop: boolean
}

/** Shorter-side sizes offered below the video's own. */
export const GIF_SIZES = [720, 480, 360, 240]
export const GIF_COLORS = [256, 128, 64, 32]

/** Shrinks wÃ—h so its shorter side is at most `short`. */
export function gifSize(w: number, h: number, short: number) {
  const k = Math.min(1, short / Math.min(w, h))
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }
}

/**
 * Frame rates offered, fastest first. GIF timing counts hundredths of a second and browsers slow anything under two of
 * them right down, so 50 fps is the ceiling.
 */
export function gifRates(fps: number) {
  const top = Math.min(fps, 50)
  return [top, ...[30, 25, 20, 15, 10].filter((r) => r < top - 0.5)]
}

/** Frames a GIF of `seconds` at `fps` holds. */
export const gifFrames = (seconds: number, fps: number) => Math.max(1, Math.ceil(seconds * fps - 1e-6))

export interface GifJob {
  start: number
  end: number
  /** Source frame number of the first frame, for effects with their own range. */
  first: number
  opts: GifOptions
  fx: Effect[]
  images: Images
  onProgress?: (p: number) => void
}

// 8Ã—8 Bayer matrix: a fixed pattern, so dithering doesn't shimmer from frame to frame the way error diffusion does.
const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
]

/**
 * A pixel whose source color has moved less than this (squared RGB distance) since it was last drawn stays as it is,
 * shown through a transparent pixel. Measured against the source, not the palette, so nothing drifts or ghosts.
 */
const KEEP = 16
/** Frames with fewer unchanged pixels than this share are drawn whole: scattered holes compress worse than none. */
const KEEP_SHARE = 0.5

/** Turns RGBA frames into palette indices, leaving still areas transparent over the previous frame. */
class FrameMapper {
  /** Source color of each pixel when it was last drawn. */
  private drawn: Uint8Array
  private keep: Uint8Array
  private first = true
  private cache = new Int16Array(65536)
  private offsets: Int16Array | null

  constructor(
    private w: number,
    private h: number,
    private colors: number,
    dither: boolean,
  ) {
    this.drawn = new Uint8Array(w * h * 3)
    this.keep = new Uint8Array(w * h)
    // Noise about one palette step wide: fewer colors are further apart, so they get more.
    const spread = (0.6 * 255) / Math.cbrt(colors)
    this.offsets = dither ? Int16Array.from(BAYER, (v) => Math.round(((v + 0.5) / 64 - 0.5) * spread)) : null
  }

  map(data: Uint8ClampedArray): { index: Uint8Array; palette: Palette; transparent: number } {
    const { w, h, drawn, keep } = this
    const total = w * h
    // Which pixels haven't really changed since they were drawn.
    let kept = 0
    if (!this.first) {
      for (let i = 0, s = 0, o = 0; i < total; i++, s += 3, o += 4) {
        const dr = data[o] - drawn[s]
        const dg = data[o + 1] - drawn[s + 1]
        const db = data[o + 2] - drawn[s + 2]
        const k = dr * dr + dg * dg + db * db <= KEEP ? 1 : 0
        keep[i] = k
        kept += k
      }
    }
    this.first = false
    const reuse = kept >= total * KEEP_SHARE
    let palette: Palette
    if (!reuse) palette = quantize(data, this.colors)
    else if (kept === total) palette = [[0, 0, 0]]
    else {
      // The palette is spent on the pixels being redrawn; one slot is kept for "unchanged".
      const changed = new Uint8Array((total - kept) * 4)
      for (let i = 0, j = 0; i < total; i++) {
        if (keep[i]) continue
        changed[j++] = data[i * 4]
        changed[j++] = data[i * 4 + 1]
        changed[j++] = data[i * 4 + 2]
        changed[j++] = 255
      }
      palette = quantize(changed, this.colors - 1)
    }
    const n = palette.length
    const pr = new Int16Array(n)
    const pg = new Int16Array(n)
    const pb = new Int16Array(n)
    for (let j = 0; j < n; j++) [pr[j], pg[j], pb[j]] = palette[j]
    const cache = this.cache
    cache.fill(-1)
    const off = this.offsets
    const index = new Uint8Array(total)
    const clear = reuse ? n : -1
    for (let y = 0; y < h; y++) {
      const row = (y & 7) << 3
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (reuse && keep[i]) {
          index[i] = clear
          continue
        }
        const o = i << 2
        const s = i * 3
        const r0 = data[o]
        const g0 = data[o + 1]
        const b0 = data[o + 2]
        drawn[s] = r0
        drawn[s + 1] = g0
        drawn[s + 2] = b0
        let r = r0
        let g = g0
        let b = b0
        if (off) {
          const d = off[row | (x & 7)]
          r = r + d < 0 ? 0 : r + d > 255 ? 255 : r + d
          g = g + d < 0 ? 0 : g + d > 255 ? 255 : g + d
          b = b + d < 0 ? 0 : b + d > 255 ? 255 : b + d
        }
        const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
        let k = cache[key]
        if (k < 0) {
          let best = 1e9
          for (let j = 0; j < n; j++) {
            const dr = pr[j] - r
            const dg = pg[j] - g
            const db = pb[j] - b
            const dist = dr * dr + dg * dg + db * db
            if (dist < best) {
              best = dist
              k = j
            }
          }
          cache[key] = k
        }
        index[i] = k
      }
    }
    if (reuse) palette.push([0, 0, 0])
    return { index, palette, transparent: clear }
  }
}

/** Writes a range of the video as an animated GIF, frame by frame, straight to the file. */
export class GifExport {
  private canceled = false

  constructor(
    private media: Media,
    private job: GifJob,
  ) {}

  cancel() {
    this.canceled = true
  }

  async run(target: ClipTarget): Promise<ClipResult> {
    const { media, job } = this
    const { width: w, height: h, fps, colors, dither, loop } = job.opts
    const writable = await target.open('.gif', 'image/gif')
    const parts: Uint8Array[] = []
    let bytes = 0
    const enc = GIFEncoder({ initialCapacity: Math.max(4096, w * h) })
    const flush = async () => {
      const view = enc.bytesView()
      if (!view.length) return
      const chunk = view.slice()
      enc.stream.reset()
      bytes += chunk.length
      if (writable) await writable.write(chunk)
      else parts.push(chunk)
    }
    try {
      if (this.canceled) throw new ConversionCanceledError()
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.imageSmoothingQuality = 'high'
      const fx = job.fx.length ? new FxFrames(job.fx, job.images, job.first, media.info.fps, { width: w, height: h }) : null
      const mapper = new FrameMapper(w, h, colors, dither)
      const length = Math.max(1e-3, job.end - job.start)
      const step = 1 / fps
      // Delays are whole hundredths of a second; rounding the running time, not each delay, keeps it from drifting.
      const cs = (t: number) => Math.round(t * 100)
      type Frame = ReturnType<FrameMapper['map']> & { t: number }
      let pending: Frame | null = null
      const write = async (f: Frame, until: number) => {
        enc.writeFrame(f.index, w, h, {
          palette: f.palette,
          delay: Math.max(2, cs(until) - cs(f.t)) * 10,
          repeat: loop ? 0 : -1,
          transparent: f.transparent >= 0,
          transparentIndex: Math.max(0, f.transparent),
          dispose: 1,
        })
        await flush()
      }

      let next = 0
      const sink = new VideoSampleSink(media.video)
      for await (const sample of sink.samples(job.start, job.end)) {
        try {
          if (this.canceled) throw new ConversionCanceledError()
          const t0 = sample.timestamp - job.start
          const t1 = t0 + sample.duration
          // Frames that finish before the next GIF frame is due are skipped.
          if (pending && t1 <= next + 1e-4) continue
          const at = next
          while (next < t1 - 1e-4) next += step
          if (fx) ctx.drawImage(fx.process(sample), 0, 0)
          else sample.draw(ctx, 0, 0, w, h)
          const frame = { ...mapper.map(ctx.getImageData(0, 0, w, h).data), t: at }
          if (pending) await write(pending, at)
          pending = frame
          job.onProgress?.(Math.min(1, t1 / length))
        } finally {
          sample.close()
        }
        // Let the progress bar and Cancel respond between frames.
        await new Promise((r) => setTimeout(r, 0))
      }
      if (this.canceled) throw new ConversionCanceledError()
      if (!pending) throw new Error('No frames in that range')
      await write(pending, length)
      enc.finish()
      await flush()
      if (writable) await writable.close()
      return { blob: writable ? null : new Blob(parts as BlobPart[], { type: 'image/gif' }), bytes, ext: '.gif', copied: false }
    } catch (e) {
      await writable?.abort().catch(() => {})
      throw e
    }
  }
}

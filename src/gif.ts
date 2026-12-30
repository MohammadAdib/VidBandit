import { ConversionCanceledError, VideoSampleSink } from 'mediabunny'
import { FxFrames } from './effects'
import type { Effect, Images } from './effects'
import { encodeFrame } from './gifframe'
import type { FrameJob } from './gifframe'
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

/** Shrinks w×h so its shorter side is at most `short`. */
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

/**
 * A pixel whose source color has moved less than this (squared RGB distance) since it was last drawn stays as it is,
 * shown through a transparent pixel. Measured against the source, not the palette, so nothing drifts or ghosts.
 */
const KEEP = 16
/** Frames with fewer unchanged pixels than this share are drawn whole: scattered holes compress worse than none. */
const KEEP_SHARE = 0.5

/**
 * Decides, frame by frame, which pixels can stay from the frame before. This is the one step that depends on the
 * frames before it, so it runs in order on the main thread; everything after it can run in parallel.
 */
class FrameDiff {
  /** Source color of each pixel when it was last drawn. */
  private drawn: Uint8Array
  private first = true

  constructor(private total: number) {
    this.drawn = new Uint8Array(total * 3)
  }

  /** The keep mask for these pixels, or null to redraw the whole frame. */
  next(data: Uint8ClampedArray): Uint8Array | null {
    const { total, drawn } = this
    let keep: Uint8Array | null = null
    if (!this.first) {
      const mask = new Uint8Array(total)
      let kept = 0
      for (let i = 0, s = 0, o = 0; i < total; i++, s += 3, o += 4) {
        const dr = data[o] - drawn[s]
        const dg = data[o + 1] - drawn[s + 1]
        const db = data[o + 2] - drawn[s + 2]
        if (dr * dr + dg * dg + db * db <= KEEP) {
          mask[i] = 1
          kept++
        }
      }
      if (kept >= total * KEEP_SHARE) keep = mask
    }
    this.first = false
    for (let i = 0, s = 0, o = 0; i < total; i++, s += 3, o += 4) {
      if (keep && keep[i]) continue
      drawn[s] = data[o]
      drawn[s + 1] = data[o + 1]
      drawn[s + 2] = data[o + 2]
    }
    return keep
  }
}

/**
 * Encodes frames on a few background threads at once, or on this one if workers aren't available. Results come back
 * as promises, in whatever order the threads finish.
 */
class FramePool {
  private workers: Worker[] = []
  private next = 0
  private seq = 0
  private waiting = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>()

  constructor(size: number) {
    try {
      for (let i = 0; i < size; i++) {
        const w = new Worker(new URL('./gifworker.ts', import.meta.url), { type: 'module' })
        w.onmessage = (e: MessageEvent<{ id: number; block?: Uint8Array; error?: string }>) => {
          const p = this.waiting.get(e.data.id)
          if (!p) return
          this.waiting.delete(e.data.id)
          if (e.data.block) p.resolve(e.data.block)
          else p.reject(new Error(e.data.error ?? 'GIF frame failed'))
        }
        w.onerror = (e) => {
          e.preventDefault()
          this.fail(new Error(e.message || 'GIF worker failed'))
        }
        this.workers.push(w)
      }
    } catch {
      this.close()
    }
  }

  /** How many frames to keep in flight: enough to keep every thread busy without piling up memory. */
  get depth() {
    return Math.max(2, this.workers.length * 2)
  }

  encode(job: FrameJob): Promise<Uint8Array> {
    if (!this.workers.length) {
      // No workers: encode here, but let the page breathe first.
      return new Promise((r) => setTimeout(r, 0)).then(() => encodeFrame(job))
    }
    const id = this.seq++
    const w = this.workers[this.next++ % this.workers.length]
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      w.postMessage({ id, job }, [job.data.buffer, ...(job.keep ? [job.keep.buffer] : [])])
    })
  }

  private fail(e: Error) {
    for (const p of this.waiting.values()) p.reject(e)
    this.waiting.clear()
  }

  close() {
    for (const w of this.workers) w.terminate()
    this.workers = []
    this.fail(new ConversionCanceledError())
  }
}

/** Background threads for GIF encoding: most of the cores, leaving room for decoding and the page. */
const poolSize = () => Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2))

/** The start of a GIF: its size, no global palette (every frame brings its own), and the loop setting. */
function gifHeader(w: number, h: number, loop: boolean) {
  const b = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 0xff, w >> 8, h & 0xff, h >> 8, 0x70, 0, 0]
  // NETSCAPE2.0 loop block; without it the GIF plays once.
  if (loop) b.push(0x21, 0xff, 0x0b, ...[...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)), 0x03, 0x01, 0, 0, 0)
  return new Uint8Array(b)
}

/** Writes a range of the video as an animated GIF, straight to the file as frames finish. */
export class GifExport {
  private canceled = false
  private pool: FramePool | null = null

  constructor(
    private media: Media,
    private job: GifJob,
  ) {}

  cancel() {
    this.canceled = true
    this.pool?.close()
  }

  async run(target: ClipTarget): Promise<ClipResult> {
    const { media, job } = this
    const { width: w, height: h, fps, colors, dither, loop } = job.opts
    const writable = await target.open('.gif', 'image/gif')
    const parts: Uint8Array[] = []
    let bytes = 0
    const put = async (chunk: Uint8Array) => {
      bytes += chunk.length
      // Worker results arrive in plain transferred buffers, never shared memory.
      if (writable) await writable.write(chunk as Uint8Array<ArrayBuffer>)
      else parts.push(chunk)
    }
    const pool = (this.pool = new FramePool(poolSize()))
    try {
      if (this.canceled) throw new ConversionCanceledError()
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.imageSmoothingQuality = 'high'
      const fx = job.fx.length ? new FxFrames(job.fx, job.images, job.first, media.info.fps, { width: w, height: h }) : null
      const diff = new FrameDiff(w * h)
      const length = Math.max(1e-3, job.end - job.start)
      const step = 1 / fps
      // Delays are whole hundredths of a second; rounding the running time, not each delay, keeps it from drifting.
      const cs = (t: number) => Math.round(t * 100)

      await put(gifHeader(w, h, loop))
      // Frames in flight, oldest first. One is written once the next one's time is known (that sets its delay).
      const queue: { block: Promise<Uint8Array>; t: number }[] = []
      const writeOldest = async (until: number) => {
        const f = queue.shift()!
        const block = await f.block
        if (this.canceled) throw new ConversionCanceledError()
        const delay = Math.max(2, cs(until) - cs(f.t))
        block[4] = delay & 0xff
        block[5] = delay >> 8
        await put(block)
        job.onProgress?.(Math.min(1, until / length))
      }

      let next = 0
      const sink = new VideoSampleSink(media.video)
      for await (const sample of sink.samples(job.start, job.end)) {
        try {
          if (this.canceled) throw new ConversionCanceledError()
          const t0 = sample.timestamp - job.start
          const t1 = t0 + sample.duration
          // Frames that finish before the next GIF frame is due are skipped.
          if (queue.length && t1 <= next + 1e-4) continue
          const at = next
          while (next < t1 - 1e-4) next += step
          if (fx) ctx.drawImage(fx.process(sample), 0, 0)
          else sample.draw(ctx, 0, 0, w, h)
          const data = ctx.getImageData(0, 0, w, h).data
          const keep = diff.next(data)
          const block = pool.encode({ width: w, height: h, data, keep, colors, dither })
          // Canceling rejects frames still in flight; the writer handles that, so no one else needs to.
          block.catch(() => {})
          queue.push({ block, t: at })
        } finally {
          sample.close()
        }
        // Write what's ready; wait only when too many frames are in flight.
        while (queue.length > pool.depth) await writeOldest(queue[1].t)
      }
      if (this.canceled) throw new ConversionCanceledError()
      if (!queue.length) throw new Error('No frames in that range')
      while (queue.length > 1) await writeOldest(queue[1].t)
      await writeOldest(length)
      await put(new Uint8Array([0x3b]))
      if (writable) await writable.close()
      return { blob: writable ? null : new Blob(parts as BlobPart[], { type: 'image/gif' }), bytes, ext: '.gif', copied: false }
    } catch (e) {
      await writable?.abort().catch(() => {})
      throw this.canceled ? new ConversionCanceledError() : e
    } finally {
      pool.close()
    }
  }
}

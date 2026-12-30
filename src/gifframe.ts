import { GIFEncoder, quantize } from 'gifenc'
import type { Palette } from 'gifenc'

/** One GIF frame to encode: its pixels, and which of them stay as they are from the frame before. */
export interface FrameJob {
  width: number
  height: number
  /** RGBA. */
  data: Uint8ClampedArray
  /** 1 where the pixel is kept from the previous frame; null redraws the whole frame. */
  keep: Uint8Array | null
  colors: number
  dither: boolean
}

// 8×8 Bayer matrix: a fixed pattern, so dithering doesn't shimmer from frame to frame the way error diffusion does.
const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
]

const offsetsFor = new Map<number, Int16Array>()
/** Dither noise about one palette step wide: fewer colors are further apart, so they get more. */
function offsets(colors: number) {
  let o = offsetsFor.get(colors)
  if (!o) {
    const spread = (0.6 * 255) / Math.cbrt(colors)
    o = Int16Array.from(BAYER, (v) => Math.round(((v + 0.5) / 64 - 0.5) * spread))
    offsetsFor.set(colors, o)
  }
  return o
}

const cache = new Int16Array(65536)

/**
 * Encodes one frame as a GIF image block (graphic control extension, local palette, compressed pixels), with a zero
 * delay that the writer fills in once the next frame's time is known. Frames don't depend on each other here, so
 * several can be encoded at once.
 */
export function encodeFrame(job: FrameJob): Uint8Array {
  const { width: w, height: h, data, keep, colors } = job
  const total = w * h
  let palette: Palette
  if (!keep) palette = quantize(data, colors)
  else {
    // The palette is spent on the pixels being redrawn; one slot is kept for "unchanged".
    let changed = 0
    for (let i = 0; i < total; i++) changed += keep[i] ^ 1
    if (!changed) palette = [[0, 0, 0]]
    else {
      const px = new Uint8Array(changed * 4)
      for (let i = 0, j = 0; i < total; i++) {
        if (keep[i]) continue
        px[j++] = data[i * 4]
        px[j++] = data[i * 4 + 1]
        px[j++] = data[i * 4 + 2]
        px[j++] = 255
      }
      palette = quantize(px, colors - 1)
    }
  }
  const n = palette.length
  const pr = new Int16Array(n)
  const pg = new Int16Array(n)
  const pb = new Int16Array(n)
  for (let j = 0; j < n; j++) [pr[j], pg[j], pb[j]] = palette[j]
  cache.fill(-1)
  const off = job.dither ? offsets(colors) : null
  const index = new Uint8Array(total)
  const clear = keep ? n : -1
  for (let y = 0; y < h; y++) {
    const row = (y & 7) << 3
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (keep && keep[i]) {
        index[i] = clear
        continue
      }
      const o = i << 2
      let r = data[o]
      let g = data[o + 1]
      let b = data[o + 2]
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
  if (keep) palette.push([0, 0, 0])
  const enc = GIFEncoder({ auto: false, initialCapacity: Math.max(4096, total >> 1) })
  enc.writeFrame(index, w, h, { palette, delay: 0, transparent: !!keep, transparentIndex: Math.max(0, clear), dispose: 1 })
  return enc.bytesView()
}

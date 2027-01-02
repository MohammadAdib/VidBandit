import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  ConversionCanceledError,
  EncodedPacketSink,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  WebMOutputFormat,
  canEncodeVideo,
} from 'mediabunny'
import { Nv12Frames } from './nv12'
import type { InputAudioTrack, InputVideoTrack, OutputFormat, StreamTargetChunk, VideoCodec, VideoSample } from 'mediabunny'

// ------------------------------------------------------------------- probing
export interface MediaInfo {
  container: string
  videoCodec: string
  codecString: string | null
  width: number
  height: number
  fps: number
  /** First video timestamp; frame n starts at start + n / fps. */
  start: number
  duration: number | null
  bitrate: number | null
  /** Sound bitrate, for export size estimates. */
  audioBitrate: number | null
  /** Average seconds between key frames, sampled near the start. */
  keyInterval: number | null
  audio: { codec: string; channels: number; sampleRate: number } | null
  canDecode: boolean
}

const VIDEO_NAMES: Record<string, string> = { avc: 'H.264', hevc: 'HEVC', vp9: 'VP9', av1: 'AV1', vp8: 'VP8', prores: 'ProRes' }
const AUDIO_NAMES: Record<string, string> = {
  aac: 'AAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis', flac: 'FLAC', ac3: 'AC-3', eac3: 'E-AC-3',
}
const audioName = (c: string | null) => (c ? (AUDIO_NAMES[c] ?? (c.startsWith('pcm') ? 'PCM' : c.toUpperCase())) : 'Unknown')

/** Snaps a measured rate to the broadcast rate it almost certainly is (29.97 = 30000/1001 and so on). */
export function snapFps(r: number): number {
  if (!isFinite(r) || r <= 0) return 30
  const common = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48000 / 1001, 48, 50, 60000 / 1001, 60, 90, 100, 120000 / 1001, 120, 144, 240]
  // Nearest, not first: 30 and 29.97 are only 0.1% apart.
  const best = common.reduce((a, c) => (Math.abs(r - c) < Math.abs(r - a) ? c : a))
  if (Math.abs(r - best) / best < 0.004) return best
  return Math.round(r * 1000) / 1000
}

/**
 * A video file opened for random access. Mediabunny reads only the byte ranges it needs, from a picked File or (in the
 * desktop app, for files opened from the OS) a URL that serves byte ranges, so a multi-hour recording costs a header
 * parse, not a full read.
 */
export class Media {
  readonly input: Input
  readonly packets: EncodedPacketSink
  private constructor(
    input: Input,
    readonly video: InputVideoTrack,
    readonly audio: InputAudioTrack | null,
    readonly info: MediaInfo,
  ) {
    this.input = input
    this.packets = new EncodedPacketSink(video)
  }

  private gpuDecode?: Promise<boolean>
  /** Whether the graphics card itself can decode this video, rather than the browser doing it in software. */
  canDecodeOnGpu(): Promise<boolean> {
    return (this.gpuDecode ??= (async () => {
      if (typeof VideoDecoder === 'undefined') return false
      const config = await this.video.getDecoderConfig()
      if (!config) return false
      return !!(await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-hardware' })).supported
    })().catch(() => false))
  }

  static async open(src: Blob | string): Promise<Media | null> {
    const source = typeof src === 'string' ? new UrlSource(src, { getRetryDelay: () => null }) : new BlobSource(src)
    const input = new Input({ source, formats: ALL_FORMATS })
    try {
      if (!(await input.canRead())) return null
      const video = await input.getPrimaryVideoTrack()
      if (!video) return null
      const audio = await input.getPrimaryAudioTrack()
      const format = await input.getFormat()
      const stats = await video.computePacketStats(240)
      const start = await video.getFirstTimestamp()
      const sink = new EncodedPacketSink(video)

      // Key frame spacing decides whether instant exports need a lead-in and how thumbnails are fetched.
      let keyInterval: number | null = null
      try {
        let k = await sink.getFirstKeyPacket({ metadataOnly: true })
        const ts: number[] = []
        for (let i = 0; k && i < 6; i++) {
          ts.push(k.timestamp)
          k = await sink.getNextKeyPacket(k, { metadataOnly: true })
        }
        if (ts.length > 1) keyInterval = (ts[ts.length - 1] - ts[0]) / (ts.length - 1)
      } catch { /* not critical */ }

      let audioBitrate: number | null = null
      try {
        const a = audio ? await audio.computePacketStats(200) : null
        if (a && isFinite(a.averageBitrate)) audioBitrate = a.averageBitrate
      } catch { /* only used for estimates */ }

      const codec = video.codec
      const info: MediaInfo = {
        container: format.name,
        videoCodec: codec ? (VIDEO_NAMES[codec] ?? codec) : 'Unknown',
        codecString: await video.getCodecParameterString().catch(() => null),
        width: video.displayWidth,
        height: video.displayHeight,
        fps: snapFps(stats.averagePacketRate),
        start,
        duration: await input.getDurationFromMetadata().catch(() => null),
        bitrate: isFinite(stats.averageBitrate) ? stats.averageBitrate : null,
        audioBitrate,
        keyInterval,
        audio: audio ? { codec: audioName(audio.codec), channels: audio.numberOfChannels, sampleRate: audio.sampleRate } : null,
        canDecode: await video.canDecode().catch(() => false),
      }
      return new Media(input, video, audio, info)
    } catch (e) {
      console.warn('Media probe failed', e)
      input.dispose()
      return null
    }
  }

  /**
   * Exact timestamps for a frame range, read from the packets themselves so an export starts on precisely the
   * frame that was on screen, even for 29.97 fps or variable-frame-rate footage. `last` is inclusive.
   */
  async exactRange(first: number, last: number): Promise<{ start: number; end: number }> {
    const { fps, start: t0 } = this.info
    const mid = (n: number) => t0 + (n + 0.5) / fps
    const a = await this.packets.getPacket(mid(first), { metadataOnly: true })
    const b = await this.packets.getPacket(mid(last), { metadataOnly: true })
    const start = a ? a.timestamp : t0 + first / fps
    const end = b ? b.timestamp + (b.duration || 1 / fps) : t0 + (last + 1) / fps
    return { start, end: Math.max(end, start + 1 / fps / 2) }
  }

  dispose() {
    this.input.dispose()
  }
}

// ------------------------------------------------------------------- thumbnails
/**
 * Decodes small timeline thumbnails with WebCodecs, off the <video> element. Zoomed out, only key frames are
 * decoded (one packet each, very cheap); zoomed in, exact frames are decoded in one forward pass per GOP.
 */
export class Thumbnails {
  private sink: CanvasSink
  private cache = new Map<number, CanvasImageSource>()
  /** Zoomed-out slots point at the key frame that stands in for them. */
  private alias = new Map<number, number>()
  private want: { groups: number[][]; exact: boolean } | null = null
  private running = false
  private gen = 0
  onReady: () => void = () => {}
  readonly width: number

  constructor(private media: Media, readonly height: number) {
    const { width: w, height: h } = media.info
    this.width = Math.max(8, Math.round((height * w) / Math.max(1, h)))
    this.sink = new CanvasSink(media.video, { width: this.width, height, fit: 'cover' })
  }

  /** The frame itself if decoded, else the key frame standing in for it. */
  get(frame: number): CanvasImageSource | undefined {
    const own = this.cache.get(frame)
    if (own) return own
    const k = this.alias.get(frame)
    return k == null ? undefined : this.cache.get(k)
  }

  /** Replaces the outstanding request. Groups are decoded in order (each in time order): visible slots first. */
  request(groups: number[][], exact: boolean) {
    // Zoomed in, a key-frame stand-in isn't good enough: each slot wants its own frame.
    const has = (f: number) => (exact ? this.cache.has(f) : !!this.get(f))
    const missing = groups.map((g) => g.filter((f) => !has(f))).filter((g) => g.length)
    this.want = missing.length ? { groups: missing, exact } : null
    this.gen++
    if (!this.running) void this.run()
  }

  private async run() {
    this.running = true
    try {
      while (this.want) {
        const { groups, exact } = this.want
        this.want = null
        const gen = this.gen
        for (const g of groups) {
          if (gen !== this.gen) break
          if (exact) await this.decodeExact(g, gen)
          else await this.decodeKeys(g, gen)
        }
      }
    } catch (e) {
      console.warn('Thumbnail decode failed', e)
    } finally {
      this.running = false
    }
  }

  /** One frame for a clip card. */
  async still(frame: number): Promise<CanvasImageSource | null> {
    const own = this.cache.get(frame)
    if (own) return own
    const c = await this.sink.getCanvas(this.frameTime(frame)).catch(() => null)
    if (!c) return null
    this.put(frame, c.canvas as CanvasImageSource)
    return c.canvas as CanvasImageSource
  }

  private frameTime(f: number) {
    return this.media.info.start + (f + 0.5) / this.media.info.fps
  }

  /** Zoomed out: each slot shows the key frame at or before it, which decodes on its own (no run-up). */
  private async decodeKeys(frames: number[], gen: number) {
    const { fps, start } = this.media.info
    const keys = new Map<number, { ts: number; frames: number[] }>()
    let aliased = false
    for (const f of frames) {
      if (this.get(f)) continue
      const key = await this.media.packets.getKeyPacket(this.frameTime(f), { metadataOnly: true })
      if (gen !== this.gen) return
      if (!key) continue
      const kf = Math.max(0, Math.round((key.timestamp - start) * fps))
      if (this.cache.has(kf)) {
        this.alias.set(f, kf)
        aliased = true
        continue
      }
      const e = keys.get(kf)
      if (e) e.frames.push(f)
      else keys.set(kf, { ts: key.timestamp, frames: [f] })
    }
    if (aliased) this.onReady()
    // One decoder for the whole batch, rather than spinning one up per thumbnail.
    const list = [...keys].sort((a, b) => a[0] - b[0])
    await this.decodeBatch(
      list.map(([, e]) => e.ts),
      (i, img) => {
        const [kf, e] = list[i]
        this.put(kf, img)
        for (const f of e.frames) this.alias.set(f, kf)
      },
      gen,
    )
  }

  private async decodeExact(frames: number[], gen: number) {
    const sorted = [...new Set(frames)].sort((a, b) => a - b)
    await this.decodeBatch(
      sorted.map((f) => this.frameTime(f)),
      (i, img) => this.put(sorted[i], img),
      gen,
    )
  }

  private async decodeBatch(times: number[], store: (i: number, img: CanvasImageSource) => void, gen: number) {
    if (!times.length) return
    let i = 0
    let last = performance.now()
    for await (const c of this.sink.canvasesAtTimestamps(times)) {
      if (gen !== this.gen) return
      if (c) store(i, c.canvas as CanvasImageSource)
      i++
      // Batch repaints: a dense filmstrip can decode hundreds of frames a second.
      if (performance.now() - last > 40) {
        last = performance.now()
        this.onReady()
      }
    }
    this.onReady()
  }

  private put(frame: number, img: CanvasImageSource) {
    this.cache.set(frame, img)
    if (this.cache.size > 2500) {
      // Map keeps insertion order, so the oldest entries go first.
      const drop = [...this.cache.keys()].slice(0, 500)
      for (const k of drop) this.cache.delete(k)
      for (const [a, k] of this.alias) if (!this.cache.has(k)) this.alias.delete(a)
    }
  }

  dispose() {
    this.gen++
    this.want = null
    this.cache.clear()
    this.alias.clear()
  }
}

// ------------------------------------------------------------------- clip export
export interface ClipJob {
  start: number
  end: number
  audio: boolean
  plan: VideoPlan
  /** Ask for the graphics card's decoder and encoder where it has them (the default). Off for a retry after it failed. */
  gpu?: boolean
  /** Draws each frame with its effects, at the plan's size. */
  process?: (sample: VideoSample) => HTMLCanvasElement
  onProgress?: (p: number) => void
}

export interface ClipTarget {
  /** Picks the output file once the container (and so the extension) is known. */
  open(ext: string, mime: string): Promise<FileSystemWritableFileStream | null>
}

export interface ClipResult {
  blob: Blob | null
  bytes: number
  ext: string
  copied: boolean
}

/** Keeps the source codec in the most widely playable container that can hold it. */
function copyFormat(media: Media): OutputFormat {
  const codec = media.video.codec
  const mp4 = new Mp4OutputFormat()
  if (codec && mp4.getSupportedVideoCodecs().includes(codec)) return mp4
  const webm = new WebMOutputFormat()
  if (codec && webm.getSupportedVideoCodecs().includes(codec)) return webm
  const mov = new MovOutputFormat()
  if (codec && mov.getSupportedVideoCodecs().includes(codec)) return mov
  return new MkvOutputFormat()
}

// ------------------------------------------------------------------- export quality
export type VideoQuality = 'original' | 'high' | 'medium' | 'small'
export const VIDEO_QUALITIES: VideoQuality[] = ['original', 'high', 'medium', 'small']

/** What an export at a given quality comes out as. */
export interface VideoPlan {
  quality: VideoQuality
  /** A straight copy of the original packets: nothing decoded or re-encoded, so nothing lost. */
  copy: boolean
  width: number
  height: number
  fps: number
  /** Video bitrate of a re-encode; null for a copy. */
  bitrate: number | null
  ext: string
  mime: string
}

/**
 * Smaller presets cap the shorter side and frame rate, and aim for a bitrate per pixel, but never above a share of what
 * the original spends on the same pixels, so "smaller" always is.
 */
const PRESETS = {
  high: { short: Infinity, fps: Infinity, bpp: 0.1, share: 0.8 },
  medium: { short: 1080, fps: Infinity, bpp: 0.05, share: 0.55 },
  small: { short: 720, fps: 30, bpp: 0.05, share: 0.35 },
}

/** Encoders want even sizes; rounding down keeps it from ever upscaling. */
const even = (v: number) => Math.max(2, v - (v % 2))

/** Shrinks w×h so its shorter side is at most `short`, to even numbers. */
export function fitEven(w: number, h: number, short: number) {
  const k = Math.min(1, short / Math.min(w, h))
  return { width: even(Math.round(w * k)), height: even(Math.round(h * k)) }
}

export function planVideo(media: Media, quality: VideoQuality, effects: boolean): VideoPlan {
  const { width: W, height: H, fps, bitrate: src } = media.info
  if (quality === 'original') {
    if (!effects) {
      const f = copyFormat(media)
      return { quality, copy: true, width: W, height: H, fps, bitrate: null, ext: f.fileExtension, mime: f.mimeType }
    }
    // Effects have to be drawn into the picture, so it's re-encoded at full size, well above the original bitrate.
    const { width, height } = fitEven(W, H, Infinity)
    const bitrate = Math.round(Math.min(200e6, Math.max(6e6, (src ?? 0) * 1.6, width * height * fps * 0.16)))
    return { quality, copy: false, width, height, fps, bitrate, ext: '.mp4', mime: 'video/mp4' }
  }
  const p = PRESETS[quality]
  const { width, height } = fitEven(W, H, p.short)
  // Halve high frame rates so motion stays even (60 → 30, 50 → 25).
  let rate = fps
  while (rate > p.fps + 0.5) rate /= 2
  if (rate < 20) rate = Math.min(fps, p.fps)
  const pixels = width * height * rate
  let bitrate = p.bpp * pixels
  if (src) bitrate = Math.min(bitrate, src * ((width * height) / (W * H)) * (rate / fps) * p.share)
  bitrate = Math.round(Math.max(bitrate, 0.015 * pixels, 250e3))
  return { quality, copy: false, width, height, fps: rate, bitrate, ext: '.mp4', mime: 'video/mp4' }
}

/** Roughly how big an export will be: the bitrate it's aiming for (or the original's, for a copy) times its length. */
export function estimateBytes(media: Media, plan: VideoPlan, seconds: number, audio: boolean): number | null {
  const v = plan.copy ? media.info.bitrate : plan.bitrate
  if (v == null) return null
  return ((v + (audio ? (media.info.audioBitrate ?? 0) : 0)) * seconds) / 8
}

/**
 * Picks a codec the browser can encode at the plan's size. Original quality keeps the source codec where it can;
 * smaller presets go for H.264, which plays everywhere.
 *
 * Where the graphics card can both decode the source and encode the result, it's asked for outright: left to choose,
 * the browser is measurably slower, and can settle on software.
 */
async function pickEncoder(media: Media, plan: VideoPlan, gpu: boolean) {
  const { width, height } = plan
  const bitrate = plan.bitrate ?? 8e6
  const mp4 = new Mp4OutputFormat().getSupportedVideoCodecs()
  const prefer = plan.quality === 'original' ? [media.video.codec, 'avc', 'hevc', 'vp9', 'av1'] : ['avc', 'hevc', 'vp9', 'av1']
  const order = prefer.filter((c, i, a): c is VideoCodec => !!c && a.indexOf(c) === i && mp4.includes(c as VideoCodec))
  for (const codec of order) {
    for (const b of plan.quality === 'original' ? [bitrate, Math.round(bitrate * 0.6)] : [bitrate]) {
      if (!(await canEncodeVideo(codec, { width, height, bitrate: b }).catch(() => false))) continue
      const hardware =
        gpu &&
        (await canEncodeVideo(codec, { width, height, bitrate: b, hardwareAcceleration: 'prefer-hardware' }).catch(() => false)) &&
        (await media.canDecodeOnGpu())
      return { codec, bitrate: b, accel: hardware ? ('prefer-hardware' as const) : ('no-preference' as const) }
    }
  }
  throw new Error(`This browser can't encode ${width}×${height} video. Try Chrome or Edge.`)
}

export class ClipExport {
  private conversion: Conversion | null = null
  private canceled = false
  /** Whether this export asked for the graphics card, so a failure is worth one more try without it. */
  usedGpu = false

  constructor(private media: Media, private job: ClipJob) {}

  cancel() {
    this.canceled = true
    void this.conversion?.cancel()
  }

  async run(target: ClipTarget): Promise<ClipResult> {
    const { media, job } = this
    const { plan } = job
    const render = plan.copy && !job.process ? null : await pickEncoder(media, plan, job.gpu ?? true)
    this.usedGpu = render?.accel === 'prefer-hardware'
    const baseFormat = render ? new Mp4OutputFormat() : copyFormat(media)
    const ext = baseFormat.fileExtension
    const mime = baseFormat.mimeType
    const writable = await target.open(ext, mime)
    if (this.canceled) {
      await writable?.abort().catch(() => {})
      throw new ConversionCanceledError()
    }

    // Fresh format instance with the right fast-start mode for the target.
    const format =
      baseFormat instanceof Mp4OutputFormat
        ? new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' })
        : baseFormat instanceof MovOutputFormat
          ? new MovOutputFormat({ fastStart: writable ? false : 'in-memory' })
          : baseFormat
    let bytes = 0
    let buffer: BufferTarget | null = null
    let tgt: StreamTarget | BufferTarget
    if (writable) {
      const counted = new WritableStream<StreamTargetChunk>({
        write: (chunk) => {
          bytes = Math.max(bytes, chunk.position + chunk.data.byteLength)
          return writable.write({ type: 'write', data: chunk.data, position: chunk.position })
        },
        close: () => writable.close(),
        abort: () => writable.abort(),
      })
      tgt = new StreamTarget(counted, { chunked: true, chunkSize: 4 * 1024 * 1024 })
    } else {
      tgt = buffer = new BufferTarget()
    }

    const output = new Output({ format, target: tgt })
    const { width, height, fps } = media.info
    const resize = plan.width !== width || plan.height !== height
    // Frames that need drawing (effects, a new size) are drawn at the output size, then turned into NV12 on the GPU,
    // the encoder's own format. Untouched frames go straight from the decoder to the encoder.
    const draw = render ? (job.process ?? (resize ? scaler(plan.width, plan.height) : null)) : null
    const gpu = draw ? Nv12Frames.create(plan.width, plan.height) : null
    const process = draw
      ? (sample: VideoSample) => {
          const picture = draw(sample)
          return gpu?.frame(picture, sample) ?? picture
        }
      : undefined
    try {
      const conversion = await Conversion.init({
        input: media.input,
        output,
        tracks: 'primary',
        trim: { start: job.start, end: job.end },
        video: render
          ? {
              frameRate: plan.fps < fps - 0.01 ? plan.fps : undefined,
              process,
              processedWidth: process ? plan.width : undefined,
              processedHeight: process ? plan.height : undefined,
              codec: render.codec,
              bitrate: render.bitrate,
              hardwareAcceleration: render.accel,
              forceTranscode: true,
            }
          : {},
        // Sound is always copied untouched when there is any.
        audio: job.audio ? {} : { discard: true },
        // Copies keep the original packets: MP4/MOV get a short pre-roll from the previous key frame that an edit list
        // hides, so playback still starts on the exact frame.
        copy: { boundaryPolicy: 'expand' },
        showWarnings: false,
      })
      this.conversion = conversion
      if (!conversion.isValid) {
        const why = conversion.discardedTracks.map((d) => `${d.track.type}: ${d.reason.replace(/_/g, ' ')}`).join(', ')
        await output.cancel().catch(() => {})
        throw new Error(`This clip can't be written${why ? ` (${why})` : ''}.`)
      }
      conversion.onProgress = (p) => job.onProgress?.(p)
      if (this.canceled) await conversion.cancel()
      await conversion.execute()

      const copied = !render
      if (buffer) {
        const blob = new Blob([buffer.buffer!], { type: mime })
        return { blob, bytes: blob.size, ext, copied }
      }
      return { blob: null, bytes, ext, copied }
    } finally {
      gpu?.dispose()
    }
  }
}

/** Draws each frame at a new size, smoothly, for exports that shrink the video without effects. */
function scaler(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })!
  return (sample: VideoSample) => {
    ctx.imageSmoothingQuality = 'high'
    sample.draw(ctx, 0, 0, width, height)
    return canvas
  }
}

export { ConversionCanceledError }

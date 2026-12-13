import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'

/**
 * Renders a test-pattern video on the device: a big frame counter and timecode (so frame stepping is obvious),
 * a sweeping bar, a flash and a beep on every whole second (so muting and clip edges are easy to check).
 */
export async function createDemoVideo(onProgress: (p: number) => void, seconds = 60, fps = 30): Promise<File> {
  const W = 1280
  const H = 720
  const mp4 = await canEncodeVideo('avc', { width: W, height: H })
  const vp9 = !mp4 && (await canEncodeVideo('vp9', { width: W, height: H }))
  if (!mp4 && !vp9) throw new Error('This browser cannot encode video, so the demo cannot be generated.')
  const format = mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat()
  const target = new BufferTarget()
  const output = new Output({ format, target })

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const video = new CanvasSource(canvas, { codec: mp4 ? 'avc' : 'vp9', bitrate: QUALITY_HIGH, keyFrameInterval: 2 })
  output.addVideoTrack(video, { frameRate: fps })

  const audioCodec = mp4 ? ((await canEncodeAudio('aac')) ? 'aac' : 'opus') : 'opus'
  const canAudio = await canEncodeAudio(audioCodec)
  const audio = canAudio ? new AudioBufferSource({ codec: audioCodec, bitrate: 128_000 }) : null
  if (audio) output.addAudioTrack(audio)
  await output.start()

  if (audio) {
    const rate = 48000
    const ac = new OfflineAudioContext(2, rate * seconds, rate)
    const buf = ac.createBuffer(2, rate * seconds, rate)
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch)
      for (let i = 0; i < d.length; i++) {
        const t = i / rate
        const s = Math.floor(t)
        const inBeep = t - s < 0.08
        const f = s % 10 === 0 ? 1760 : 880
        d[i] = (inBeep ? 0.35 * Math.sin(2 * Math.PI * f * t) * (1 - (t - s) / 0.08) : 0) + 0.04 * Math.sin(2 * Math.PI * 110 * t)
      }
    }
    await audio.add(buf)
    audio.close()
  }

  const total = seconds * fps
  const pad = (n: number, l = 2) => String(n).padStart(l, '0')
  for (let f = 0; f < total; f++) {
    const t = f / fps
    const sec = Math.floor(t)
    const hue = (t * 12) % 360
    const g = ctx.createLinearGradient(0, 0, W, H)
    g.addColorStop(0, `hsl(${hue} 55% 16%)`)
    g.addColorStop(1, `hsl(${(hue + 60) % 360} 60% 8%)`)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)

    // Flash on each whole second
    if (f % fps === 0) {
      ctx.fillStyle = 'rgba(94,231,255,.22)'
      ctx.fillRect(0, 0, W, H)
    }

    // Frame grid: one cell lights per frame within the second
    const cell = 30
    const gx = (W - fps * cell) / 2
    for (let i = 0; i < fps; i++) {
      ctx.fillStyle = i === f % fps ? '#5ee7ff' : i < f % fps ? 'rgba(139,92,246,.55)' : 'rgba(255,255,255,.08)'
      ctx.fillRect(gx + i * cell + 2, 560, cell - 4, cell - 4)
    }

    // Sweep bar across each 10 s
    const p = (t % 10) / 10
    ctx.fillStyle = 'rgba(255,255,255,.12)'
    ctx.fillRect(80, 620, W - 160, 6)
    ctx.fillStyle = '#ec4899'
    ctx.fillRect(80, 620, (W - 160) * p, 6)

    ctx.textAlign = 'center'
    ctx.fillStyle = '#fff'
    ctx.font = '700 190px ui-monospace, Consolas, monospace'
    ctx.fillText(String(f), W / 2, 330)
    ctx.font = '500 54px ui-monospace, Consolas, monospace'
    ctx.fillStyle = '#c9d1e3'
    ctx.fillText(`${pad(Math.floor(sec / 60))}:${pad(sec % 60)}:${pad(f % fps)}`, W / 2, 430)
    ctx.font = '600 26px system-ui, sans-serif'
    ctx.fillStyle = 'rgba(255,255,255,.55)'
    ctx.fillText(`VidBandit demo · ${fps} fps · frame ${f + 1} of ${total}`, W / 2, 500)
    // Moving square to make motion obvious
    const x = 80 + ((W - 200) * ((t * 0.5) % 1))
    ctx.fillStyle = '#8b5cf6'
    ctx.fillRect(x, 80, 40, 40)

    await video.add(t, 1 / fps)
    if (f % 15 === 0) onProgress(f / total)
  }
  video.close()
  await output.finalize()
  onProgress(1)
  return new File([target.buffer!], `VidBandit demo.${format.fileExtension.replace('.', '')}`, { type: format.mimeType })
}

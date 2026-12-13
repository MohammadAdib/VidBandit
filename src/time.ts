export type TimeFormat = 'timecode' | 'clock' | 'frames'

const pad = (n: number, l = 2) => String(Math.floor(n)).padStart(l, '0')

/** Wall-clock split of a frame index: whole seconds plus the frame within that second (resets every second). */
export function split(frame: number, fps: number) {
  const sec = Math.floor(frame / fps + 1e-9)
  const ff = Math.max(0, frame - Math.ceil(sec * fps - 1e-9))
  return { h: Math.floor(sec / 3600), m: Math.floor(sec / 60) % 60, s: sec % 60, ff }
}

/** HH:MM:SS:FF (hours dropped when the video is under an hour). */
export function timecode(frame: number, fps: number, hours = true) {
  const { h, m, s, ff } = split(frame, fps)
  const tail = `${pad(m)}:${pad(s)}:${pad(ff, fps > 100 ? 3 : 2)}`
  return hours || h ? `${pad(h)}:${tail}` : tail
}

/** H:MM:SS.mmm */
export function clock(seconds: number, hours = true, ms = 3) {
  const neg = seconds < 0
  seconds = Math.abs(seconds)
  const h = Math.floor(seconds / 3600)
  const m = Math.floor(seconds / 60) % 60
  const s = seconds % 60
  const sec = ms ? s.toFixed(ms).padStart(3 + ms, '0') : pad(s)
  return `${neg ? '-' : ''}${hours || h ? `${h}:` : ''}${pad(m)}:${sec}`
}

export function formatFrame(frame: number, fps: number, fmt: TimeFormat, longVideo: boolean) {
  if (fmt === 'frames') return String(frame)
  if (fmt === 'clock') return clock(frame / fps, longVideo)
  return timecode(frame, fps, longVideo)
}

/** Compact length, e.g. "3.27 s", "1:02.50", "1:02:03". */
export function formatLength(frames: number, fps: number) {
  const s = frames / fps
  if (s < 60) return `${s.toFixed(2)} s`
  if (s < 3600) return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
  return clock(s, true, 0)
}

/** File-name-safe stamp, e.g. "01m02s15f" or "1h01m02s15f". */
export function stamp(frame: number, fps: number) {
  const { h, m, s, ff } = split(frame, fps)
  return `${h ? `${h}h` : ''}${pad(m)}m${pad(s)}s${pad(ff, fps > 100 ? 3 : 2)}f`
}

export function fmtBytes(b: number) {
  if (b >= 1 << 30) return `${(b / (1 << 30)).toFixed(2)} GB`
  if (b >= 1 << 20) return `${(b / (1 << 20)).toFixed(1)} MB`
  return `${(b / 1024).toFixed(1)} KB`
}

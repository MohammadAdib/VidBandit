import type { Effect } from './effects'
import type { VideoQuality } from './media'
import type { TimeFormat } from './time'
import type { Clip } from './timeline'

export interface Settings {
  /** Mutes the player, and clips then export without audio. */
  muted: boolean
  volume: number
  rate: number
  /** Frames per second while an arrow key is held. */
  scrubFps: number
  timeFormat: TimeFormat
  thumbnails: boolean
  saveTo: 'downloads' | 'folder'
  /** Export choices, kept from one export to the next. Out of the box: the original, untouched. */
  exportAs: 'video' | 'gif'
  videoQuality: VideoQuality
  /** GIF shorter side in pixels; 0 keeps the video's own size. */
  gifSize: number
  /** GIF frames per second; 0 is as many as the video has (up to 50). */
  gifFps: number
  gifColors: number
  gifDither: boolean
  gifLoop: boolean
}

export const DEFAULTS: Settings = {
  muted: false,
  volume: 1,
  rate: 1,
  scrubFps: 10,
  timeFormat: 'timecode',
  thumbnails: true,
  saveTo: 'downloads',
  exportAs: 'video',
  videoQuality: 'original',
  gifSize: 0,
  gifFps: 0,
  gifColors: 256,
  gifDither: true,
  gifLoop: true,
}

const STORE = 'vidbandit.settings.v1'

export function loadSettings(): Settings {
  const s = { ...DEFAULTS }
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}')
    // Settings that no longer exist are dropped rather than carried along.
    for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) if (k in saved) (s as Record<string, unknown>)[k] = saved[k]
  } catch { /* ignore */ }
  return s
}

let saveTimer = 0
export function saveSettings(s: Settings) {
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    try {
      // Only store what differs from the defaults, so a changed default reaches everyone who never touched it.
      const changed = Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== DEFAULTS[k as keyof Settings]))
      localStorage.setItem(STORE, JSON.stringify(changed))
    } catch { /* private mode */ }
  }, 300)
}

// ------------------------------------------------------------------- per-file state
export interface FileState {
  frame: number
  inPt: number | null
  outPt: number | null
  clips: Clip[]
  effects?: Effect[]
  at: number
}

/** Who a video is: its name, size and modified time (a picked File, or one the desktop app opened). */
export type FileId = Pick<File, 'name' | 'size' | 'lastModified'>

const fileKey = (f: FileId) => `vidbandit.file.${f.name}|${f.size}|${f.lastModified}`

export function loadFileState(f: FileId): FileState | null {
  try {
    return JSON.parse(localStorage.getItem(fileKey(f)) || 'null')
  } catch {
    return null
  }
}

let fileTimer = 0
export function saveFileState(f: FileId, st: Omit<FileState, 'at'>) {
  clearTimeout(fileTimer)
  fileTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(fileKey(f), JSON.stringify({ ...st, at: Date.now() }))
      pruneFileStates()
    } catch { /* quota or private mode */ }
  }, 400)
}

/** Keeps the 60 most recently used files. */
function pruneFileStates() {
  const keys: [string, number][] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!
    if (!k.startsWith('vidbandit.file.')) continue
    try {
      keys.push([k, JSON.parse(localStorage.getItem(k) || '{}').at ?? 0])
    } catch {
      keys.push([k, 0])
    }
  }
  if (keys.length <= 60) return
  keys.sort((a, b) => b[1] - a[1])
  for (const [k] of keys.slice(60)) localStorage.removeItem(k)
}

// ------------------------------------------------------------------- export folder (IndexedDB keeps the handle)
let dbp: Promise<IDBDatabase> | null = null
function idb(): Promise<IDBDatabase> {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('vidbandit', 2)
    r.onupgradeneeded = () => {
      const names = r.result.objectStoreNames
      if (!names.contains('kv')) r.result.createObjectStore('kv')
      if (!names.contains('img')) r.result.createObjectStore('img')
    }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
  return dbp
}

// ------------------------------------------------------------------- overlay images (kept with the file's effects)
export async function saveImage(id: string, blob: Blob) {
  try {
    const db = await idb()
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('img', 'readwrite')
      tx.objectStore('img').put(blob, id)
      tx.oncomplete = () => res()
      tx.onerror = () => rej(tx.error)
    })
  } catch { /* ignore: the overlay still works until reload */ }
}

export async function loadImage(id: string): Promise<Blob | null> {
  try {
    const db = await idb()
    return await new Promise((res) => {
      const r = db.transaction('img').objectStore('img').get(id)
      r.onsuccess = () => res((r.result as Blob) ?? null)
      r.onerror = () => res(null)
    })
  } catch {
    return null
  }
}

export async function deleteImage(id: string) {
  try {
    const db = await idb()
    db.transaction('img', 'readwrite').objectStore('img').delete(id)
  } catch { /* ignore */ }
}

export async function saveFolder(dir: FileSystemDirectoryHandle | null) {
  try {
    const db = await idb()
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('kv', 'readwrite')
      if (dir) tx.objectStore('kv').put(dir, 'outDir')
      else tx.objectStore('kv').delete('outDir')
      tx.oncomplete = () => res()
      tx.onerror = () => rej(tx.error)
    })
  } catch { /* ignore */ }
}

export async function loadFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await idb()
    return await new Promise((res) => {
      const r = db.transaction('kv').objectStore('kv').get('outDir')
      r.onsuccess = () => res((r.result as FileSystemDirectoryHandle) ?? null)
      r.onerror = () => res(null)
    })
  } catch {
    return null
  }
}

import type { ClipMode, ClipQuality } from './media'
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
  clipMode: ClipMode
  quality: ClipQuality
  frameFormat: 'png' | 'jpeg' | 'webp'
  frameQuality: number
  saveTo: 'downloads' | 'folder'
}

export const DEFAULTS: Settings = {
  muted: false,
  volume: 1,
  rate: 1,
  scrubFps: 10,
  timeFormat: 'timecode',
  thumbnails: true,
  clipMode: 'copy',
  quality: 'high',
  frameFormat: 'png',
  frameQuality: 0.92,
  saveTo: 'downloads',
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
  at: number
}

const fileKey = (f: File) => `vidbandit.file.${f.name}|${f.size}|${f.lastModified}`

export function loadFileState(f: File): FileState | null {
  try {
    return JSON.parse(localStorage.getItem(fileKey(f)) || 'null')
  } catch {
    return null
  }
}

let fileTimer = 0
export function saveFileState(f: File, st: Omit<FileState, 'at'>) {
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
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open('vidbandit', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('kv')
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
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

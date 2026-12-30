// Bridge between the web app and the desktop shell. Exposed as `window.desktop`.
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /**
   * Videos opened from the OS (double-click, "Open with", second launch): { name, size, lastModified, url }, where
   * `url` streams the file from disk with byte ranges. Or null and an error.
   */
  onOpen: (cb) => ipcRenderer.on('desktop:open', (_e, video, error) => cb(video, error)),
  /** { state: 'ready', version } once an update is downloaded; { state: 'available', version, url } if it must be downloaded by hand. */
  onUpdate: (cb) => ipcRenderer.on('desktop:update', (_e, info) => cb(info)),
  /** Call after registering the handlers above; queued files and update news are delivered then. */
  ready: () => ipcRenderer.send('desktop:ready'),
  restartToUpdate: () => ipcRenderer.send('desktop:restart-to-update'),
})

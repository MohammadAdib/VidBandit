import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Served from https://<user>.github.io/VidBandit/
const base = '/VidBandit/'

const VIDEO_TYPES: Record<string, string[]> = {
  'video/mp4': ['.mp4', '.m4v'],
  'video/quicktime': ['.mov'],
  'video/webm': ['.webm'],
  'video/x-matroska': ['.mkv'],
}

export default defineConfig({
  base,
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  plugins: [
    VitePWA({
      // 'prompt' so a new deploy never reloads the page under someone (see registerSW in main.ts).
      registerType: 'prompt',
      includeAssets: ['favicon.ico', 'favicon.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        id: base,
        name: 'VidBandit',
        short_name: 'VidBandit',
        description: 'Frame-accurate video player for grabbing clips and stills out of hours-long footage. Nothing is uploaded.',
        theme_color: '#0a0b10',
        background_color: '#0a0b10',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone'],
        start_url: base,
        scope: base,
        categories: ['productivity', 'utilities', 'photo-and-video'],
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Installed PWA becomes an "Open with…" target for video files.
        file_handlers: [{ action: base, accept: VIDEO_TYPES }],
        launch_handler: { client_mode: 'focus-existing' },
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: `${base}index.html`,
      },
    }),
  ],
})

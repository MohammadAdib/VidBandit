# VidBandit

**Live:** https://mohammadadib.github.io/VidBandit/

A fast, installable (PWA) video player for grabbing frame-accurate clips and stills out of long footage. The video plays straight from your disk, so a 3-hour recording opens as fast as a 3-second one, and nothing is uploaded.

## What it does

- **Opens anything Chrome can play** (MP4, MOV, WebM, MKV · H.264, HEVC, AV1, VP9) by reference: only the bytes being shown are read. A 2-hour, 900 MB file opens in about a third of a second.
- **Frame-accurate timeline**: zoom smoothly from the whole video down to single frames, around the playhead (or the pointer, with Shift), with a decoded filmstrip, an overview bar for long files, snapping, and a hover readout.
- **Select by dragging** on the filmstrip. Unselect with the × on the selection, a click outside it, or `Esc`.
- **Frame stepping**: `←` `→` step one frame; hold to scrub at a set rate (10 fps by default). Shift and Ctrl jump by seconds.
- **One-click mute**: while the player is muted, clips export without the audio track.
- **Instant clips**: the original packets are copied, with no re-encode and no quality loss, so a 5-second clip from the middle of a 2-hour file is written in ~35 ms. The clip starts on your exact In frame: a short lead-in back to the previous key frame is hidden by an MP4 edit list. **Re-encode** mode renders exactly your frames to H.264 on the GPU, for apps that ignore edit lists.
- **Full-res stills**: PNG, JPEG or WebP in one keystroke, or copy the frame to the clipboard.
- **Kept clips**: mark several ranges and export them all at once. Clips, In/Out and your position are remembered per file.
- **Save to a folder**: pick it once and every export lands there with no prompts (Chrome, Edge).
- Works offline. Once installed it registers as an **Open with…** handler for video files.

## Keys

| | |
| --- | --- |
| `Space` / `K` | Play / pause |
| Drag on the filmstrip | Select a clip (`Alt` disables snapping) |
| `Esc`, or click outside it | Unselect |
| `←` `→` (hold) | Step a frame (scrub) |
| `Shift` / `Ctrl` + `←` `→` | Jump 1 s / 10 s |
| `↑` `↓` | Previous / next marker |
| `I` `O` | Start / end the selection at the playhead (`Shift` goes to it) |
| `E` / `Shift+E` | Export clip / all kept clips |
| `C` | Keep selection as a clip |
| `S` / `Shift+S` | Save frame / copy frame |
| `M` | Mute (clips export silent) |
| `J` `L` | Shuttle back / forward |
| Scroll, pinch, `+` `−` | Zoom at the playhead |
| `Shift` + scroll | Zoom at the pointer |
| Swipe sideways, `Alt` + scroll | Pan |
| `\` `Z` | Show whole video / zoom to selection |

Press <kbd>?</kbd> in the app for the full list. Export mode, frame format, save folder and scrub rate are under **Settings** in the side panel.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/VidBandit/
npm run build    # type-check + production build to dist/
```

Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`.

Built with [Mediabunny](https://mediabunny.dev) (demuxing, packet-copy trimming, WebCodecs encode/decode) and [vite-plugin-pwa](https://vite-pwa-org.netlify.app).

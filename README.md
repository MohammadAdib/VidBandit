# VidBandit

**Live:** https://mohammadadib.github.io/VidBandit/

A fast, installable (PWA) video player for grabbing frame-accurate clips and stills out of long footage. The video plays straight from your disk, so a 3-hour recording opens as fast as a 3-second one, and nothing is uploaded.

## What it does

- **Opens anything Chrome can play** (MP4, MOV, WebM, MKV · H.264, HEVC, AV1, VP9) by reference: only the bytes being shown are read. A 2-hour, 900 MB file opens in about a third of a second.
- **Trim with two handles** at the ends of the timeline. Click one (or press `[` / `]`) and `←` `→` move it a frame at a time. Right-click the timeline to set the start or end at any point.
- **Frame-accurate timeline**: zoom smoothly from the whole video down to single frames, around the playhead (or the pointer, with Shift). Middle-drag pans. Decoded filmstrip, a scrollbar along the bottom, snapping, and a hover readout.
- **Frame stepping**: `←` `→` step one frame; hold to scrub at a set rate (10 fps by default).
- **One-click mute**: while the player is muted, exports leave the sound out.
- **Clips**: keep trims as clips, each with a thumbnail. Click one to zoom to it; click its start or end to nudge that edge frame by frame. Right-click to play, export or delete.
- **Blur, pixelate and images**: drop boxes on the video, drag and resize them, for the whole video or just the trimmed part. The live preview is drawn by the same code that burns them into exports and stills.
- **Original quality by default**: plain cuts copy the original packets with no re-encode (a 5-second clip from a 2-hour file is written in ~35 ms; an MP4 edit list hides the lead-in to the previous key frame). Clips with effects are re-encoded at full resolution, in the source codec where possible, at a bitrate above the original. Stills are full-resolution PNG.
- **Smaller when you want it**: High, Medium (up to 1080p) and Small (up to 720p, 30 fps) re-encode to H.264 MP4, never above a share of the original's bitrate, each with its size estimated up front.
- **GIF**: pick the size, frame rate (up to 50 fps), colors (32–256), dithering and looping. Each frame gets its own palette, ordered dithering keeps gradients smooth without shimmer, and areas that hold still are reused from the frame before, so a mostly-still clip comes out many times smaller. Blur and images are burned in.
- **Choose where it goes**: Export asks how, then where to save (a folder for Export all), then shows progress in a dialog that holds the app until it finishes or you cancel. Saved frames can go straight into a folder you pick once, with no prompts (Chrome, Edge; other browsers use Downloads).
- Works offline. Once installed it registers as an **Open with…** handler for video files.

## Keys

| | |
| --- | --- |
| `Space` / `K` | Play / pause |
| `←` `→` (hold) | Step a frame (scrub) |
| `[` `]`, then `←` `→` | Pick the start / end handle and move it a frame |
| `I` `O` | Start / end at the playhead |
| Drag on the timeline | Scrub (trims only change from the handles) |
| `Esc` | Let go, then reset to the whole video |
| `E` / `Shift+E` | Export / export all clips (`↑` `↓` pick the quality, `Enter` goes) |
| `C` | Keep the trim as a clip |
| `B` | Add a blur |
| `S` / `Shift+S` | Save frame / copy frame |
| `M` | Mute (exports too) |
| `J` `L` | Shuttle back / forward |
| Scroll, pinch, `+` `−` | Zoom at the playhead |
| `Shift` + scroll | Zoom at the pointer |
| Middle-drag, `Alt` + scroll | Pan |
| `\` `Z` | Show whole video / zoom to the trim |
| Right-click | Clip, effect and timeline options |

Press <kbd>?</kbd> in the app for the full list.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/VidBandit/
npm run build    # type-check + production build to dist/
```

Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`.

Built with [Mediabunny](https://mediabunny.dev) (demuxing, packet-copy trimming, WebCodecs encode/decode) and [vite-plugin-pwa](https://vite-pwa-org.netlify.app).

<img src="public/favicon.svg" width="112" align="right" alt="">

# VidBandit

A frame-accurate video player for grabbing clips, GIFs and stills out of long footage.
Use it [in your browser](https://mohammadadib.github.io/VidBandit/), where videos play straight from your disk, nothing is
uploaded and it works offline once loaded. To keep it on your computer, [install the desktop app](#desktop-app) for
Windows, macOS and Linux, or [install the web app](#web-app) from Chrome or Edge.

**[Open in browser](https://mohammadadib.github.io/VidBandit/)** &nbsp;·&nbsp;
**[Download for Windows, macOS, Linux](https://github.com/MohammadAdib/VidBandit/releases/latest)** &nbsp;·&nbsp;
**[Install the web app](#web-app)** &nbsp;·&nbsp;
**[Keyboard shortcuts](#keyboard-shortcuts)**

![VidBandit with a sunset video open, two clips kept on the timeline and listed in the Clips panel](docs/screenshots/main.jpg)

<table>
  <tr>
    <td><img src="docs/screenshots/trim.jpg" alt="The timeline zoomed in to single frames, with the end handle picked and its time shown"></td>
    <td><img src="docs/screenshots/effects.jpg" alt="A pixelate box over a sailboat and a logo in the corner, with the effect bar above"></td>
  </tr>
  <tr>
    <td align="center"><b>Trim to the exact frame</b> with a handle at each end</td>
    <td align="center"><b>Pixelate, blur or add a logo</b>, burned into exports</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/export.jpg" alt="The export dialog with Original, High, Medium and Small, each with its size"></td>
    <td><img src="docs/screenshots/gif.jpg" alt="The export dialog set to GIF, with size, frame rate, colors, dithering and loop"></td>
  </tr>
  <tr>
    <td align="center"><b>Original quality by default</b>, smaller when you want it</td>
    <td align="center"><b>GIFs</b> with every setting at hand</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/done.jpg" alt="The export dialog after saving two clips into a folder"></td>
    <td><img src="docs/screenshots/info.jpg" alt="The video info card: codec, resolution, frame rate, key frames and bitrate"></td>
  </tr>
  <tr>
    <td align="center"><b>Export every clip</b> in one go, into a folder</td>
    <td align="center"><b>Everything about the file</b>, a key press away</td>
  </tr>
</table>

## Install

Both give VidBandit its own window and icon, work offline, and open a video you double-click in the window that's
already open. The desktop app also streams it straight from disk, however big.

### Desktop app

| Platform | File on the [latest release](https://github.com/MohammadAdib/VidBandit/releases/latest) |
| --- | --- |
| Windows 10 / 11 | `VidBandit-Setup-<version>.exe` |
| macOS, Apple silicon | `VidBandit-<version>-arm64.dmg` |
| macOS, Intel | `VidBandit-<version>-x64.dmg` |
| Linux (x64) | `VidBandit-<version>-x86_64.AppImage` |

- **Windows:** installs for your account only, no admin needed. The installers aren't code-signed yet, so
  SmartScreen may ask first: *More info › Run anyway*.
- **macOS:** the app isn't notarized yet. After the first launch is blocked, open
  *System Settings › Privacy & Security* and click *Open Anyway*.
- **Linux:** make the AppImage executable (`chmod +x`) and run it. If it doesn't start on a recent Ubuntu,
  install `libfuse2` (`libfuse2t64` on 24.04 and later).

It shows up in **Open with…** for video files on Windows and macOS, without taking over the app that already opens them.
On Windows the app's top bar is also the window's title bar.

The desktop app checks for updates when it starts and downloads them in the background, then asks whether to restart
and update now. If you choose Later, the update installs when you close the app. Unsigned Mac builds can't update
themselves, so on a Mac it shows a link to the new version instead.

### Web app

Open [VidBandit](https://mohammadadib.github.io/VidBandit/) in Chrome or Edge and click the install button at the top
right, or the install icon in the address bar. Once installed it registers as an **Open with…** handler for video files.
When a new version is out it updates right away if no video is open, and otherwise asks before reloading. One left open
checks for a new version every half hour.

Choosing where exports are saved, and saving frames straight into a folder, need the desktop app, Chrome or Edge. In
other browsers they go to Downloads.

## Formats

| | |
| --- | --- |
| **Opens** | MP4, MOV, M4V, WebM and MKV, in H.264, HEVC, AV1 or VP9: whatever the browser can play |
| **Exports** | Plain cuts: the original video and sound, untouched, as MP4 (or WebM, MOV or MKV for codecs MP4 can't hold). Re-encodes as MP4. GIF. Frames as PNG |

Only the parts of a file being shown are read, so a 3-hour recording opens as quickly as a 3-second one.

## Features

- **Speed:** a 2-hour, 900 MB video opens in about a third of a second, and a 5-second clip from it is saved in about 35 ms.
  Re-encodes and effects run on the GPU: 8 seconds of 1080p60 becomes a 720p clip in 1.7 s, or a 480p GIF in 1.4 s, measured
  in Chrome on a laptop with Intel Arc graphics. Export all saves two clips at a time
- **Timeline:** zoom smoothly from the whole video down to single frames, around the playhead (or the pointer, with
  `Shift`). Middle-drag pans. A filmstrip, snapping and a hover readout
- **Trim:** a handle at each end of the timeline. Click one, or press `[` / `]`, and `←` `→` move it a frame at a time.
  Right-click the timeline to start or end anywhere
- **Clips:** keep trims as clips, each with a thumbnail. Click one to zoom to it, click its start or end to nudge that edge,
  and export one or all of them
- **Blur, pixelate and images:** boxes you drag and resize on the video, for the whole video or just the trimmed part. The
  preview is drawn by the same code that burns them into exports and frames
- **Original quality by default:** plain cuts copy the original untouched, in a blink. With effects, it's re-encoded at full
  resolution above the original bitrate. High, Medium (up to 1080p) and Small (up to 720p) trade quality for size, each with
  its size estimated up front
- **GIF:** size, frame rate up to 50 fps, 32 to 256 colors, dithering and looping. Parts of the picture that hold still are
  reused from the frame before, so a mostly still clip comes out many times smaller
- **Frames:** save the frame on screen as a full-resolution PNG, or copy it, with any effects on it
- **Sound:** mute the player and exports leave the sound out
- **Picks up where you left off:** each video's position, trim, clips and effects are back when you open it again

## Keyboard shortcuts

| | |
| --- | --- |
| `Space` / `K` | Play / pause |
| `←` `→` (hold) | Step a frame (hold to scrub) |
| `Shift+←` `→` / `Ctrl+←` `→` | Jump 1 s / 10 s |
| `[` `]`, then `←` `→` | Pick the start / end handle and move it a frame |
| `I` / `O` | Start / end at the playhead |
| `Esc` | Let go, then reset to the whole video |
| `C` | Keep the trim as a clip |
| `E` / `Shift+E` | Export / export all clips (`↑` `↓` pick the quality, `Enter` goes) |
| `B` | Add a blur |
| `S` / `Shift+S` | Save / copy the frame |
| `M` | Mute (exports too) |
| `J` / `L` | Shuttle back / forward |
| Scroll, pinch, `+` `−` | Zoom at the playhead (`Shift` + scroll: at the pointer) |
| Middle-drag, `Alt` + scroll | Pan the timeline |
| `\` / `Z` | Show the whole video / zoom to the trim |
| `D` | Video info |
| `Ctrl+O` | Open a video |

On a Mac, `Ctrl` is `⌘`. Press `?` in the app for the full list.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/VidBandit/
npm run build    # type-check + production build to dist/
```

Pushing to `main` builds and deploys the site to GitHub Pages (`.github/workflows/deploy.yml`).

The desktop app (`electron/`) wraps the same build with [Electron](https://www.electronjs.org) and serves it
from inside the app, so it works offline:

```bash
npm --prefix electron install
npm run desktop                 # build the site and run it in Electron
npm --prefix electron run pack  # package for this OS into electron/release/
npm --prefix electron run smoke # launch the packaged app on a test video
```

To release, bump `version` in `electron/package.json` and push a matching tag (`v1.2.3`).
`.github/workflows/desktop.yml` builds Windows, macOS and Linux and opens each packaged app on a test video.
It publishes the release only if all three pass, and installed apps update from that release.

Built with [Mediabunny](https://mediabunny.dev), [gifenc](https://github.com/mattdesl/gifenc),
[vite-plugin-pwa](https://vite-pwa-org.netlify.app) and [Electron](https://www.electronjs.org).

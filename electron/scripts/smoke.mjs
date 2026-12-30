// Launches the packaged app (release/<platform>-unpacked) with a small test video and checks that it opens: no
// console errors, video playable. Used by CI; run locally after `npm run pack`.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here) // electron/
const out = path.join(root, 'release', 'smoke')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

// 2 s, 320×180, VP9 + Opus: decodes on every platform. Opened the way a double-click would, by path.
const video = path.join(out, 'smoke test.webm')
fs.copyFileSync(path.join(here, 'smoke.webm'), video)

const exe = {
  win32: path.join(root, 'release', 'win-unpacked', 'VidBandit.exe'),
  darwin: path.join(root, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'VidBandit.app', 'Contents', 'MacOS', 'VidBandit'),
  linux: path.join(root, 'release', 'linux-unpacked', 'vidbandit'),
}[process.platform]
if (!fs.existsSync(exe)) {
  console.error(`packaged app not found: ${exe}`)
  process.exit(1)
}
// Linux CI runners have no GPU: use Chromium's software renderer there (SMOKE_SOFTWARE_GL=1 forces it elsewhere too).
const softwareGL = process.platform === 'linux' || process.env.SMOKE_SOFTWARE_GL === '1'
const args = [
  video,
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ...(softwareGL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : []),
]
const run = spawnSync(exe, args, { env: { ...process.env, VIDBANDIT_SMOKE: out }, timeout: 150_000, stdio: 'inherit' })

let report = null
try {
  report = JSON.parse(fs.readFileSync(path.join(out, 'smoke.json'), 'utf8'))
} catch {}
console.log(JSON.stringify(report ?? { error: 'no report', exit: run.status, signal: run.signal }, null, 2))
process.exit(run.status === 0 && report?.page?.hasMedia && report.page.playable && !report.errors.length ? 0 : 1)

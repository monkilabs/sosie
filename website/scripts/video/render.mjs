// Sosie's demo video from session.json: node website/scripts/video/render.mjs <out.mp4>, or with --at 5,12 for stills.
// Needs ffmpeg and Playwright with its Chromium, which the site itself does not depend on.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const [out, flag, times] = process.argv.slice(2)
const FPS = 30
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1080, height: 1080 } })
await page.goto(new URL('video.html', import.meta.url).href)
const length = await page.evaluate((s) => window.setup(s), JSON.parse(readFileSync(new URL('session.json', import.meta.url), 'utf8')))
await page.evaluate(() => document.fonts.ready)

if (flag === '--at') {
  for (const t of times.split(',')) {
    await page.evaluate((t) => window.draw(t), Number(t))
    await page.screenshot({ path: `${out}-${t}.png` })
  }
} else {
  const part = out.replace(/\.mp4$/, '.part.mp4')
  const args = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
  const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args, part], { stdio: ['pipe', 'inherit', 'inherit'] })
  let frame
  for (let i = 0; i < length * FPS; i++) {
    if ((await page.evaluate((t) => window.draw(t), i / FPS)) || !frame) frame = await page.screenshot({ type: 'jpeg', quality: 95 })
    if (!ffmpeg.stdin.write(frame)) await once(ffmpeg.stdin, 'drain')
  }
  ffmpeg.stdin.end()
  const [code] = await once(ffmpeg, 'close')
  if (code) throw new Error(`ffmpeg ended with ${code}`)
  renameSync(part, out)
}
await browser.close()

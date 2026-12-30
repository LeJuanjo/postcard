/** Draws the app icon and the menu bar icons: node build/art/draw.mjs */
import { chromium } from '@playwright/test'
import path from 'node:path'

/** A stamp: a sheet with half round teeth cut out of every side. */
function stamp(x, y, w, h, across, down, r) {
  let d = `M${x} ${y}`
  const side = (n, dx, dy, len) => {
    const step = len / n
    for (let i = 0; i < n; i++) {
      const [a, b] = [(step - 2 * r) / 2, 2 * r]
      d += `l${dx * a} ${dy * a}a${r} ${r} 0 0 0 ${dx * b} ${dy * b}l${dx * a} ${dy * a}`
    }
  }
  side(across, 1, 0, w); side(down, 0, 1, h); side(across, -1, 0, w); side(down, 0, -1, h)
  return `${d}z`
}
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3a35c"/><stop offset=".75" stop-color="#f9d9a6"/></linearGradient>
    <clipPath id="view"><rect x="342" y="282" width="340" height="460" rx="6"/></clipPath>
  </defs>
  <rect x="92" y="92" width="840" height="840" rx="195" fill="#b8380f"/>
  <g transform="translate(512 512) scale(1.14) translate(-512 -512)">
  <path d="${stamp(282, 222, 460, 580, 8, 10, 17)}" fill="#fbf6ea"/>
  <g clip-path="url(#view)">
    <rect x="342" y="282" width="340" height="460" fill="url(#sky)"/>
    <circle cx="572" cy="478" r="62" fill="#fffaf0"/>
    <path d="M342 560L430 452 520 570 590 520 682 610V742H342z" fill="#9c5a3c"/>
    <path d="M342 650C430 590 520 620 682 580V742H342z" fill="#4a3a3a"/>
    <path d="M342 700C460 650 560 690 682 660V742H342z" fill="#1b1d1e"/>
  </g>
  </g>
</svg>`
const tray = (size, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
  <path fill="${color}" fill-rule="evenodd" d="${stamp(2, 1, 12, 14, 4, 5, 0.75)}M4 3h8v10H4z"/>
  <path fill="${color}" d="M4.600 12.400V10l2.200-2.800L9 9.800l1.100-1 1.300 1.500v2.100zM9.300 5.900a1.100 1.100 0 1 0 2.200 0 1.100 1.100 0 1 0-2.200 0z"/>
</svg>`

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
const page = await browser.newPage()
const save = async (svg, size, file) => {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`)
  await page.screenshot({ path: path.join(import.meta.dirname, '..', file), omitBackground: true })
}
await save(icon, 1024, 'icon.png')
await save(tray(16, '#000'), 16, 'tray/trayTemplate.png')
await save(tray(32, '#000'), 32, 'tray/trayTemplate@2x.png')
await save(tray(32, '#e2572b'), 32, 'tray/tray.png')
await save(tray(64, '#e2572b'), 64, 'tray/tray@2x.png')
await browser.close()

/** Mac and Windows, after `npm run dist`: installs an old version, presses Update, and waits for the new one. */
import { _electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'

const mac = process.platform === 'darwin'
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const run = (file, ...args) => execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'], shell: file === 'npx' && !mac }).toString().trim()
const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `postcard-${name}-`))
const until = async (what, check, seconds = 120) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 1000))) { try { if (check()) { console.log('ok:', what); return } } catch { /* not yet */ } }
  throw new Error(`Did not happen: ${what}`)
}

run('npx', 'electron-builder', '--publish', 'never', ...(mac ? ['--mac', 'dir', '--arm64'] : ['--win', 'nsis']), '-c.extraMetadata.version=0.0.1', '-c.directories.output=dist-old')
let exe, installed, running
if (mac) {
  const bundle = '/Applications/Postcard.app'
  run('ditto', 'dist-old/mac-arm64/Postcard.app', bundle)
  exe = `${bundle}/Contents/MacOS/Postcard`
  installed = () => run('plutil', '-extract', 'CFBundleShortVersionString', 'raw', `${bundle}/Contents/Info.plist`)
  running = () => run('pgrep', '-f', exe) !== ''
} else {
  run(path.resolve('dist-old/Postcard-0.0.1-windows.exe'), '/S')
  const programs = path.join(process.env.LOCALAPPDATA, 'Programs')
  exe = fs.readdirSync(programs).map((d) => path.join(programs, d, 'Postcard.exe')).find((f) => fs.existsSync(f))
  installed = () => run('powershell', '-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`)
  running = () => run('tasklist', '/FI', 'IMAGENAME eq Postcard.exe').includes('Postcard.exe')
}
await until('the old version is installed', () => installed().startsWith('0.0.1'))

const name = mac ? `Postcard-${version}-mac-arm64.dmg` : `Postcard-${version}-windows.exe`
const file = fs.readFileSync(path.join('dist', name))
const server = createServer((request, response) => {
  if (request.url === '/file') return response.end(file)
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ tag_name: `v${version}`, body: 'New.', assets: [{ name, size: file.length, digest: `sha256:${createHash('sha256').update(file).digest('hex')}`, browser_download_url: 'http://127.0.0.1:9400/file' }] }))
})
await new Promise((ok) => server.listen(9400, '127.0.0.1', ok))
const data = temp('data')
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ welcomed: true, launchAtLogin: false }))
const app = await _electron.launch({ executablePath: exe, args: ['--no-proxy-server'], env: { ...process.env, ORGANIZER_TEST: '1', ORGANIZER_DATA: data, ORGANIZER_CAPTIONS: temp('captions'), ORGANIZER_ONLINE: temp('online'), ORGANIZER_TEST_FOLDER: temp('inbox'), ORGANIZER_UPDATES: 'http://127.0.0.1:9400/latest' } })
app.on('window', (w) => w.on('console', (m) => console.log(m.text())))
let page
await until('its window opens', () => (page = app.windows().find((w) => w.url().includes('index.html'))))
const closed = new Promise((ok) => app.once('close', ok))
await page.getByRole('button', { name: 'Update and restart' }).click({ timeout: 30_000 })
const failed = page.getByRole('alert').filter({ hasText: 'not installed yet' }).textContent({ timeout: 120_000 }).then((t) => { throw new Error(t) }, () => new Promise(() => {}))
await Promise.race([closed, failed])
console.log('ok: the old version closed')
await until(`version ${version} is in its place`, () => installed().startsWith(version))
await until('it opened again by itself', running)
if (mac) {
  await until('nothing is left behind', () => !fs.readdirSync('/Applications').some((f) => f.startsWith('.Postcard')), 20)
  run('codesign', '--verify', '--deep', '--strict', '/Applications/Postcard.app')
}
server.close()
process.exit(0)

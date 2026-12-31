/** Finds the newest version on GitHub, downloads it, checks it and puts it in place of this one. */
import { app, net, shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { type Offer, offer, RELEASES, REPOSITORY } from '../shared/release'
import type { Update } from '../shared/types'

const EVERY = 6 * 3600_000
const run = promisify(execFile)
const API = (process.env.ORGANIZER_TEST && process.env.ORGANIZER_UPDATES) || `https://api.github.com/repos/${REPOSITORY}/releases/latest`

/** Waits until the app has closed, swaps the two, and puts the old one back if that fails. */
const SWAP = `
pid=$1 app=$2 new=$3 old=$4
n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 300 ]; do sleep 0.2; n=$((n+1)); done
if kill -0 "$pid" 2>/dev/null; then rm -rf "$new"; exit 1; fi
if mv "$app" "$old"; then
  if mv "$new" "$app"; then rm -rf "$old"; else mv "$old" "$app"; fi
fi
rm -rf "$new"
open "$app"
`

export class Updates {
  state: Update | null = null
  checkedAt: string | null = null
  private found: Offer | null = null
  private asked = 0
  private readonly dir = path.join(app.getPath('userData'), 'updates')

  constructor(private changed: () => void, private remember: (version: string | null) => void) {}

  /** After a start: did the last update arrive? */
  start(expected: string | null): void {
    if (!expected) return
    this.remember(null)
    if (expected === app.getVersion()) { fs.rmSync(this.dir, { recursive: true, force: true }); return }
    this.state = { version: expected, name: expected, notes: '', phase: 'failed', done: 0, error: 'The new version could not be put in place. Try again, or download it yourself and install it over this one.' }
  }

  /** Quiet: no connection now simply means asking again later. */
  tick(): void {
    if (Date.now() - this.asked >= EVERY && (process.env.ORGANIZER_TEST ? process.env.ORGANIZER_UPDATES : app.isPackaged)) void this.check().catch(() => {})
  }

  async check(): Promise<string | null> {
    if (this.busy) return this.state!.name
    this.asked = Date.now()
    let release: any
    try {
      const response = await net.fetch(API, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000), credentials: 'omit' })
      if (response.status !== 404 && !response.ok) throw new Error()
      release = response.ok ? await response.json() : null
    } catch { throw new Error('GitHub did not answer, so the newest version is not known. Try again later.') }
    if (this.busy) return this.state!.name
    this.checkedAt = new Date().toISOString()
    this.found = offer(release, app.getVersion(), process.platform, process.arch)
    if (!this.found) this.state = null
    else if (this.state?.version !== this.found.version || this.state.phase !== 'failed') this.state = { version: this.found.version, name: this.found.name, notes: this.found.notes, phase: 'available', done: 0 }
    this.changed()
    return this.found?.name ?? null
  }

  private get busy(): boolean { return this.state?.phase === 'downloading' || this.state?.phase === 'installing' }

  async install(): Promise<void> {
    if (this.busy) return
    if (!this.found) await this.check()
    const next = this.found
    if (!next) return
    const set = (fields: Partial<Update>) => { this.state = { version: next.version, name: next.name, notes: next.notes, phase: 'downloading', done: 0, ...fields }; this.changed() }
    set({})
    try {
      const file = await this.fetch(next, (done) => set({ done }))
      set({ phase: 'installing', done: 1 })
      if (process.platform === 'darwin') await this.replaceMac(file, next.version)
      else if (process.platform === 'win32') {
        this.remember(next.version)
        await started(spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }))
      } else throw new Error('Updating works on Mac and Windows only.')
      app.quit()
    } catch (error) {
      this.remember(null)
      set({ phase: 'failed', error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  async openPage(): Promise<void> { await shell.openExternal(RELEASES) }

  private async fetch(next: Offer, progress: (done: number) => void): Promise<string> {
    const file = path.join(this.dir, next.file)
    fs.mkdirSync(this.dir, { recursive: true })
    for (const other of fs.readdirSync(this.dir)) if (other !== next.file) fs.rmSync(path.join(this.dir, other), { recursive: true, force: true })
    if (fs.existsSync(file) && await fileHash(file) === next.sha256) return file
    const part = `${file}.part`
    const hash = createHash('sha256')
    const out = await fs.promises.open(part, 'w')
    try {
      const stop = new AbortController()
      let quiet = setTimeout(() => stop.abort(), 60_000)
      const response = await net.fetch(next.url, { signal: stop.signal, credentials: 'omit' })
      if (!response.ok || !response.body) throw new Error()
      let got = 0, shown = 0
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(quiet); quiet = setTimeout(() => stop.abort(), 60_000)
        got += chunk.length
        if (got > next.size) throw new Error()
        hash.update(chunk)
        await out.writeFile(chunk)
        if (got / next.size - shown >= 0.01) progress(shown = got / next.size)
      }
      clearTimeout(quiet)
    } catch (error) {
      throw new Error((error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'There is not enough free space on this computer for the update.' : 'The download was interrupted. Check the connection and try again.')
    } finally { await out.close() }
    if (hash.digest('hex') !== next.sha256) { fs.rmSync(part, { force: true }); throw new Error('The download arrived damaged, so it was not used. Try again.') }
    fs.renameSync(part, file)
    return file
  }

  private async replaceMac(dmg: string, version: string): Promise<void> {
    const bundle = path.resolve(process.execPath, '../../..')
    const parent = path.dirname(bundle)
    if (!bundle.endsWith('.app') || bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) throw new Error('Move Postcard to your Applications folder first, open it there, and update again.')
    try { fs.accessSync(parent, fs.constants.W_OK) } catch {
      await shell.openPath(dmg)
      throw new Error('This account may not change the Applications folder. The new version is open now: drag it there yourself.')
    }
    const mount = path.join(this.dir, 'disk')
    const fresh = path.join(parent, `.Postcard-${version}.app`)
    fs.mkdirSync(mount, { recursive: true })
    fs.rmSync(fresh, { recursive: true, force: true })
    try {
      await run('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount])
      try { await run('/usr/bin/ditto', [path.join(mount, 'Postcard.app'), fresh]) } finally { await run('/usr/bin/hdiutil', ['detach', mount, '-force']).catch(() => {}) }
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh])
      const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(fresh, 'Contents/Info.plist')])
      if (stdout.trim() !== version) throw new Error('other version')
    } catch {
      fs.rmSync(fresh, { recursive: true, force: true })
      throw new Error('The new version could not be unpacked. Try again, or download it yourself.')
    }
    this.remember(version)
    await started(spawn('/bin/sh', ['-c', SWAP, 'sh', String(process.pid), bundle, fresh, path.join(parent, `.Postcard-${app.getVersion()}-old.app`)], { detached: true, stdio: 'ignore' }))
  }
}

function started(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((ok, no) => {
    child.once('spawn', () => { child.unref(); ok() })
    child.once('error', () => no(new Error('The installer could not be started. Try again, or download it yourself.')))
  })
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

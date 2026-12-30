/** Watches the export folder. Only reads: the owner's files are never moved, renamed or changed. */
import fs from 'node:fs'
import path from 'node:path'
import { closest } from '../shared/rules'
import type { InboxFolderState, InboxPhoto } from '../shared/types'
import type { Pictures } from './pictures'
import type { Store } from './store'
import { writeSafely } from './store'

const PHOTO = /\.(jpe?g|png|webp)$/i
/** Folders inside the chosen one are read too, this deep. */
const DEPTH = 3
const OTHER = /\.(heic|heif|tiff?|dng|cr[23]|nef|arw|raf|psd|avif)$/i
const SETTLED = 1500 // an export still being written is left for the next look

interface Known { size: number; mtime: number; id: string; w: number; h: number }

interface Found { root: string; file: string; folder: string; stat: fs.Stats }

/** Photo files in a folder and the folders inside it; `photo` is false for kinds that can't be used. */
export async function listPhotos(root: string, limit = Infinity): Promise<{ file: string; folder: string; photo: boolean }[]> {
  const out: { file: string; folder: string; photo: boolean }[] = []
  const read = async (dir: string, folder: string, depth: number) => {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (out.length >= limit) return
      if (entry.name.startsWith('.')) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // One closed folder further down should not hide the rest.
        if (depth < DEPTH) await read(file, folder ? `${folder}/${entry.name}` : entry.name, depth + 1).catch(() => {})
      } else if (PHOTO.test(entry.name)) out.push({ file, folder, photo: true })
      else if (OTHER.test(entry.name)) out.push({ file, folder, photo: false })
    }
  }
  await read(root, '', 0)
  return out
}

export class Inbox {
  private found: InboxPhoto[] = []
  private compared = ''
  busy = 0
  unsupported = 0
  private problems = new Map<string, string>()
  private older = new Map<string, number>()
  private known: Record<string, Known> = {}
  private watchers: fs.FSWatcher[] = []
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false
  private file: string

  constructor(private store: Store, private pictures: Pictures, private changed: () => void) {
    this.file = path.join(store.dir, 'inbox.json')
    try { this.known = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { /* first run */ }
  }

  /** What is in the folder, each marked when the library already holds the same picture. */
  get photos(): InboxPhoto[] {
    const used = this.store.photos.filter((p) => p.firstPosted || p.uses.length).map((p) => p.id)
    const key = `${used.length}|${used.at(-1)}`
    if (key !== this.compared) {
      this.compared = key
      for (const photo of this.found) photo.seenAs = closest(photo.id, used)
    }
    return this.found
  }

  watch(): void {
    for (const w of this.watchers) w.close()
    this.watchers = []
    for (const { path: folder } of this.store.config.inboxFolders) {
      try {
        const watcher = fs.watch(folder, { recursive: true }, () => this.soon(SETTLED + 300))
        watcher.on('error', () => { watcher.close(); this.watchers = this.watchers.filter((w) => w !== watcher) })
        this.watchers.push(watcher)
      } catch { /* looked at every minute as well */ }
    }
    this.soon(0)
  }

  /** The watched folders with a short name each, for the screen. */
  get folders(): InboxFolderState[] {
    const all = this.store.config.inboxFolders
    const base = (p: string) => path.basename(p) || p
    return all.map((f) => {
      const twin = all.some((o) => o.path !== f.path && base(o.path) === base(f.path))
      const parent = path.basename(path.dirname(f.path))
      return { ...f, name: twin && parent ? `${parent} / ${base(f.path)}` : base(f.path), found: this.found.filter((p) => p.root === f.path).length, older: this.older.get(f.path) ?? 0, problem: this.problems.get(f.path) ?? null }
    })
  }

  soon(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.scan(), ms)
  }

  stop(): void { for (const w of this.watchers) w.close(); if (this.timer) clearTimeout(this.timer) }

  async scan(): Promise<void> {
    if (this.running) { this.again = true; return }
    this.running = true
    try { await this.look() } finally {
      this.running = false
      this.busy = 0
      this.changed()
      if (this.again) { this.again = false; this.soon(200) }
    }
  }

  private async look(): Promise<void> {
    const roots = this.store.config.inboxFolders
    const files: Found[] = []
    const problems = new Map<string, string>()
    const older = new Map<string, number>()
    let unsupported = 0
    for (const { path: root, days } of roots) {
      const since = days ? Date.now() - days * 86400_000 : 0
      try {
        for (const f of await listPhotos(root)) {
          if (!f.photo) { unsupported++; continue }
          const stat = await fs.promises.stat(f.file).catch(() => null)
          if (!stat?.size) continue
          if (stat.mtimeMs < since) older.set(root, (older.get(root) ?? 0) + 1)
          else files.push({ root, file: f.file, folder: f.folder, stat })
        }
      } catch { problems.set(root, 'This folder can’t be opened. If it is on another drive, connect it.') }
    }
    this.problems = problems
    this.older = older
    this.unsupported = unsupported
    const fresh = files.filter(({ file, stat }) => { const k = this.known[file]; return !k || k.size !== stat.size || k.mtime !== stat.mtimeMs || !fs.existsSync(this.pictures.thumbPath(k.id)) })
    this.busy = fresh.length
    this.publish(files)
    for (const { file, stat } of fresh) {
      if (Date.now() - stat.mtimeMs < SETTLED) { this.soon(SETTLED); this.busy--; continue }
      try {
        const seen = await this.pictures.look(await fs.promises.readFile(file))
        this.pictures.keepThumb(seen)
        this.known[file] = { size: stat.size, mtime: stat.mtimeMs, id: seen.id, w: seen.w, h: seen.h }
      } catch { delete this.known[file]; this.unsupported++ }
      this.busy--
      this.publish(files)
    }
    // What was read is remembered while a drive is away, so nothing is read twice.
    const here = new Set(files.map((f) => f.file))
    const away = [...problems.keys()].map((root) => root + path.sep)
    for (const file of Object.keys(this.known)) if (!here.has(file) && !away.some((root) => file.startsWith(root))) delete this.known[file]
    writeSafely(this.file, JSON.stringify(this.known))
  }

  private publish(files: Found[]): void {
    const taken = new Set<string>()
    this.compared = ''
    this.found = files.flatMap(({ root, file, folder, stat }) => {
      const k = this.known[file]
      if (!k || k.mtime !== stat.mtimeMs || taken.has(k.id)) return []
      taken.add(k.id)
      return [{ id: k.id, root, path: file, name: path.basename(file), folder, exportedAt: stat.mtimeMs, w: k.w, h: k.h }]
    })
    this.changed()
  }
}

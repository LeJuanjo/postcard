/** Everything this computer knows, in plain JSON files. Works without any connection. */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS } from '../shared/rules'
import type { Doc, InboxFolder, Kind, Photo, Post, Settings, Skip, Theme, Wait } from '../shared/types'

export interface Config {
  inboxFolders: InboxFolder[]
  theme: Theme
  window: { x: number; y: number; width: number; height: number; maximized?: boolean } | null
  cloudUrl: string
  key: string | null
  rev: number
  launchAtLogin: boolean
  welcomed: boolean
  /** The keys made for a new online half, encrypted, until it is connected. */
  newKeys: string | null
  captionsLastRun: string | null
  importedPosts: string[]
  wait: Wait | null
  /** Alerts the owner put away, and until when. */
  hidden: Record<string, string>
  /** When an alert was last shown as a system notification. */
  notified: Record<string, string>
  /** The version being installed while the app restarts. */
  updating: string | null
}
const CONFIG: Config = { inboxFolders: [], theme: 'system', window: null, cloudUrl: '', key: null, rev: 0, launchAtLogin: true, welcomed: false, newKeys: null, captionsLastRun: null, importedPosts: [], wait: null, hidden: {}, notified: {}, updating: null }

interface Body extends Doc { [key: string]: any }
export interface Change { kind: Kind; id: string; body: Body }

export function writeSafely(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, file)
}

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

export class Store {
  config: Config
  private docs: Record<Kind, Map<string, Body>> = { post: new Map(), photo: new Map(), settings: new Map(), skip: new Map() }
  private dirty = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  /** Where the owner is, until settings are saved. */
  timezone = DEFAULT_SETTINGS.timezone
  onChange: (local: boolean) => void = () => {}

  constructor(readonly dir: string) {
    const { inboxFolder, ...config } = readJson(path.join(dir, 'config.json')) ?? {}
    this.config = { ...CONFIG, ...config }
    if (inboxFolder && !this.config.inboxFolders.length) this.config.inboxFolders = [{ path: inboxFolder, days: 0 }] // from version 1.0
    const file = path.join(dir, 'library.json')
    const saved = readJson(file) ?? readJson(`${file}.backup`)
    if (saved) {
      for (const kind of Object.keys(this.docs) as Kind[]) for (const body of saved.docs[kind] ?? []) this.docs[kind].set(body.id, body)
      this.dirty = new Set(saved.dirty)
      if (readJson(file)) fs.copyFileSync(file, `${file}.backup`)
      else this.config.rev = 0 // fetch everything again
    } else if (fs.existsSync(file)) {
      fs.renameSync(file, `${file}.unreadable-${Date.now()}`)
      this.config.rev = 0
    }
  }

  // ---- reading

  private live<T>(kind: Kind): T[] { return [...this.docs[kind].values()].filter((b) => !b.deleted) as unknown as T[] }
  get posts(): Post[] { return this.live<Post>('post') }
  get photos(): Photo[] { return this.live<Photo>('photo') }
  get skips(): string[] { return this.live<Skip>('skip').map((s) => s.id) }
  get settings(): Settings {
    const s = (this.docs.settings.get('main') ?? {}) as Partial<Settings>
    const d = { ...DEFAULT_SETTINGS, timezone: this.timezone }
    return { ...d, ...s, fallback: { ...d.fallback, ...s.fallback }, threads: { ...d.threads, ...s.threads }, captions: { ...d.captions, ...s.captions } }
  }
  get hasSettings(): boolean { return this.docs.settings.has('main') }
  post(id: string): Post | undefined { return this.pick('post', id) as Post | undefined }
  photo(id: string): Photo | undefined { return this.pick('photo', id) as Photo | undefined }
  private pick(kind: Kind, id: string) { const b = this.docs[kind].get(id); return b && !b.deleted ? b : undefined }

  // ---- changing

  put(kind: Kind, id: string, body: object): void {
    const before = this.docs[kind].get(id)
    // Always later than the version it replaces, even if this computer's clock runs behind.
    const at = Math.max(Date.now(), before?.updatedAt ? Date.parse(before.updatedAt) + 1 : 0)
    this.docs[kind].set(id, { ...body, id, updatedAt: new Date(at).toISOString() })
    this.dirty.add(`${kind}/${id}`)
    this.saveSoon()
    this.onChange(true)
  }
  patch(kind: Kind, id: string, fields: object): void {
    const before = this.docs[kind].get(id)
    if (before) this.put(kind, id, { ...before, ...fields })
  }
  setConfig(fields: Partial<Config>): void {
    Object.assign(this.config, fields)
    writeSafely(path.join(this.dir, 'config.json'), JSON.stringify(this.config, null, 1))
    this.onChange(false)
  }

  // ---- sharing

  changes(limit = 200): Change[] {
    return [...this.dirty].slice(0, limit).map((key) => {
      const cut = key.indexOf('/')
      const kind = key.slice(0, cut) as Kind
      const id = key.slice(cut + 1)
      return { kind, id, body: this.docs[kind].get(id)! }
    })
  }
  /** Everything is sent again, for example to a new online half. */
  markAll(): void {
    for (const kind of Object.keys(this.docs) as Kind[]) for (const id of this.docs[kind].keys()) this.dirty.add(`${kind}/${id}`)
    this.saveSoon()
  }
  receive(sent: Change[], docs: Change[], rev: number): Post[] {
    for (const c of sent) if (this.docs[c.kind].get(c.id)?.updatedAt === c.body.updatedAt) this.dirty.delete(`${c.kind}/${c.id}`)
    const changedPosts: Post[] = []
    for (const { kind, id, body } of docs) {
      const key = `${kind}/${id}`
      const taken = kind === 'post' && ['publishing', 'posted', 'unclear'].includes(body.status)
      if (this.dirty.has(key) && !taken) continue // edited here meanwhile; the next exchange sends it
      this.dirty.delete(key)
      const before = this.docs[kind].get(id)
      this.docs[kind].set(id, { ...body, id })
      if (kind === 'post' && before && before.status !== body.status) changedPosts.push({ ...body, id } as unknown as Post)
    }
    this.config.rev = rev
    writeSafely(path.join(this.dir, 'config.json'), JSON.stringify(this.config, null, 1))
    if (docs.length || sent.length) { this.saveSoon(); this.onChange(false) }
    return changedPosts
  }
  get hasChanges(): boolean { return this.dirty.size > 0 }

  // ---- saving

  private saveSoon(): void { this.timer ??= setTimeout(() => this.save(), 300) }
  save(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const docs = Object.fromEntries(Object.entries(this.docs).map(([kind, map]) => [kind, [...map.values()]]))
    writeSafely(path.join(this.dir, 'library.json'), JSON.stringify({ docs, dirty: [...this.dirty] }))
  }
}

/** The app's own actions, and the quiet work behind them: sharing, preparing photos, remixes, captions. */
import { app, clipboard, dialog, nativeTheme, Notification, safeStorage, shell, type BrowserWindow } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { alerts, countNights } from '../shared/alerts'
import { applyAnswer, buildTodo, claudeLink, INSTRUCTIONS, parseAnswer, PROMPT, TASK_PROMPT, type Answer, undescribed } from '../shared/captions'
import { bareSize, cleanBorder, innerOf, lookOf } from '../shared/frames'
import { altsOf, cleanFrame, closest, cleanHashtags, isSuggestion, MAX_SLIDES, MAX_SUGGESTIONS, postRatio, pickRemix, postTitle, problems, remixText, REPOST_TAG, waitsForText, whyNotReusable } from '../shared/rules'
import { aiPrompt, LINKS, steps } from '../shared/setup'
import { countPerDay, isUpcoming, nextFreeSlot, wallClock } from '../shared/schedule'
import type { Alert, AppState, CloudStatus, Photo, Post, Results, Settings, TextField, Theme } from '../shared/types'
import { Cloud, CloudError, download } from './cloud'
import { Inbox, listPhotos } from './inbox'
import { Pictures } from './pictures'
import { type Store, writeSafely } from './store'
import { Updates } from './updates'

const RESERVES = 2
/** After reordering or reframing an approved post, wait for the owner to finish before uploading. */
const EDITING = 15_000
/** A folder with more photos than this starts with the last month only. */
const MANY = 200
const EDITABLE = ['draft', 'approved', 'failed', 'reserve']
const PHOTO_ID = /^[0-9a-f]{64}$/
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/

export class Organizer {
  readonly inbox: Inbox
  private readonly updates: Updates
  private cloud: Cloud | null = null
  private status: CloudStatus | null = null
  private statusAt = 0
  private sync: AppState['sync'] = { state: 'off' }
  private uploading: string[] = []
  private importing: AppState['importing'] = null
  private workTimer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | null = null
  private todoTimer: NodeJS.Timeout | null = null
  private answerTimer: NodeJS.Timeout | null = null
  private here = new Set<string>()
  private ready = false
  private editedAt = new Map<string, number>()
  private seenAnswers = new Set<string>()
  private refused = { times: 0, status: 0, error: '' }
  private pending = false
  push: (state: AppState) => void = () => {}
  show: () => void = () => {}

  constructor(readonly store: Store, readonly pictures: Pictures, readonly captionsDir: string, readonly onlineDir: string, private window: () => BrowserWindow | null) {
    this.updates = new Updates(() => this.emit(), (updating) => store.setConfig({ updating }))
    this.inbox = new Inbox(store, pictures, () => { this.emit(); this.todoSoon() })
    if (!knownFolders().length) store.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || store.timezone
    store.onChange = (local) => { this.emit(); this.todoSoon(); if (local) this.workSoon(1200) }
  }

  start(): void {
    fs.mkdirSync(path.join(this.captionsDir, 'done'), { recursive: true })
    writeSafely(path.join(this.captionsDir, 'INSTRUCTIONS.md'), INSTRUCTIONS)
    for (const file of fs.readdirSync(path.join(this.pictures.dir, 'photos'))) this.here.add(file.replace('.jpg', ''))
    this.connectSaved()
    this.updates.start(this.store.config.updating)
    this.updates.tick()
    this.ready = true
    this.inbox.watch()
    this.workSoon(0)
    this.emit()
  }

  /** Called every minute, and when the window gets the focus. Asking the online half is spaced out
   *  when there is nothing to send, so its free database can sleep in between. */
  tick(focus = false): void {
    this.inbox.soon(0)
    this.readAnswers()
    this.updates.tick()
    this.notify()
    const quiet = (Date.now() - (this.sync.at ? Date.parse(this.sync.at) : 0)) / 60_000
    const patience = focus ? 1 : this.window()?.isFocused() ? 10 : 30
    if (!this.cloud || this.store.hasChanges || this.sync.state === 'error' || quiet >= patience) this.workSoon(0)
    this.emit()
  }

  private get now(): string { return wallClock(this.store.settings.timezone) }

  state(): AppState {
    const { store, inbox } = this
    return {
      version: app.getVersion(), platform: process.platform, ready: this.ready,
      posts: store.posts, photos: store.photos, settings: store.settings, skips: store.skips,
      inbox: inbox.photos, inboxFolders: inbox.folders, inboxUnsupported: inbox.unsupported, inboxBusy: inbox.busy,
      suggestedFolders: store.config.inboxFolders.length ? [] : knownFolders(),
      autopilot: knownFolders().length > 0 || store.photos.some((p) => p.source === 'autopilot'), onlineFolder: this.onlineDir,
      captionsFolder: this.captionsDir, captionsLastRun: store.config.captionsLastRun,
      hasKey: !!(store.config.key || store.config.newKeys), connected: !!this.cloud, cloudUrl: store.config.cloudUrl, sync: this.sync, uploading: [...this.uploading, ...(this.cloud ? [...this.editedAt.keys()] : [])], cloud: this.status,
      update: this.updates.state, updateChecked: this.updates.checkedAt,
      alerts: this.alerts(), importing: this.importing, launchAtLogin: store.config.launchAtLogin, theme: store.config.theme, welcomed: store.config.welcomed, here: [...this.here],
    }
  }
  // ---- what the owner should know ----------------------------------------------------------------

  private alerts(): Alert[] {
    const { store } = this
    const at = new Date()
    return alerts({ posts: store.posts, settings: store.settings, connected: !!this.cloud, cloud: this.status, refused: this.refused, wait: store.config.wait,
      captionsLastRun: store.config.captionsLastRun, update: this.updates.state, now: this.now, at })
      .filter((a) => !(a.canHide && store.config.hidden[a.id] > at.toISOString()))
  }

  hideAlert({ id }: { id: string }): void {
    const now = new Date().toISOString()
    const still = Object.entries(this.store.config.hidden).filter(([, until]) => until > now)
    this.store.setConfig({ hidden: { ...Object.fromEntries(still), [id]: new Date(Date.now() + 7 * 86400_000).toISOString() } })
  }

  /** Serious trouble also shows as a system notification, at most once a day each. */
  private notify(): void {
    if (this.window()?.isFocused()) return
    const { notified } = this.store.config
    const due = this.alerts().filter((a) => a.serious && !(Date.now() - Date.parse(notified[a.id]) < 86400_000))
    if (!due.length) return
    const now = new Date().toISOString()
    const recent = Object.entries(notified).filter(([, at]) => Date.now() - Date.parse(at) < 86400_000)
    this.store.setConfig({ notified: Object.fromEntries([...recent, ...due.map((a) => [a.id, now])]) })
    for (const a of due) this.note(a.title, a.text)
  }

  private note(title: string, body: string): void {
    if (!Notification.isSupported()) return
    const note = new Notification({ title, body })
    note.on('click', () => this.show())
    note.show()
  }

  /** Once a minute: whether the nightly captions still come. */
  countNight(): void {
    const before = this.store.config.wait
    const wait = countNights(before, this.pending, new Date())
    if (wait === before) return
    this.store.config.wait = wait
    if (wait?.night !== before?.night || wait?.missed !== before?.missed) this.store.setConfig({ wait })
  }

  /** Resolves to the newer version, or null when this is the newest. */
  checkUpdate(): Promise<string | null> { return this.updates.check() }

  async getUpdate(): Promise<void> {
    if (this.importing) throw new Error('Wait until the import has finished, then update.')
    this.store.save()
    await this.updates.install()
  }

  openReleases(): Promise<void> { return this.updates.openPage() }

  private emit(): void {
    this.pushTimer ??= setTimeout(() => { this.pushTimer = null; this.push(this.state()) }, 40)
  }

  // ---- posts -----------------------------------------------------------------------------------

  private editable(id: string): Post {
    const post = this.store.post(id)
    if (!post) throw new Error('This post no longer exists.')
    if (!EDITABLE.includes(post.status)) throw new Error('This post is already on its way to Instagram, so it can’t be changed.')
    return post
  }

  /** Keep our own copy of an inbox photo, so the post works even if the export is deleted. */
  private async adopt(id: string): Promise<void> {
    if (!PHOTO_ID.test(id)) throw new Error('Unknown photo')
    const known = this.store.photo(id)
    const inbox = this.inbox.photos.find((p) => p.id === id)
    if (!inbox) {
      if (!known) throw new Error('This photo is no longer in the export folder.')
      return
    }
    if (known && !known.dismissed && this.here.has(id)) return
    await this.pictures.keepCopy(id, await fs.promises.readFile(inbox.path))
    this.here.add(id)
    const same = inbox.seenAs ? this.store.photo(inbox.seenAs) : undefined
    this.store.put('photo', id, {
      w: inbox.w, h: inbox.h, source: 'inbox', subjects: same?.subjects ?? [], place: same?.place ?? '',
      firstPosted: known?.firstPosted ?? same?.firstPosted ?? null, sourceMediaId: known?.sourceMediaId ?? same?.sourceMediaId ?? null,
      uses: known?.uses ?? same?.uses ?? [], url: null,
    } satisfies Omit<Photo, 'id' | 'updatedAt'>)
  }

  async createPost({ photoIds, origin = 'new', scheduledAt = null }: { photoIds: string[]; origin?: 'new' | 'remix'; scheduledAt?: string | null }): Promise<string> {
    const ids = [...new Set(photoIds)].slice(0, MAX_SLIDES)
    if (!ids.length) throw new Error('Choose at least one photo.')
    for (const id of ids) await this.adopt(id)
    this.takeFromSuggestions(ids)
    const photos = ids.map((id) => this.store.photo(id)!)
    const id = randomUUID()
    const places = [...new Set(photos.map((p) => p.place).filter(Boolean))]
    this.store.put('post', id, blank({ photoIds: ids, origin, scheduledAt: scheduledAt && STAMP.test(scheduledAt) ? scheduledAt : null, place: places.length === 1 ? places[0] : '', alts: altsOf(photos), ...(origin === 'remix' ? { caption: `${REPOST_TAG} ` } : {}) }))
    return id
  }

  async addPhotos({ id, photoIds }: { id: string; photoIds: string[] }): Promise<void> {
    for (const photo of photoIds) await this.adopt(photo)
    const post = this.editable(id)
    const all = [...new Set([...post.photoIds, ...photoIds])]
    if (all.length > MAX_SLIDES) throw new Error(`A post can hold ${MAX_SLIDES} photos.`)
    this.savePost({ id, patch: { photoIds: all } })
  }

  savePost({ id, patch }: { id: string; patch: Partial<Post> }): void {
    const post = this.editable(id)
    const allowed: Partial<Post> = {}
    for (const key of ['photoIds', 'caption', 'hashtags', 'threadsText', 'alts', 'place', 'scheduledAt', 'frame'] as const)
      if (key in patch) (allowed as any)[key] = patch[key]
    if (allowed.hashtags) allowed.hashtags = cleanHashtags(allowed.hashtags)
    if (allowed.scheduledAt && !STAMP.test(allowed.scheduledAt)) throw new Error('Choose a date and a time.')
    // Emptying a field hands it back to the nightly captions.
    const typed = new Set(post.typed)
    for (const field of ['caption', 'hashtags', 'threadsText'] as TextField[]) {
      if (!(field in allowed)) continue
      const value = allowed[field]
      const empty = Array.isArray(value) ? !value.length : !value?.replace(REPOST_TAG, '').trim()
      if (empty) typed.delete(field)
      else typed.add(field)
      if (empty) allowed.captioned = false
    }
    allowed.typed = [...typed]
    if (post.suggested) allowed.suggested = false // now it is the owner's own
    if (allowed.photoIds) this.takeFromSuggestions(allowed.photoIds, id)
    if (allowed.frame) allowed.frame = cleanFrame(allowed.frame, allowed.photoIds ?? post.photoIds)
    const looks = (p: Pick<Post, 'photoIds' | 'frame'>) => JSON.stringify([p.photoIds, p.frame])
    if (looks({ ...post, ...allowed }) !== looks(post)) {
      allowed.images = []
      if (post.status !== 'draft') { this.editedAt.set(id, Date.now()); setTimeout(() => this.workSoon(0), EDITING + 100) }
    }
    if (post.status === 'failed') Object.assign(allowed, { status: 'draft', error: null, attempts: 0 })
    if (post.status === 'approved') {
      const problem = problems({ ...post, ...allowed })[0]
      if (problem) Object.assign(allowed, { status: 'draft', images: [] }) // never publish something Instagram would refuse
    }
    this.store.patch('post', id, allowed)
    // The photo keeps its description, for the next time it is shown.
    for (const photo of post.photoIds) {
      const alt = allowed.alts?.[photo]?.trim()
      if (alt && alt !== post.alts[photo]) this.store.patch('photo', photo, { alt })
    }
  }

  approve({ id, scheduledAt }: { id: string; scheduledAt?: string }): void {
    const post = this.editable(id)
    const problem = problems(post)[0]
    if (problem) throw new Error(problem)
    const when = scheduledAt ?? post.scheduledAt ?? nextFreeSlot(this.store.posts, this.store.settings, this.now, id)
    if (!when) throw new Error('Choose a date first. There are no posting days in Settings.')
    if (when < this.now) throw new Error('That time has passed. Choose a later one.')
    this.editedAt.delete(id)
    this.store.patch('post', id, { status: 'approved', scheduledAt: when, error: null, attempts: 0, suggested: false, origin: post.origin })
  }

  /** A photo the owner uses, or excludes, leaves the suggestions it was in. */
  private takeFromSuggestions(ids: string[], except?: string): void {
    for (const post of this.store.posts) {
      if (post.id === except || !isSuggestion(post)) continue
      const left = post.photoIds.filter((id) => !ids.includes(id))
      if (!left.length) this.deletePost({ id: post.id })
      else if (left.length < post.photoIds.length) this.store.patch('post', post.id, { photoIds: left })
    }
  }

  /** Removes the ideas nobody touched. Their photos were free all along. */
  clearSuggestions(): void { for (const p of this.store.posts.filter(isSuggestion)) this.deletePost({ id: p.id }) }

  unapprove({ id }: { id: string }): void { this.editable(id); this.store.patch('post', id, { status: 'draft', images: [] }) }

  deletePost({ id }: { id: string }): void {
    const post = this.editable(id)
    this.store.put('post', id, { deleted: true, status: post.status, origin: post.origin, photoIds: [], images: [], createdAt: post.createdAt })
  }

  move({ id, scheduledAt }: { id: string; scheduledAt: string }): void {
    if (scheduledAt < this.now) throw new Error('That day has passed.')
    this.savePost({ id, patch: { scheduledAt } })
  }

  swapDates({ a, b }: { a: string; b: string }): void {
    const [x, y] = [this.editable(a), this.editable(b)]
    if (!isUpcoming(x) || !isUpcoming(y)) throw new Error('Only upcoming posts can trade places.')
    this.store.patch('post', a, { scheduledAt: y.scheduledAt })
    this.store.patch('post', b, { scheduledAt: x.scheduledAt })
  }

  async postNow({ id, confirmed }: { id: string; confirmed?: boolean }): Promise<{ ask?: string[]; permalink?: string; test?: boolean }> {
    const post = this.editable(id)
    if (!this.cloud) throw new Error('Connect the online half in Settings first. It does the posting.')
    if (waitsForText(post)) throw new Error('Write a caption first.')
    const problem = problems(post)[0]
    if (problem) throw new Error(problem)
    const settings = this.store.settings
    const today = this.now.slice(0, 10)
    const count = countPerDay(this.store.posts.filter((p) => !isUpcoming(p)), settings, id).get(today) ?? 0
    const ask: string[] = []
    if (count >= settings.maxPerDay) ask.push(`You already posted ${count === 1 ? 'once' : `${count} times`} today.`)
    const bare = undescribed(post).length
    if (bare) ask.push(`${post.photoIds.length === 1 ? 'The photo has' : bare === 1 ? 'One photo has' : `${bare} photos have`} no description yet, so people who use a screen reader won’t know what ${bare === 1 ? 'it shows' : 'they show'}. Afterwards a description can only be added in Instagram itself.`)
    if (ask.length && !confirmed) return { ask }
    const before = { status: post.status, scheduledAt: post.scheduledAt }
    this.editedAt.delete(id)
    this.store.patch('post', id, { status: 'approved', scheduledAt: this.now, error: null, attempts: 0, suggested: false })
    try {
      await this.work()
      const ready = this.store.post(id)
      if (ready?.status === 'posted') return { permalink: ready.permalink }
      if (!ready?.images.length) throw new Error(this.sync.error ?? 'The photos could not be uploaded. Try again.')
      const result = await this.cloud.publish(id)
      await this.exchange()
      if (result.action === 'test') { this.store.patch('post', id, before); return { test: true } }
      if (result.action !== 'posted') throw new Error(result.error ?? 'Instagram did not accept the post.')
      return { permalink: result.permalink }
    } catch (error) {
      await this.exchange().catch(() => {})
      const after = this.store.post(id)
      if (after?.status === 'approved') this.store.patch('post', id, before)
      throw error
    }
  }

  async resolve({ id, outcome }: { id: string; outcome: 'posted' | 'retry' }): Promise<void> {
    if (!this.cloud) throw new Error('Connect the online half first.')
    await this.cloud.resolve(id, outcome)
    await this.exchange()
  }

  // ---- fallback -----------------------------------------------------------------------------------

  skipDay({ day, skip }: { day: string; skip: boolean }): void { this.store.put('skip', day, skip ? {} : { deleted: true }) }

  swapFiller({ id }: { id: string }): void {
    const post = this.store.post(id)
    if (post?.status !== 'reserve') throw new Error('This remix is no longer waiting.')
    const theme = post.caption.split('\n')[0].replace(REPOST_TAG, '').trim().toLowerCase()
    const others = this.store.posts.filter((p) => p.id !== id)
    const used = new Set(post.photoIds)
    const today = this.now.slice(0, 10)
    const pick = pickRemix(this.store.photos.filter((p) => !used.has(p.id)), others, this.store.settings, today, [theme])
      ?? pickRemix(this.store.photos, others, this.store.settings, today, [theme])
    if (!pick || (pick.photos.length === used.size && pick.photos.every((p) => used.has(p.id)))) throw new Error('There is no other remix to offer yet. More older photos in the library would help.')
    this.store.put('post', id, blank({ ...remixText(pick.theme, pick.photos, this.store.settings), photoIds: pick.photos.map((p) => p.id), origin: 'remix', status: 'reserve', createdAt: post.createdAt, alts: altsOf(pick.photos) }))
  }

  private keepReserves(): void {
    const { store } = this
    if (this.cloud && this.sync.state !== 'ok') return // first see what the other computer prepared
    const today = this.now.slice(0, 10)
    const photos = new Map(store.photos.map((p) => [p.id, p]))
    const reserves = store.posts.filter((p) => p.status === 'reserve')
    for (const post of reserves) {
      const fine = store.settings.fallback.enabled && post.photoIds.every((id) => { const p = photos.get(id); return p && !whyNotReusable(p, store.settings, today) })
      if (!fine) this.deletePost({ id: post.id })
    }
    if (!store.settings.fallback.enabled) return
    for (let n = store.posts.filter((p) => p.status === 'reserve').length; n < RESERVES; n++) {
      const pick = pickRemix(store.photos.filter((p) => this.here.has(p.id)), store.posts, store.settings, today)
      if (!pick) return
      store.put('post', randomUUID(), blank({ ...remixText(pick.theme, pick.photos, store.settings), photoIds: pick.photos.map((p) => p.id), alts: altsOf(pick.photos), origin: 'remix', status: 'reserve' }))
    }
  }

  // ---- photos ----------------------------------------------------------------------------------------

  savePhoto({ id, patch }: { id: string; patch: Partial<Photo> }): void {
    const allowed: Partial<Photo> = {}
    if (patch.subjects) allowed.subjects = [...new Set(patch.subjects.map((s) => s.trim().toLowerCase()).filter(Boolean))]
    if (typeof patch.place === 'string') allowed.place = patch.place.trim()
    if (typeof patch.alt === 'string') allowed.alt = patch.alt.trim().slice(0, 1000)
    this.store.patch('photo', id, allowed)
  }

  dismiss({ ids, dismissed }: { ids: string[]; dismissed: boolean }): void {
    if (dismissed) this.takeFromSuggestions(ids)
    for (const id of ids) {
      const known = this.store.photo(id)
      const inbox = this.inbox.photos.find((p) => p.id === id)
      if (known) this.store.patch('photo', id, { dismissed })
      else if (inbox && dismissed) this.store.put('photo', id, { w: inbox.w, h: inbox.h, source: 'inbox', subjects: [], place: '', firstPosted: null, sourceMediaId: null, uses: [], url: null, dismissed: true })
    }
  }

  /** Photos dropped onto the window are copied into an inbox folder; the originals stay put.
   *  A dropped folder is watched from then on. */
  async dropFiles({ paths, folder: wanted }: { paths: string[]; folder?: string }): Promise<{ photos: number; folders: number }> {
    let folders = 0
    const files: string[] = []
    for (const p of paths) {
      if ((await fs.promises.stat(p).catch(() => null))?.isDirectory()) { await this.addInbox({ folder: p }); folders++ }
      else if (/\.(jpe?g|png|webp)$/i.test(p)) files.push(p)
    }
    if (!files.length) {
      if (folders) return { photos: 0, folders }
      throw new Error('Only JPG, PNG and WebP photos can be added, or a folder of them.')
    }
    const watched = this.store.config.inboxFolders
    const folder = (watched.find((f) => f.path === wanted) ?? watched[0])?.path
    if (!folder) throw new Error('Add an inbox folder first.')
    let photos = 0
    for (const from of files) {
      if (watched.some((f) => inside(f.path, from))) continue // already in the inbox
      const { name, ext } = path.parse(from)
      let to = path.join(folder, name + ext)
      for (let i = 2; fs.existsSync(to); i++) to = path.join(folder, `${name} ${i}${ext}`)
      await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL)
      const now = new Date()
      await fs.promises.utimes(to, now, now).catch(() => {}) // new here, even if the photo is old
      photos++
    }
    this.inbox.soon(0)
    return { photos, folders }
  }

  // ---- settings and connections --------------------------------------------------------------------------

  saveSettings(patch: Partial<Settings>): void {
    const before = this.store.settings
    const next = { ...before, ...patch }
    new Intl.DateTimeFormat('en', { timeZone: next.timezone }) // throws for an unknown zone
    if (next.publishing === 'live' && before.publishing !== 'live' && !this.status?.instagram.connected) throw new Error('Connect Instagram first.')
    next.border = cleanBorder(next.border)
    this.store.put('settings', 'main', next)
    // Slides already online are made again, a little later, so trying a few frames uploads only the last.
    const again = this.store.posts.filter((p) => ['approved', 'reserve'].includes(p.status) && JSON.stringify(lookOf(p, before)) !== JSON.stringify(lookOf(p, next)))
    for (const p of again) {
      this.editedAt.set(p.id, Date.now())
      if (p.images.length) this.store.patch('post', p.id, { images: [] })
    }
    if (again.length) setTimeout(() => this.workSoon(0), EDITING + 100)
  }

  /** Watch one more folder. Returns what was decided, or null when the owner changed their mind. */
  async addInbox({ folder, instead }: { folder?: string; instead?: string } = {}): Promise<{ name: string; days: number } | null> {
    const picked = folder ?? (await this.pickFolder('Choose a folder with finished photos'))
    if (!picked) return null
    const chosen = path.resolve(picked)
    if (!(await fs.promises.stat(chosen).catch(() => null))?.isDirectory()) throw new Error('That folder can’t be opened.')
    const all = this.store.config.inboxFolders
    const others = all.filter((f) => f.path !== instead)
    const outer = others.find((f) => f.path === chosen || inside(f.path, chosen))
    if (outer) throw new Error(outer.path === chosen ? 'This folder is already in your inbox.' : `This folder is already read as part of “${path.basename(outer.path)}”.`)
    const days = (await listPhotos(chosen, MANY + 1).catch(() => [])).length > MANY ? 30 : 0
    // A folder around one already watched takes its place, so no photo is listed twice.
    const at = all.findIndex((f) => f.path === instead)
    const next = others.filter((f) => !inside(chosen, f.path))
    next.splice(at >= 0 ? Math.min(at, next.length) : next.length, 0, { path: chosen, days })
    this.store.setConfig({ inboxFolders: next })
    this.inbox.watch()
    return { name: path.basename(chosen) || chosen, days }
  }

  setInbox({ path: folder, days }: { path: string; days: number }): void {
    if (![0, 1, 7, 30, 365].includes(days)) throw new Error('Choose a period from the list.')
    this.store.setConfig({ inboxFolders: this.store.config.inboxFolders.map((f) => (f.path === folder ? { ...f, days } : f)) })
    this.inbox.soon(0)
  }

  /** Stop watching. Nothing in the folder changes, and posts keep their own copies. */
  removeInbox({ path: folder }: { path: string }): void {
    this.store.setConfig({ inboxFolders: this.store.config.inboxFolders.filter((f) => f.path !== folder) })
    this.inbox.watch()
  }

  /** How earlier posts did. Kept for an hour, so looking again costs nothing. */
  async results({ fresh }: { fresh?: boolean } = {}): Promise<Results> {
    const file = path.join(this.store.dir, 'results.json')
    let kept: Results | null = null
    try { kept = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* never fetched */ }
    if (!kept || fresh || (this.cloud && Date.now() - Date.parse(kept.at) > 3600_000)) {
      if (!this.cloud) throw new Error('Connect the online half in Settings first. It reads the numbers from Instagram.')
      const seen = await this.cloud.feed()
      const title = (caption: string) => caption.split('\n').find((l) => l.trim())?.trim().slice(0, 120) ?? ''
      kept = { at: new Date().toISOString(), posts: seen.map((p) => ({ id: p.id, date: p.date, permalink: p.permalink, title: title(p.caption), likes: p.likes, comments: p.comments, subjects: [] })) }
      writeSafely(file, JSON.stringify(kept))
    }
    // Pictures and subjects come from the library as it is now, so new tags count at once.
    const { photos, posts } = this.store
    const own = new Map(posts.filter((p) => p.mediaId).map((p) => [p.mediaId, p.photoIds]))
    const byId = new Map(photos.map((p) => [p.id, p]))
    const old = new Map<string, Photo[]>()
    for (const p of photos) if (p.sourceMediaId) old.set(p.sourceMediaId, [...(old.get(p.sourceMediaId) ?? []), p])
    return { at: kept.at, posts: kept.posts.map((p) => {
      const list = own.get(p.id)?.flatMap((id) => byId.get(id) ?? []) ?? old.get(p.id) ?? []
      return { ...p, photoId: list[0]?.id, subjects: [...new Set(list.flatMap((x) => x.subjects))] }
    }) }
  }

  private async pickFolder(title: string): Promise<string | null> {
    if (process.env.ORGANIZER_TEST_FOLDER) return process.env.ORGANIZER_TEST_FOLDER
    const options = { title, message: title, properties: ['openDirectory' as const, 'createDirectory' as const] }
    const w = this.window()
    const result = await (w ? dialog.showOpenDialog(w, options) : dialog.showOpenDialog(options))
    return result.canceled ? null : result.filePaths[0]
  }

  private connectSaved(): void {
    const { cloudUrl, key } = this.store.config
    if (!cloudUrl || !key) return
    // Up to 1.4.1 the page on Vercel's dashboard was accepted too. Ask again, and keep the key.
    try { Cloud.address(cloudUrl) } catch { this.store.setConfig({ cloudUrl: '', rev: 0 }); return }
    try { this.cloud = new Cloud(cloudUrl, safeStorage.decryptString(Buffer.from(key, 'base64'))); this.sync = { state: 'busy' } } catch { this.sync = { state: 'error', error: 'Connect again in Settings: the saved key can’t be read.' } }
  }

  /** Without a key, the one this app made for the new online half is used, or the one it still has. */
  async connect({ url, key: typed }: { url: string; key?: string }): Promise<void> {
    const key = typed?.trim() || this.newKeys()?.app || (this.store.config.key ? this.showKey() : '')
    if (!key) throw new Error('Enter the key too. On a computer that is already connected: Settings > Online half > Copy key.')
    let address: string
    try { address = Cloud.address(url) } catch (e) { throw e instanceof CloudError ? e : new Error('That address doesn’t look right.') }
    const cloud = new Cloud(address, key)
    this.status = await cloud.status().catch((e) => { throw e instanceof CloudError && !e.status && !e.message.startsWith('Vercel') ? new Error('Nothing answered at that address. Use the main address of the project, such as my-project.vercel.app, and check your internet connection.') : e })
    this.statusAt = Date.now()
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can’t store the key safely.')
    if (address !== this.store.config.cloudUrl) this.store.markAll()
    this.store.setConfig({ cloudUrl: address, key: safeStorage.encryptString(key).toString('base64'), rev: 0 })
    this.cloud = cloud
    this.sync = { state: 'busy' }
    this.refused = { times: 0, status: 0, error: '' }
    fs.rmSync(path.join(this.onlineDir, 'keys.env'), { force: true })
    this.store.setConfig({ newKeys: null })
    await this.work()
    // A new online half has to know the time zone; one that is in use already sent its settings.
    if (this.sync.state === 'ok' && !this.store.hasSettings) this.store.put('settings', 'main', this.store.settings)
  }

  disconnect(): void {
    this.cloud = null
    this.status = null
    this.sync = { state: 'off' }
    this.store.setConfig({ key: null, cloudUrl: '', rev: 0 })
  }

  async refreshStatus(): Promise<void> {
    if (!this.cloud) return
    this.statusAt = Date.now()
    this.status = await this.cloud.status()
    this.emit()
  }

  /** Hands a pasted access token to the online half, which checks it and keeps it. */
  async useToken({ which, token }: { which: 'instagram' | 'threads'; token: string }): Promise<string> {
    if (!this.cloud) throw new Error('Connect the online half first.')
    if (which !== 'instagram' && which !== 'threads') throw new Error('Not allowed.')
    const username = await this.cloud.useToken(which, String(token))
    await this.refreshStatus()
    return username
  }

  async linkThreads(): Promise<void> {
    if (!this.cloud) throw new Error('Connect the online half first.')
    const link = await this.cloud.threadsLink()
    if (!/^https:\/\/(www\.)?threads\.(net|com)\//.test(link)) throw new Error('Unexpected login address.')
    await shell.openExternal(link)
    this.statusAt = 0
  }

  setTheme({ theme }: { theme: Theme }): void { this.store.setConfig({ theme }); nativeTheme.themeSource = theme }
  setLaunchAtLogin({ on }: { on: boolean }): void { this.store.setConfig({ launchAtLogin: on }); applyLogin(on) }
  finishWelcome(): void { this.store.setConfig({ welcomed: true }) }
  copyText({ text }: { text: string }): void { clipboard.writeText(String(text).slice(0, 20_000)) }

  // ---- a new online half -----------------------------------------------------------------------------

  private newKeys(): { app: string; cron: string } | null {
    try { return JSON.parse(safeStorage.decryptString(Buffer.from(this.store.config.newKeys!, 'base64'))) } catch { return null }
  }

  /** Put the online half's files in a folder of their own, ready to go to Vercel. Doing it again
   *  updates the files and keeps the folder's link with Vercel. */
  prepareOnline(): string {
    const from = app.isPackaged ? path.join(process.resourcesPath, 'online') : path.join(app.getAppPath(), '..', 'cloud')
    fs.mkdirSync(this.onlineDir, { recursive: true })
    for (const name of ['api', 'organizer']) {
      fs.rmSync(path.join(this.onlineDir, name), { recursive: true, force: true })
      fs.cpSync(path.join(from, name), path.join(this.onlineDir, name), { recursive: true, filter: (f) => !f.includes('__pycache__') })
    }
    for (const name of ['requirements.txt', 'pyproject.toml', 'vercel.json', '.vercelignore']) fs.copyFileSync(path.join(from, name), path.join(this.onlineDir, name))
    if (!this.cloud) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can’t store the key safely.')
      const keys = this.newKeys() ?? { app: randomBytes(32).toString('base64url'), cron: randomBytes(32).toString('base64url') }
      this.store.setConfig({ newKeys: safeStorage.encryptString(JSON.stringify(keys)).toString('base64') })
      fs.writeFileSync(path.join(this.onlineDir, 'keys.env'), `APP_KEY=${keys.app}\nCRON_SECRET=${keys.cron}\n`, { mode: 0o600 })
    }
    return this.onlineDir
  }

  copyAiPrompt(): void {
    this.prepareOnline()
    const state = this.state()
    clipboard.writeText(aiPrompt({ platform: process.platform, online: this.onlineDir, captions: this.captionsDir, steps: steps(state) }))
  }

  /** The key in use, or before connecting the one this app made. Only read when the owner asks to see it. */
  showKey(): string {
    const { key } = this.store.config
    const own = key ? safeStorage.decryptString(Buffer.from(key, 'base64')) : this.newKeys()?.app
    if (!own) throw new Error('There is no key yet. Press “Prepare the files” in the setup guide first.')
    return own
  }

  copyKey(): void { clipboard.writeText(this.showKey()) }

  copyPrompt(): void { clipboard.writeText(PROMPT(this.captionsDir)) }

  /** Opens the Claude app with the request filled in; the owner presses Enter there. 'now' writes the waiting
   *  captions, 'nightly' makes the scheduled task. */
  async askClaude({ to }: { to: 'now' | 'nightly' }): Promise<'opened' | 'nothing' | 'missing'> {
    if (to === 'now' && !this.writeTodo()) return 'nothing'
    if (!app.getApplicationNameForProtocol('claude://')) return 'missing'
    await shell.openExternal(claudeLink(to === 'now' ? PROMPT(this.captionsDir) : TASK_PROMPT(this.captionsDir), this.captionsDir))
    // The answers are on their way: look for them more often than once a minute.
    if (this.answerTimer) clearInterval(this.answerTimer)
    const until = Date.now() + 45 * 60_000
    this.answerTimer = setInterval(() => { this.readAnswers(); if (Date.now() > until) clearInterval(this.answerTimer!) }, 5000)
    return 'opened'
  }

  async openFolder({ which, id, folder: path_ }: { which: 'inbox' | 'captions' | 'online' | 'photo'; id?: string; folder?: string }): Promise<void> {
    if (which === 'photo') { const p = this.inbox.photos.find((x) => x.id === id); if (p) shell.showItemInFolder(p.path); return }
    const folder = which === 'inbox' ? this.store.config.inboxFolders.find((f) => f.path === path_)?.path : which === 'online' ? this.onlineDir : this.captionsDir
    if (folder) await shell.openPath(folder)
  }
  async openLink({ url }: { url: string }): Promise<void> {
    if ((Object.values(LINKS) as string[]).includes(url) || /^https:\/\/(www\.)?(instagram\.com|threads\.net|threads\.com)\//.test(url)) await shell.openExternal(url)
  }

  // ---- imports ---------------------------------------------------------------------------------------------

  private async addOld(data: Uint8Array, fields: Partial<Photo>, use: Photo['uses'], id?: string): Promise<void> {
    const seen = await this.pictures.look(data)
    const own = id ?? seen.id
    const match = closest(own, this.store.photos.filter((p) => !p.dismissed).map((p) => p.id))
    const known = match ? this.store.photo(match)! : null
    const target = match ?? own
    if (!this.here.has(target)) { await this.pictures.keepCopy(target, data); this.here.add(target) }
    const uses = [...(known?.uses ?? [])]
    for (const u of use) if (!uses.some((x) => x.date === u.date && x.kind === u.kind && x.post === u.post)) uses.push(u)
    this.store.put('photo', target, {
      w: seen.w, h: seen.h, source: 'feed', url: null, ...known, ...fields,
      subjects: known?.subjects.length ? known.subjects : fields.subjects ?? [], place: known?.place || fields.place || '',
      firstPosted: [known?.firstPosted, fields.firstPosted].filter(Boolean).sort()[0] ?? null,
      sourceMediaId: known?.sourceMediaId ?? fields.sourceMediaId ?? null,
      sourceIndex: known?.sourceMediaId && known.sourceMediaId !== fields.sourceMediaId ? known.sourceIndex : fields.sourceIndex ?? known?.sourceIndex, uses: uses.sort((a, b) => a.date.localeCompare(b.date)),
    })
  }

  /** Bring older Instagram posts into the library. Can be stopped and continued at any point. */
  async importFeed(): Promise<{ added: number; missed: number }> {
    if (!this.cloud) throw new Error('Connect the online half first.')
    if (this.importing) throw new Error('An import is already running.')
    this.importing = { done: 0, total: 0 }
    this.emit()
    let missed = 0
    const start = this.store.photos.length
    try {
      const done = new Set(this.store.config.importedPosts)
      const own = new Set(this.store.posts.map((p) => p.mediaId))
      const posts = (await this.cloud.feed()).filter((p) => !done.has(p.id) && !own.has(p.id)).sort((a, b) => a.date.localeCompare(b.date))
      this.importing.total = posts.length
      for (const post of posts) {
        try {
          for (const [sourceIndex, url] of post.urls.entries())
            await this.addOld(await download(url), { source: 'feed', firstPosted: post.date, sourceMediaId: post.id, sourceIndex, likes: post.likes + post.comments * 2 }, [{ date: post.date, kind: 'original', post: post.permalink ?? post.id }])
          this.store.setConfig({ importedPosts: [...this.store.config.importedPosts, post.id] })
        } catch { missed++ }
        this.importing.done++
        this.emit()
      }
    } finally { this.importing = null; this.emit() }
    this.workSoon(0)
    return { added: this.store.photos.length - start, missed }
  }

  /** Bring over what the autopilot on this computer knows. Its files are only read. */
  async importAutopilot({ folder }: { folder?: string } = {}): Promise<{ photos: number; drafts: number } | null> {
    const root = folder ?? (await this.pickFolder('Choose the autopilot’s project folder'))
    if (!root) return null
    if (this.importing) throw new Error('An import is already running.')
    const json = (file: string) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '')) } catch { return null } }
    const index = json('library/index.json')
    const queue = json('queue.json')
    if (!index?.photos && !queue?.posts) throw new Error('This folder has no autopilot library in it.')
    const entries = Object.values((index?.photos ?? {}) as Record<string, any>)
    this.importing = { done: 0, total: entries.length }
    let photos = 0
    let drafts = 0
    try {
      for (const e of entries) {
        this.importing.done++
        this.emit()
        if (!PHOTO_ID.test(e.id)) continue
        const data = await fs.promises.readFile(path.join(root, 'library', 'photos', `${e.id}.jpg`)).catch(() => null)
        if (!data) continue
        await this.addOld(data, { source: 'autopilot', subjects: e.subjects ?? [], place: e.place ?? '', firstPosted: e.first_posted ?? null, sourceMediaId: e.source_media_id ?? null },
          (e.uses ?? []).filter((u: any) => u?.date && u?.kind).map((u: any) => ({ date: u.date, kind: u.kind, post: u.post ?? '' })), e.id)
        photos++
      }
      for (const q of (queue?.posts ?? []) as any[]) {
        const id = `autopilot-${String(q.id).replace(/[^\w-]/g, '')}`
        if (q.status !== 'queued' || this.store.post(id)) continue
        const ids: string[] = []
        const alts: Record<string, string> = {}
        for (const [i, file] of (q.files as string[]).entries()) {
          const full = path.resolve(root, 'inbox', file)
          if (!full.startsWith(path.resolve(root, 'inbox') + path.sep)) continue
          const data = await fs.promises.readFile(full).catch(() => null)
          if (!data) continue
          const seen = await this.pictures.look(data)
          await this.pictures.keepCopy(seen.id, data)
          this.here.add(seen.id)
          if (!this.store.photo(seen.id)) this.store.put('photo', seen.id, { w: seen.w, h: seen.h, source: 'autopilot', subjects: [], place: q.place ?? '', firstPosted: null, sourceMediaId: null, uses: [], url: null })
          ids.push(seen.id)
          if (q.alt_texts?.[i]) alts[seen.id] = q.alt_texts[i]
        }
        if (!ids.length) continue
        const lines = String(q.caption ?? '').trimEnd().split('\n')
        const tagLine = lines.at(-1)?.trim().startsWith('#') ? lines.pop()! : ''
        this.store.put('post', id, blank({ photoIds: ids, alts, caption: lines.join('\n').trim(), hashtags: cleanHashtags(tagLine), threadsText: q.threads_text ?? '', place: q.place ?? '', captioned: true, suggested: true }))
        drafts++
      }
    } finally { this.importing = null; this.emit() }
    return { photos, drafts }
  }

  // ---- nightly captions ----------------------------------------------------------------------------------------

  private todoSoon(): void { this.todoTimer ??= setTimeout(() => { this.todoTimer = null; this.writeTodo() }, 800) }

  private unused() {
    const inPosts = new Set(this.store.posts.flatMap((p) => p.photoIds))
    return this.inbox.photos.filter((p) => !inPosts.has(p.id) && !p.seenAs && !this.store.photo(p.id)?.dismissed)
  }

  /** Returns whether there is anything to write. */
  private writeTodo(): boolean {
    const file = path.join(this.captionsDir, 'todo.json')
    const todo = buildTodo({ posts: this.store.posts, photos: this.store.photos, inbox: this.unused(), settings: this.store.settings },
      { post: (id) => this.pictures.copyPath(id), inbox: (p) => this.pictures.thumbPath(p.id), has: (id) => this.here.has(id) }, '')
    this.pending = todo.posts.length + todo.untagged.length > 0
    if (!this.pending && this.store.config.wait) this.store.setConfig({ wait: null })
    const some = this.pending || todo.unusedPhotos.length > 0
    const body = JSON.stringify({ ...todo, written: new Date().toISOString() }, null, 2)
    const strip = (s: string) => s.replace(/"written": "[^"]*"/, '')
    try { if (strip(fs.readFileSync(file, 'utf8')) === strip(body)) return some } catch { /* not there yet */ }
    writeSafely(file, body)
    return some
  }

  readAnswers(): void {
    const done = path.join(this.captionsDir, 'done')
    let files: string[]
    try { files = fs.readdirSync(done).filter((f) => f.endsWith('.json')) } catch { return }
    for (const name of files) {
      const file = path.join(done, name)
      let answer: Answer
      try {
        const stat = fs.statSync(file)
        const key = `${name}:${stat.mtimeMs}`
        if (stat.size > 1_000_000 || this.seenAnswers.has(key)) continue
        try { answer = parseAnswer(fs.readFileSync(file, 'utf8')) } catch {
          if (Date.now() - stat.mtimeMs > 60_000) { this.seenAnswers.add(key); this.put(file, 'not-readable') }
          continue // perhaps still being written
        }
      } catch { continue }
      void this.applyFile(path.parse(name).name, answer).catch(() => {})
      this.put(file, 'applied')
      this.store.setConfig({ captionsLastRun: new Date().toISOString(), wait: null })
    }
  }
  private put(file: string, folder: string): void {
    const to = path.join(this.captionsDir, folder, `${new Date().toISOString().slice(0, 10)} ${path.basename(file)}`)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.rmSync(to, { force: true })
    fs.renameSync(file, to)
  }

  private async applyFile(name: string, answer: Answer): Promise<void> {
    if (name.startsWith('suggest-') && answer.photoIds?.length && this.store.posts.filter(isSuggestion).length < MAX_SUGGESTIONS) {
      const free = new Set(this.unused().map((p) => p.id))
      const photoIds = answer.photoIds.filter((id) => free.has(id))
      if (photoIds.length) {
        const id = await this.createPost({ photoIds })
        this.store.patch('post', id, { ...applyAnswer(this.store.post(id)!, answer), suggested: true })
      }
    }
    for (const [id, about] of Object.entries(answer.photos ?? {})) {
      const photo = this.store.photo(id)
      if (!photo) continue
      const patch: Partial<Photo> = {}
      if (!photo.subjects.length && about.subjects?.length) patch.subjects = about.subjects
      if (!photo.place && (about.place ?? answer.place)) patch.place = about.place ?? answer.place
      if (!photo.alt && about.alt) patch.alt = about.alt
      if (Object.keys(patch).length) this.store.patch('photo', id, patch)
    }
    const post = this.store.post(name)
    if (post) {
      const patch = applyAnswer(post, answer)
      if (Object.keys(patch).length) this.store.patch('post', name, patch)
    }
  }

  // ---- behind the scenes ------------------------------------------------------------------------------------------

  workSoon(ms: number): void {
    if (this.workTimer) clearTimeout(this.workTimer)
    this.workTimer = setTimeout(() => void this.work().catch(() => {}), ms)
  }

  private current: Promise<void> | null = null
  private next: Promise<void> | null = null
  /** One round: exchange changes, move photos up and down, keep remixes ready.
   *  A call during a round waits for one more, so its own changes are always included. */
  work(): Promise<void> {
    if (!this.current) {
      this.current = this.round().finally(() => { this.current = null; this.uploading = []; this.emit() })
      return this.current
    }
    this.next ??= this.current.then(() => { this.next = null; return this.work() })
    return this.next
  }

  private async round(): Promise<void> {
    try {
      if (!this.cloud) { this.keepReserves(); await this.findFrames(); return }
      await this.exchange()
      this.keepReserves()
      await this.fetchMissing()
      await this.prepare()
      await this.findFrames()
      await this.backUpPhotos()
      if (this.store.hasChanges) await this.exchange()
      if (Date.now() - this.statusAt > 5 * 60_000) await this.refreshStatus()
    } catch (error) {
      this.sync = { state: 'error', at: this.sync.at, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async exchange(): Promise<void> {
    if (!this.cloud) return
    try {
      do {
        const changes = this.store.changes()
        const answer = await this.cloud.sync(changes, this.store.config.rev)
        for (const post of this.store.receive(changes, answer.docs, answer.rev)) this.tell(post)
        if (!changes.length) break
      } while (this.store.hasChanges)
      this.sync = { state: 'ok', at: new Date().toISOString() }
      this.refused = { times: 0, status: 0, error: '' }
    } catch (error) {
      const status = error instanceof CloudError ? error.status : 0
      if (status) this.refused = { times: this.refused.times + 1, status, error: (error as Error).message }
      this.sync = { state: 'error', at: this.sync.at, error: (error as Error).message }
      throw error
    } finally { this.emit() }
  }

  private tell(post: Post): void {
    const text: Record<string, [string, string]> = {
      posted: ['Posted to Instagram', postTitle(post)],
      failed: ['A post did not go out', `${postTitle(post)}: ${post.error ?? 'Instagram refused it.'}`],
      unclear: ['Please check your profile', `Instagram did not confirm “${postTitle(post)}”.`],
    }
    const message = text[post.status]
    if (message) this.note(...message)
  }

  private wanted(): Set<string> {
    return new Set([...this.store.posts.filter((p) => p.status !== 'posted').flatMap((p) => p.photoIds), ...this.store.photos.filter((p) => p.firstPosted).map((p) => p.id)])
  }

  /** Photos that came from the other computer. */
  private async fetchMissing(): Promise<void> {
    const wanted = this.wanted()
    for (const photo of this.store.photos) {
      if (this.here.has(photo.id) || !photo.url || !wanted.has(photo.id) || !PHOTO_ID.test(photo.id)) continue
      try {
        await this.pictures.keepCopy(photo.id, await download(photo.url))
        this.here.add(photo.id)
        this.emit()
      } catch { /* tried again next round */ }
    }
  }

  /** The photo, knowing whether it came with a frame of its own. */
  private async withInner(photo: Photo): Promise<Photo> {
    if (photo.inner !== undefined || !this.here.has(photo.id)) return photo
    const inner = await this.pictures.inner(photo.id).catch(() => null)
    this.store.patch('photo', photo.id, { inner })
    return { ...photo, inner }
  }

  /** Look for frames in the photos kept here, once each, as soon as any post needs to know. */
  private async findFrames(): Promise<void> {
    const { store } = this
    if (!lookOf({ status: 'draft' }, store.settings).trim && !store.posts.some((p) => lookOf(p, store.settings).trim)) return
    for (const photo of store.photos) await this.withInner(photo)
  }

  /** Upload the finished slides of approved posts and waiting remixes. */
  private async prepare(): Promise<void> {
    const order = this.store.posts.filter((p) => ['approved', 'reserve'].includes(p.status) && !p.images.length)
      .sort((a, b) => (a.scheduledAt ?? '9').localeCompare(b.scheduledAt ?? '9'))
    for (const { id } of order) {
      if (Date.now() - (this.editedAt.get(id) ?? 0) < EDITING) continue
      this.editedAt.delete(id)
      const post = this.store.post(id)
      if (!post || !post.photoIds.length || !post.photoIds.every((p) => this.here.has(p))) continue
      this.uploading = [id]
      this.emit()
      const photos = post.photoIds.map((p) => this.store.photo(p)).filter((p): p is Photo => !!p)
      if (photos.length !== post.photoIds.length) continue
      const look = (p: Post) => JSON.stringify([p.photoIds, p.frame, lookOf(p, this.store.settings)])
      const before = look(post)
      const { border, color, trim } = lookOf(post, this.store.settings)
      if (trim) for (const [i, photo] of photos.entries()) photos[i] = await this.withInner(photo)
      const ratio = postRatio(post.frame, photos.map((p) => bareSize(p, trim)), border)
      const images: string[] = []
      for (const [i, photo] of photos.entries()) images.push(await this.cloud!.upload(`posts/${id}/${String(i).padStart(2, '0')}`, await this.pictures.slide(photo.id, { ratio, color, border, fill: !!post.frame?.fill, focus: post.frame?.focus[photo.id], inner: innerOf(photo, trim) })))
      const now = this.store.post(id)
      const same = now && ['approved', 'reserve'].includes(now.status) && look(now) === before
      if (same) { this.store.patch('post', id, { images, look: { border, color, trim } }); await this.exchange() }
    }
    this.uploading = []
  }

  /** An online copy of each photo in use, so the other computer has it too. */
  private async backUpPhotos(): Promise<void> {
    const wanted = this.wanted()
    for (const { id, url } of this.store.photos) {
      if (url || !this.here.has(id) || !wanted.has(id)) continue
      try {
        this.store.patch('photo', id, { url: await this.cloud!.upload(`photos/${id}`, await this.pictures.forSharing(id)) })
      } catch (error) {
        if (error instanceof CloudError && error.status === 429) return // the free storage is nearly full; copies stay here
        throw error
      }
    }
  }

  stop(): void { if (this.answerTimer) clearInterval(this.answerTimer); this.inbox.stop(); this.writeTodo(); this.store.save() }
}

function blank(over: Partial<Post>): Omit<Post, 'id' | 'updatedAt'> {
  return { origin: 'new', status: 'draft', photoIds: [], caption: '', hashtags: [], threadsText: '', alts: {}, typed: [], place: '', scheduledAt: null, images: [], createdAt: new Date().toISOString(), ...over }
}

/** Whether `child` lies somewhere inside `parent`. */
function inside(parent: string, child: string): boolean {
  const way = path.relative(parent, child)
  return !!way && way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way)
}

function knownFolders(): string[] {
  const home = os.homedir()
  return ['Instagram Photo', 'instagram-autopilot'].map((n) => path.join(home, 'Projects', n, 'inbox')).filter((f) => fs.existsSync(f))
}

export function applyLogin(on: boolean): void {
  if (app.isPackaged && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] })
}

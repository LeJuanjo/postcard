import type { Frame, Photo, Post, Settings, Shape } from './types'
import { cleanBorder, framedRatio } from './frames'
import { addDays, daysBetween } from './schedule'

export const MAX_SLIDES = 10
export const MAX_CAPTION = 2200
export const MAX_THREADS = 500
/** Instagram refuses more than five hashtags on a post (since December 2025). */
export const MAX_HASHTAGS = 5
export const MATCH = 24
export const REPOST_TAG = '[repost]'

export const DEFAULT_SETTINGS: Settings = {
  id: 'main', updatedAt: '',
  timezone: 'Europe/Paris',
  slots: (['mon', 'wed', 'fri', 'sat'] as const).map((day) => ({ day, time: '09:00' })),
  maxPerDay: 1,
  publishing: 'test',
  fallback: { enabled: true, minAgeDays: 180, maxPerPhoto: 2, minDaysBetween: 180 },
  threads: { enabled: true, topicTag: 'Photographers of Threads' },
  captions: {
    language: 'English',
    style: 'Short and minimal: one line or a few words that let the photo speak. No emoji spam, no calls to action.',
    hashtags: 5,
    threadsStyle: 'One or two conversational sentences that invite a reply, e.g. a question about the place or the light. No hashtags, no emoji spam.',
  },
  padColor: '#ffffff',
  border: 0,
  hashtagSets: [],
}

// ---- shapes -------------------------------------------------------------------------------

export const MIN_RATIO = 4 / 5
export const MAX_RATIO = 1.91

export function clampRatio(r: number): number {
  return Math.min(Math.max(r, MIN_RATIO), MAX_RATIO)
}

/** The shape every slide gets. With any portrait photo the whole post uses the tall frame;
 *  otherwise the first photo's shape. Photos are padded to it, never cropped. */
export function frameRatio(photos: { w: number; h: number }[]): number {
  const ratios = photos.map((p) => p.w / p.h)
  if (!ratios.length) return MIN_RATIO
  const narrowest = Math.min(...ratios)
  return clampRatio(photos.length > 1 && narrowest < 1 ? narrowest : ratios[0])
}

export const SHAPES: Record<Exclude<Shape, 'auto'>, number> = { '4:5': 4 / 5, '1:1': 1, '3:2': 3 / 2 }
export const NO_FRAME: Frame = { shape: 'auto', fill: false, focus: {} }

export function postRatio(frame: Frame | undefined, photos: { w: number; h: number }[], border = 0): number {
  return !frame || frame.shape === 'auto' ? framedRatio(frameRatio(photos), border) : SHAPES[frame.shape]
}

/** Keep only what a frame may hold, whatever was sent. */
export function cleanFrame(frame: Frame, photoIds: string[]): Frame {
  const part = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, Math.round(v * 1000) / 1000)) : 0.5)
  return {
    shape: frame.shape in SHAPES ? frame.shape : 'auto', fill: !!frame.fill,
    ...(/^#[0-9a-f]{6}$/i.test(frame.color ?? '') ? { color: frame.color } : {}),
    ...(typeof frame.border === 'number' ? { border: cleanBorder(frame.border) } : {}),
    focus: Object.fromEntries(photoIds.filter((id) => frame.focus?.[id]).map((id) => [id, { x: part(frame.focus[id].x), y: part(frame.focus[id].y) }])),
  }
}

/** The part of a photo that fills a slide completely, and the size of that slide. */
export function cropSize(w: number, h: number, ratio: number, focus = { x: 0.5, y: 0.5 }, maxWidth = 1440) {
  const wide = w / h > ratio
  const sw = wide ? h * ratio : w
  const sh = wide ? h : w / ratio
  let cw = Math.max(1, Math.min(maxWidth, Math.round(sw)))
  let ch = Math.max(1, Math.round(cw / ratio))
  while (cw / ch < MIN_RATIO) ch--
  while (cw / ch > MAX_RATIO) ch++
  return { sx: (w - sw) * focus.x, sy: (h - sh) * focus.y, sw, sh, cw, ch }
}

/** Size of the finished slide and of the photo inside it. */
export function slideSize(w: number, h: number, ratio: number, maxWidth = 1440) {
  const padded = Math.max(w, h * ratio)
  const scale = Math.min(1, maxWidth / padded)
  const iw = Math.max(1, Math.round(w * scale))
  const ih = Math.max(1, Math.round(h * scale))
  let cw = iw
  let ch = ih
  if (iw / ih < ratio) cw = Math.ceil(ih * ratio)
  else if (iw / ih > ratio) ch = Math.ceil(iw / ratio)
  if (cw > maxWidth) cw = maxWidth
  while (cw / ch < MIN_RATIO) { if (cw < maxWidth) cw++; else ch-- }
  while (cw / ch > MAX_RATIO) ch++
  return { cw, ch, iw: Math.min(iw, cw), ih: Math.min(ih, ch) }
}

// ---- the same picture ------------------------------------------------------------------------

export function hamming(a: string, b: string): number {
  let n = 0
  for (let i = 0; i < a.length; i += 8) {
    let x = (parseInt(a.slice(i, i + 8), 16) ^ parseInt(b.slice(i, i + 8), 16)) >>> 0
    while (x) { x &= x - 1; n++ }
  }
  return n
}

/** Very plain pictures (fog, open sky) have fingerprints with little in them, so two different
 *  ones look alike. The plainer the picture, the closer a match has to be. */
function tolerance(id: string): number {
  const ones = hamming(id, '0'.repeat(id.length))
  return Math.min(MATCH, Math.floor(Math.min(ones, id.length * 4 - ones) / 2.5))
}

export function closest(id: string, ids: Iterable<string>): string | undefined {
  let best: string | undefined
  let distance = tolerance(id) + 1
  for (const other of ids) {
    if (other === id) return id
    if (other.length !== id.length) continue
    const d = hamming(id, other)
    if (d < distance) { best = other; distance = d }
  }
  return best
}

/** An idea of Claude's that the owner has not touched. Its photos are still free for other posts. */
export const isSuggestion = (p: Post): boolean => !!p.suggested && p.status === 'draft' && !p.scheduledAt && !p.typed.length && !p.id.startsWith('autopilot-')
/** More ideas than this at once are a pile, not a help. */
export const MAX_SUGGESTIONS = 5

// ---- text ------------------------------------------------------------------------------------

export function cleanHashtags(input: string | string[]): string[] {
  const words = Array.isArray(input) ? input : input.split(/[\s,]+/)
  const out: string[] = []
  for (const word of words) {
    const tag = String(word).replace(/[^\p{L}\p{N}_]/gu, '')
    if (tag && !out.some((t) => t.toLowerCase() === `#${tag}`.toLowerCase())) out.push(`#${tag}`)
  }
  return out
}

export function fullCaption(post: Pick<Post, 'caption' | 'hashtags'>): string {
  const tags = post.hashtags.join(' ')
  return `${post.caption.trim()}${tags ? `\n\n${tags}` : ''}`.trim()
}

export function waitsForText(post: Post): boolean {
  return !post.caption.trim()
}

/** What stops a post from going out. Empty when it is fine. */
export function problems(post: Post): string[] {
  const out: string[] = []
  if (!post.photoIds.length) out.push('Add at least one photo.')
  if (post.photoIds.length > MAX_SLIDES) out.push(`A post can hold ${MAX_SLIDES} photos. Remove ${post.photoIds.length - MAX_SLIDES}.`)
  const length = [...fullCaption(post)].length
  if (length > MAX_CAPTION) out.push(`The caption is ${length - MAX_CAPTION} characters too long for Instagram.`)
  if (post.hashtags.length > MAX_HASHTAGS) out.push(`Instagram allows ${MAX_HASHTAGS} hashtags. Remove ${post.hashtags.length - MAX_HASHTAGS}.`)
  const threads = [...post.threadsText].length
  if (threads > MAX_THREADS) out.push(`The Threads text is ${threads - MAX_THREADS} characters too long.`)
  return out
}

export function postTitle(post: Post): string {
  const line = post.caption.split('\n').find((l) => l.trim())?.trim()
  if (line) return line
  if (post.place) return post.place
  return 'New post'
}

// ---- reuse -----------------------------------------------------------------------------------

export function lastUsed(photo: Photo): string | null {
  return [photo.firstPosted, ...photo.uses.map((u) => u.date)].filter(Boolean).sort().at(-1) ?? null
}

/** Why a photo can't go into a remix today, or null when it can. */
export function whyNotReusable(photo: Photo, settings: Settings, today: string): string | null {
  const rules = settings.fallback
  if (!photo.firstPosted) return 'Never posted'
  const age = daysBetween(photo.firstPosted, today)
  if (age < rules.minAgeDays) return `Can return from ${addDays(photo.firstPosted, rules.minAgeDays)}`
  if (photo.uses.filter((u) => u.kind !== 'original').length >= rules.maxPerPhoto) return `Already reused ${rules.maxPerPhoto} times`
  const last = lastUsed(photo)!
  if (daysBetween(last, today) < rules.minDaysBetween) return `Can return from ${addDays(last, rules.minDaysBetween)}`
  return null
}

export function reusable(photos: Photo[], settings: Settings, today: string): Photo[] {
  return photos.filter((p) => whyNotReusable(p, settings, today) === null)
    .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0) || a.uses.length - b.uses.length
      || (a.firstPosted ?? '').localeCompare(b.firstPosted ?? '') || a.id.localeCompare(b.id))
}

const REMIX_SIZE = { min: 3, max: 6 }

/** Pick a theme and photos for a remix: the subject with the most photos to choose from that
 *  recent remixes did not use. */
export function pickRemix(photos: Photo[], posts: Post[], settings: Settings, today: string, avoid: string[] = []): { theme: string; photos: Photo[] } | null {
  const busy = new Set(posts.filter((p) => ['reserve', 'draft', 'approved', 'publishing', 'unclear'].includes(p.status)).flatMap((p) => p.photoIds))
  const free = reusable(photos, settings, today).filter((p) => !busy.has(p.id))
  const groups = new Map<string, Photo[]>()
  for (const photo of free) for (const s of photo.subjects) groups.set(s, [...(groups.get(s) ?? []), photo])
  const recent = posts.filter((p) => p.origin === 'remix').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4).map((p) => remixTheme(p))
  const options = [...groups].filter(([, list]) => list.length >= REMIX_SIZE.min)
    .sort(([a, x], [b, y]) => Number(avoid.includes(a)) - Number(avoid.includes(b))
      || Number(recent.includes(a)) - Number(recent.includes(b)) || y.length - x.length || a.localeCompare(b))
  if (!options.length) return null
  const [theme, list] = options[0]
  return { theme, photos: list.slice(0, REMIX_SIZE.max) }
}

function remixTheme(post: Post): string {
  return post.caption.split('\n')[0].replace(REPOST_TAG, '').trim().toLowerCase()
}

/** Descriptions the photos already have. */
export const altsOf = (photos: Photo[]): Record<string, string> => Object.fromEntries(photos.flatMap((p) => (p.alt ? [[p.id, p.alt]] : [])))

export function remixText(theme: string, photos: Photo[], settings: Settings) {
  const title = theme.charAt(0).toUpperCase() + theme.slice(1)
  const places = [...new Set(photos.map((p) => p.place).filter(Boolean))]
  const short = places.map((p) => p.split(',')[0].trim())
  const subjects = [...new Set([theme, ...photos.flatMap((p) => p.subjects)])]
  return {
    caption: `${REPOST_TAG} ${title}${short.length ? `\n${[...new Set(short)].join(' · ')}` : ''}`,
    hashtags: cleanHashtags(subjects.map((s) => s.replace(/\s+/g, ''))).slice(0, Math.min(settings.captions.hashtags, MAX_HASHTAGS)),
    threadsText: short.length ? `${title}, from ${short.slice(0, 3).join(', ')}. Which one would you go to first?` : `${title}, from the archive. Which one is your favourite?`,
    place: places.length === 1 ? places[0] : '',
  }
}

// ---- inbox -----------------------------------------------------------------------------------

export interface Batch<T> { key: string; root: string; folder: string; at: number; photos: T[] }

/** Photos exported together (less than an hour apart), or sitting in one subfolder, belong together. */
export function batches<T extends { root?: string; folder: string; exportedAt: number; name: string }>(photos: T[]): Batch<T>[] {
  const out: Batch<T>[] = []
  const root = (p: T) => p.root ?? ''
  const sorted = [...photos].sort((a, b) => root(a).localeCompare(root(b)) || a.folder.localeCompare(b.folder) || a.exportedAt - b.exportedAt || a.name.localeCompare(b.name, undefined, { numeric: true }))
  let previous: T | undefined
  for (const photo of sorted) {
    const last = out.at(-1)
    if (last && previous && previous.folder === photo.folder && root(previous) === root(photo) && (photo.folder || photo.exportedAt - previous.exportedAt <= 3600_000)) {
      last.photos.push(photo)
      last.at = Math.max(last.at, photo.exportedAt)
    } else out.push({ root: root(photo), key: `${root(photo)}|${photo.folder}|${photo.exportedAt}|${photo.name}`, folder: photo.folder, at: photo.exportedAt, photos: [photo] })
    previous = photo
  }
  return out.sort((a, b) => b.at - a.at)
}

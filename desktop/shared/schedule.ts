import type { Day, Post, Settings } from './types'

export const DAYS: Day[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

/** The clock of a time zone right now, as 'YYYY-MM-DDTHH:MM'. */
export function wallClock(timezone: string, at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** The moment at which a time zone's clock shows `stamp`. */
export function instant(stamp: string, timezone: string): Date {
  const target = Date.parse(`${stamp}:00Z`)
  let guess = target
  for (let i = 0; i < 2; i++) guess += target - Date.parse(`${wallClock(timezone, new Date(guess))}:00Z`)
  return new Date(guess)
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400_000)
}

export function weekday(day: string): Day {
  return DAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7]
}

export function slotsOn(day: string, settings: Settings): string[] {
  return settings.slots.filter((s) => s.day === weekday(day)).map((s) => s.time).sort()
}

/** The usual posting time on a day; later today when that time has passed. Null when the day is over. */
export function timeOn(day: string, settings: Settings, now: string): string | null {
  const usual = slotsOn(day, settings).find((t) => `${day}T${t}` > now) ?? (day > now.slice(0, 10) ? slotsOn(day, settings)[0] ?? settings.slots[0]?.time ?? '09:00' : null)
  if (usual) return `${day}T${usual}`
  if (day < now.slice(0, 10)) return null
  const minutes = Math.ceil((Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16)) + 30) / 30) * 30
  return minutes >= 1440 ? null : `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** The day a post belongs to on the calendar, in the account's time zone. */
export function dayOf(post: Post, timezone: string): string | null {
  const done = post.postedAt ?? (['publishing', 'unclear'].includes(post.status) ? post.attemptedAt : null)
  if (done) return wallClock(timezone, new Date(done)).slice(0, 10)
  return post.scheduledAt?.slice(0, 10) ?? null
}

export function isUpcoming(post: Post): boolean {
  return !!post.scheduledAt && (post.status === 'approved' || post.status === 'draft')
}

/** The next posting time with room for one more post. Drafts with a date hold their place. */
export function nextFreeSlot(posts: Post[], settings: Settings, now: string, except?: string): string | null {
  const perDay = countPerDay(posts, settings, except)
  for (let i = 0, day = now.slice(0, 10); i < 400; i++, day = addDays(day, 1)) {
    if ((perDay.get(day) ?? 0) >= settings.maxPerDay) continue
    const time = slotsOn(day, settings).find((t) => `${day}T${t}` > now)
    if (time) return `${day}T${time}`
  }
  return null
}

export function countPerDay(posts: Post[], settings: Settings, except?: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const post of posts) {
    if (post.id === except || post.status === 'failed' || post.status === 'reserve') continue
    const day = dayOf(post, settings.timezone)
    if (day) counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  return counts
}

export interface Filler { day: string; time: string; kind: 'remix' | 'repost'; post?: Post; skipped: boolean }

/** What the fallback will do on free posting days, if nothing else is scheduled. */
export function plannedFillers(posts: Post[], settings: Settings, skips: string[], now: string, days = 21): Filler[] {
  if (!settings.fallback.enabled) return []
  const last = posts.filter((p) => p.origin !== 'new' && (p.status === 'posted' || p.status === 'unclear'))
    .sort((a, b) => (a.postedAt ?? a.attemptedAt ?? '').localeCompare(b.postedAt ?? b.attemptedAt ?? '')).at(-1)
  const reserves = posts.filter((p) => p.status === 'reserve').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  let next: 'remix' | 'repost' = last?.origin === 'remix' ? 'repost' : 'remix'
  const taken = new Set<string>()
  for (const post of posts) {
    if (post.status !== 'approved' && post.status !== 'posted' && post.status !== 'publishing' && post.status !== 'unclear') continue
    const day = dayOf(post, settings.timezone)
    if (day) taken.add(day)
  }
  const plan: Filler[] = []
  for (let i = 0; i < days; i++) {
    const day = addDays(now.slice(0, 10), i)
    const time = slotsOn(day, settings)[0]
    if (!time || taken.has(day)) continue
    if (skips.includes(day)) {
      plan.push({ day, time, kind: next, skipped: true })
      continue
    }
    const post = next === 'remix' ? reserves.shift() : undefined
    const kind = next === 'remix' && !post ? 'repost' : next
    plan.push({ day, time, kind, post, skipped: false })
    next = kind === 'remix' ? 'repost' : 'remix'
  }
  return plan
}

const LONG: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }
const SHORT: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }

export function sayDay(day: string, today: string, short = false): string {
  const gap = daysBetween(today, day)
  if (gap === 0) return 'Today'
  if (gap === 1) return 'Tomorrow'
  if (gap === -1) return 'Yesterday'
  const options = Math.abs(gap) < 180 ? (short ? SHORT : LONG) : { ...SHORT, year: 'numeric' as const }
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', options)
}

export function sayWhen(stamp: string, today: string, short = false): string {
  return `${sayDay(stamp.slice(0, 10), today, short)}, ${stamp.slice(11)}`
}

/** What the owner should know about. An app that works by itself must say when it no longer does. */
import { updateLabel } from './release'
import { postTitle } from './rules'
import { addDays, countPerDay, daysBetween, instant, isUpcoming } from './schedule'
import type { Alert, CloudStatus, Post, Settings, Update, Wait } from './types'

/** When the nightly task runs, on this computer's own clock. */
export const NIGHT = '21:30'
/** The oldest online half this app works well with; CODE in cloud/organizer/server.py. */
export const CLOUD_CODE = 4
const MISSED_NIGHTS = 2
/** Minutes this computer must be on after 21:30 before a night without captions counts. */
const PATIENCE = 60
const LATE_HOURS = 3
const SILENT_HOURS = 26

const two = (n: number) => String(n).padStart(2, '0')
const clock = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`

/** The night a moment belongs to: from 21:30 until 21:30 the next day. */
export function nightOf(now: Date): string {
  const [day, time] = clock(now).split('T')
  return time >= NIGHT ? day : addDays(day, -1)
}

/** Called once a minute while there may be work for the nightly captions. A night only counts as missed
 *  when this computer was on for an hour after it, so a holiday with the computer off is no alarm. */
export function countNights(wait: Wait | null, pending: boolean, now: Date): Wait | null {
  if (!pending) return null
  const night = nightOf(now)
  if (!wait) return { began: night, night, minutes: 0, missed: 0 }
  if (night === wait.began) return wait
  const minutes = (night === wait.night ? wait.minutes : 0) + 1
  return { ...wait, night, minutes, missed: wait.missed + (minutes === PATIENCE ? 1 : 0) }
}

/** Whether the next nightly captions come before a post goes out. */
export function nightComesFirst(when: string, timezone: string, now: Date): boolean {
  const next = new Date(now)
  next.setHours(21, 30, 0, 0)
  if (next <= now) next.setDate(next.getDate() + 1)
  return next.getTime() + 30 * 60_000 < instant(when, timezone).getTime()
}

export interface Facts {
  posts: Post[]
  settings: Settings
  update?: Update | null
  connected: boolean
  cloud: CloudStatus | null
  /** How often in a row the online half refused, and why. Being offline does not count. */
  refused: { times: number; status: number; error: string }
  wait: Wait | null
  captionsLastRun: string | null
  /** Wall clock of the account, and the moment itself. */
  now: string
  at: Date
}

export function alerts(f: Facts): Alert[] {
  const out: Alert[] = []
  const { cloud, settings } = f
  const live = settings.publishing === 'live'
  if (f.connected && (f.refused.status === 401 || f.refused.times >= 5))
    out.push({ id: 'online', serious: true, title: 'The online half is not answering properly.', text: `${f.refused.error} ${live ? 'Posts may not go out until this is solved.' : ''}`.trim(), action: 'settings', label: 'Open settings' })
  if (f.connected && cloud) {
    // Something not filled in yet is a step of the setup, not a loss.
    const lost = (s: { connected: boolean; error?: string; temporary?: boolean; missing?: boolean }) => (s.missing ? live : !!s.error && !s.temporary)
    const says = (name: string, s: { error?: string }) => (s.error ? ` ${name} says: ${s.error}` : '')
    if (lost(cloud.instagram)) out.push({ id: 'instagram', serious: true, title: 'Instagram is no longer connected.', text: `Nothing can be posted until you connect it again, which takes a new token.${says('Instagram', cloud.instagram)}`, action: 'instagram', label: 'Show me how' })
    if (settings.threads.enabled && lost(cloud.threads)) out.push({ id: 'threads', serious: true, title: 'Threads is no longer connected.', text: `Posts only go to Instagram until you connect it again.${says('Threads', cloud.threads)}`, action: 'threads', label: 'Connect Threads' })
    if (live && cloud.photos.error) out.push({ id: 'photos', serious: true, title: 'The photo storage is not connected.', text: cloud.photos.error!, action: 'settings', label: 'Open settings' })
    if ((cloud.code ?? 0) < CLOUD_CODE) out.push({ id: `code-${CLOUD_CODE}`, canHide: true, title: 'The online half is older than this app.', text: 'Everything keeps working, but the newest improvements need its update too.', action: 'setup', label: 'Update it' })
    if (live && cloud.lastRun && f.at.getTime() - Date.parse(cloud.lastRun) > SILENT_HOURS * 3600_000)
      out.push({ id: 'schedule', serious: true, title: 'The posting schedule has stopped.', text: 'The online half has not checked for posts in more than a day. Look at your project on Vercel, or press Post now on a post.', action: 'settings', label: 'Open settings' })
  }
  if (f.connected && live) {
    const today = f.now.slice(0, 10)
    const full = (countPerDay(f.posts.filter((p) => !isUpcoming(p)), settings).get(today) ?? 0) >= settings.maxPerDay
    const late = full ? undefined : f.posts.filter((p) => p.status === 'approved' && p.scheduledAt && p.caption.trim() && p.scheduledAt.slice(0, 10) <= today)
      .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!))
      .find((p) => (instant(f.now, 'UTC').getTime() - instant(`${today}T${p.scheduledAt!.slice(11)}`, 'UTC').getTime()) / 3600_000 >= LATE_HOURS)
    if (late) out.push({ id: `late-${late.id}`, serious: true, title: `“${postTitle(late)}” should have gone out by now.`, text: late.error ?? (late.images.length ? 'It will be tried again.' : 'Its photos are not uploaded yet. Open the app on the computer that has them.'), action: 'post', label: 'Open post', post: late.id })
  }
  const last = f.posts.filter((p) => p.status === 'posted' && p.postedAt).sort((a, b) => b.postedAt!.localeCompare(a.postedAt!))[0]
  if (last?.threads?.status === 'failed' && !out.some((a) => a.id === 'threads') && daysBetween(last.postedAt!.slice(0, 10), f.at.toISOString().slice(0, 10)) <= 3)
    out.push({ id: `threads-${last.id}`, title: `“${postTitle(last)}” is on Instagram, but not on Threads.`, text: last.threads.error ?? '', action: 'post', label: 'Open post', post: last.id, canHide: true })
  if ((f.wait?.missed ?? 0) >= MISSED_NIGHTS)
    out.push({ id: 'captions', serious: true, canHide: true, action: 'settings', label: 'Open settings', ...(f.captionsLastRun
      ? { title: `No captions for ${f.wait!.missed} nights.`, text: 'Check that the Claude app is open in the evening and that its nightly task is still switched on.' }
      : { title: 'Automatic captions have not started yet.', text: 'Photos are waiting for them. Set up the nightly task in the Claude app once on this computer.' }) })
  if (f.update)
    out.push({ id: `update-${f.update.version}`, canHide: f.update.phase === 'available' || f.update.phase === 'failed', title: f.update.phase === 'failed' ? `Version ${f.update.version} is not installed yet.` : `Version ${f.update.version} is ready.`,
      text: f.update.error || f.update.notes || 'Your photos, posts and settings stay.', action: 'update', label: updateLabel(f.update) })
  return out
}

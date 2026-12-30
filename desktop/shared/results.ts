/** What earlier posts say about the next ones. */
import { DAYS, daysBetween, weekday } from './schedule'
import type { ResultPost } from './types'

export const MIN_POSTS = 3
const SETTLED_DAYS = 3
const RECENT = 12
const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export interface Bar { name: string; likes: number | null; count: number }

export function median(values: number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2)
}

export function overview(all: ResultPost[], today: string) {
  const posts = all.filter((p) => daysBetween(p.date, today) >= SETTLED_DAYS).sort((a, b) => b.date.localeCompare(a.date))
  const likes = (list: ResultPost[]) => median(list.map((p) => p.likes))
  const subjects = new Map<string, ResultPost[]>()
  for (const p of posts) for (const s of p.subjects) subjects.set(s, [...(subjects.get(s) ?? []), p])
  const recent = posts.slice(0, RECENT)
  const before = posts.slice(RECENT, RECENT * 2)
  return {
    recent: likes(recent), recentCount: recent.length,
    before: before.length >= MIN_POSTS ? likes(before) : null, beforeCount: before.length,
    best: [...posts].sort((a, b) => b.likes - a.likes)[0] as ResultPost | undefined,
    weekdays: DAYS.map((d, i): Bar => { const list = posts.filter((p) => weekday(p.date) === d); return { name: NAMES[i], likes: likes(list), count: list.length } }),
    subjects: [...subjects].filter(([, list]) => list.length >= MIN_POSTS)
      .map(([name, list]): Bar => ({ name: name.charAt(0).toUpperCase() + name.slice(1), likes: likes(list), count: list.length }))
      .sort((a, b) => b.likes! - a.likes! || b.count - a.count || a.name.localeCompare(b.name)).slice(0, 7),
  }
}

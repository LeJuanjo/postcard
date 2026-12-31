import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NIGHT, alerts, CLOUD_CODE, countNights, type Facts, nightComesFirst, nightOf } from '../shared/alerts'
import { claudeLink, PROMPT, TASK_PROMPT, applyAnswer, buildTodo, parseAnswer } from '../shared/captions'
import { isNewer, offer } from '../shared/release'
import { median, overview } from '../shared/results'
import * as F from '../shared/frames'
import * as R from '../shared/rules'
import * as S from '../shared/schedule'
import { aiPrompt, steps } from '../shared/setup'
import type { Photo, Post, Settings } from '../shared/types'

const settings: Settings = structuredClone(R.DEFAULT_SETTINGS)
const NOW = '2027-01-04T08:00' // a Monday
let n = 0
const post = (over: Partial<Post> = {}): Post => ({ id: `p${++n}`, updatedAt: '', origin: 'new', status: 'draft', photoIds: ['a'], caption: '', hashtags: [], threadsText: '', alts: {}, typed: [], place: '', scheduledAt: null, images: [], createdAt: `2027-01-01T00:00:${String(n).padStart(2, '0')}`, ...over })
const id = (i: number) => i.toString(16).padStart(64, '0')
const photo = (i: number, over: Partial<Photo> = {}): Photo => ({ id: id(i), updatedAt: '', w: 1440, h: 1800, source: 'feed', subjects: ['lake'], place: 'Annecy, France', firstPosted: '2025-01-01', sourceMediaId: 'm', uses: [{ date: '2025-01-01', kind: 'original', post: 'x' }], url: null, ...over })

describe('time', () => {
  it('reads the account clock and turns it back into a moment', () => {
    expect(S.wallClock('Europe/Paris', new Date('2027-07-01T22:30:00Z'))).toBe('2027-07-02T00:30')
    for (const s of ['2027-01-04T09:00', '2027-07-04T09:00', '2027-03-28T09:00', '2027-10-31T09:00'])
      expect(S.wallClock('Europe/Paris', S.instant(s, 'Europe/Paris'))).toBe(s)
    expect(S.instant('2027-01-04T09:00', 'America/Guayaquil').toISOString()).toBe('2027-01-04T14:00:00.000Z')
  })
  it('finds the next free slot', () => {
    expect(S.nextFreeSlot([], settings, NOW)).toBe('2027-01-04T09:00')
    expect(S.nextFreeSlot([], settings, '2027-01-04T09:00')).toBe('2027-01-06T09:00')
    const taken = [post({ scheduledAt: '2027-01-04T09:00' }), post({ scheduledAt: '2027-01-06T18:00', status: 'approved' })]
    expect(S.nextFreeSlot(taken, settings, NOW)).toBe('2027-01-08T09:00')
    expect(S.nextFreeSlot(taken, settings, NOW, taken[0].id)).toBe('2027-01-04T09:00')
    expect(S.nextFreeSlot([], { ...settings, slots: [] }, NOW)).toBeNull()
  })
  it('plans remixes and reposts in turns, around posts and skipped days', () => {
    const r1 = post({ status: 'reserve', origin: 'remix' })
    const plan = S.plannedFillers([r1, post({ status: 'approved', scheduledAt: '2027-01-06T09:00' })], settings, ['2027-01-08'], NOW, 14)
    expect(plan.map((f) => [f.day.slice(8), f.kind, f.skipped])).toEqual([
      ['04', 'remix', false], ['08', 'repost', true], ['09', 'repost', false], ['11', 'repost', false], ['13', 'repost', false], ['15', 'repost', false], ['16', 'repost', false]])
    expect(plan[0].post).toBe(r1)
    expect(S.plannedFillers([post({ scheduledAt: '2027-01-04T09:00' })], settings, [], NOW, 1)).toHaveLength(1) // a draft does not hold the day
  })
})

describe('slides', () => {
  it('uses the tall frame when any photo is portrait', () => {
    expect(R.frameRatio([{ w: 3, h: 2 }, { w: 2, h: 3 }])).toBe(0.8)
    expect(R.frameRatio([{ w: 3, h: 2 }, { w: 1, h: 1 }])).toBe(1.5)
    expect(R.frameRatio([{ w: 3, h: 1 }])).toBe(1.91)
    expect(R.frameRatio([{ w: 9, h: 10 }, { w: 3, h: 2 }])).toBe(0.9)
  })
  it('never leaves the limits, whatever the photo', () => {
    for (let i = 0; i < 4000; i++) {
      const w = 1 + Math.floor(Math.random() * 7000), h = 200 + Math.floor(Math.random() * 7000)
      if (w < 100) continue
      const ratio = R.clampRatio(i % 2 ? w / h : 0.8 + Math.random())
      const s = R.slideSize(w, h, ratio)
      expect(s.cw).toBeLessThanOrEqual(1440)
      expect(s.cw / s.ch).toBeGreaterThanOrEqual(0.8)
      expect(s.cw / s.ch).toBeLessThanOrEqual(1.91)
      expect(s.iw).toBeLessThanOrEqual(s.cw)
      expect(s.ih).toBeLessThanOrEqual(s.ch)
    }
    expect(R.slideSize(4000, 5000, 0.8)).toEqual({ cw: 1440, ch: 1800, iw: 1440, ih: 1800 })
  })
})

describe('text', () => {
  it('cleans hashtags', () => expect(R.cleanHashtags('lake, #Lake  #côte-dazur ##bled ,')).toEqual(['#lake', '#côtedazur', '#bled']))
  it('names what is wrong', () => {
    expect(R.problems(post({ caption: 'x'.repeat(2201) }))[0]).toContain('1 characters too long')
    expect(R.problems(post({ photoIds: [] }))).toHaveLength(1)
    expect(R.problems(post({ hashtags: ['#a', '#b', '#c', '#d', '#e', '#f'] }))[0]).toContain('Remove 1')
    expect(R.problems(post({ caption: 'fine' }))).toEqual([])
  })
})

describe('remix', () => {
  const pool = [1, 2, 3, 4].map((i) => photo(i, { likes: i }))
  it('picks a subject with enough photos, best first, and leaves used ones alone', () => {
    expect(R.pickRemix(pool, [], settings, '2027-01-04')!.photos.map((p) => p.likes)).toEqual([4, 3, 2, 1])
    expect(R.pickRemix(pool, [post({ status: 'reserve', origin: 'remix', photoIds: [id(1), id(2)] })], settings, '2027-01-04')).toBeNull()
    expect(R.pickRemix(pool.map((p) => ({ ...p, firstPosted: '2026-12-01' })), [], settings, '2027-01-04')).toBeNull()
  })
  it('knows the limits', () => {
    const use = (date: string) => ({ date, kind: 'remix' as const, post: date })
    expect(R.whyNotReusable(photo(1, { uses: [use('2025-08-01'), use('2026-03-01')] }), settings, '2027-01-04')).toContain('reused 2 times')
    expect(R.whyNotReusable(photo(1, { uses: [use('2026-12-01')] }), settings, '2027-01-04')).toContain('2027-05-30')
    expect(R.whyNotReusable(photo(1, { firstPosted: null }), settings, '2027-01-04')).toBe('Never posted')
  })
  it('writes a usable text without anyone', () => {
    const t = R.remixText('lake', pool, settings)
    expect(t.caption).toBe('[repost] Lake\nAnnecy')
    expect(t.hashtags).toEqual(['#lake'])
  })
})

it('recognises the same picture', () => {
  expect(R.hamming('ff'.repeat(32), '0f'.repeat(32))).toBe(128)
  const busy = '3c5a'.repeat(16)
  expect(R.closest(busy, [`4${busy.slice(1)}`, `2${busy.slice(1)}`])).toBe(`2${busy.slice(1)}`)
  expect(R.closest(id(1), [id(3)])).toBeUndefined() // two foggy skies are not the same photo
  expect(R.closest('f'.repeat(64), [id(1)])).toBeUndefined()
})

it('groups photos exported together', () => {
  const f = (name: string, m: number, folder = '') => ({ name, folder, exportedAt: m * 60_000 })
  const b = R.batches([f('a', 0), f('b', 50), f('c', 100), f('d', 200), f('e', 0, 'Bled'), f('f', 900, 'Bled')])
  expect(b.map((x) => x.photos.map((p) => p.name).join(''))).toEqual(['ef', 'd', 'abc'])
})

describe('nightly captions', () => {
  it('never replaces text the owner typed', () => {
    const p = post({ typed: ['caption'], caption: 'Mine' })
    expect(applyAnswer(p, parseAnswer('{"caption":"Theirs","hashtags":["bled"],"threadsText":"Hi"}'))).toEqual({ hashtags: ['#bled'], threadsText: 'Hi', captioned: true })
    expect(applyAnswer(post({ status: 'posted' }), { caption: 'late' })).toEqual({})
    expect(applyAnswer(post({ origin: 'remix', status: 'reserve' }), { caption: 'Lakes' }).caption).toBe('[repost] Lakes')
  })
  it('survives bad answers', () => {
    expect(() => parseAnswer('[]')).toThrow()
    expect(() => parseAnswer(JSON.stringify({ caption: 'x'.repeat(2300) }))).toThrow('too long')
    expect(parseAnswer('{"caption":5,"photos":{"../x":{"alt":"a"}},"photoIds":["../../etc"]}')).toEqual({ photos: {}, photoIds: [], caption: undefined, hashtags: undefined, place: undefined, threadsText: undefined })
  })
  it('lists what needs doing, soonest first', () => {
    const posts = [post({ photoIds: [id(1)] }), post({ photoIds: [id(2)], scheduledAt: '2027-01-06T09:00', status: 'approved' }), post({ photoIds: [id(3)], caption: 'x', hashtags: ['#x'], threadsText: 'y' })]
    const todo = buildTodo({ posts, photos: [photo(1), photo(9, { subjects: [] })], inbox: [], settings }, { post: (i) => i, inbox: (p) => p.path, has: () => true }, NOW)
    expect(todo.posts.map((p) => p.id)).toEqual([posts[1].id, posts[0].id, posts[2].id])
    expect(todo.posts[2]).toMatchObject({ write: [], describe: [id(3)], alreadyWritten: { caption: 'x' } })
    expect(todo.untagged).toHaveLength(1)
  })
})

it('asks for the descriptions of finished posts, and takes nothing else', () => {
  const own = post({ photoIds: [id(1), id(2)], caption: 'Mine', hashtags: ['#x'], threadsText: 'y', alts: { [id(1)]: 'Kept' } })
  const answer = parseAnswer(JSON.stringify({ caption: 'No', hashtags: ['#no'], threadsText: 'No', photos: { [id(1)]: { alt: 'New' }, [id(2)]: { alt: 'A lake' } } }))
  expect(applyAnswer(own, answer)).toEqual({ alts: { [id(1)]: 'Kept', [id(2)]: 'A lake' } })
  const files = { post: (i: string) => i, inbox: () => '', has: () => true }
  const todo = (posts: Post[], photos: Photo[] = []) => buildTodo({ posts, photos, inbox: [], settings }, files, NOW)
  expect(todo([{ ...own, alts: { [id(1)]: 'a', [id(2)]: 'b' } }]).posts).toHaveLength(0)
  expect(todo([], [photo(1), photo(2, { alt: 'x' }), photo(3, { subjects: [] })]).untagged.map((u) => u.id)).toEqual([id(3), id(1)])
})

describe('warnings', () => {
  const at = (s: string) => new Date(s) // this computer's own clock
  const cloud = (over = {}) => ({ publishing: 'live' as const, instagram: { connected: true }, threads: { connected: true }, photos: { connected: true }, log: [], code: CLOUD_CODE, lastRun: '2027-01-04T07:30:00Z', ...over })
  const facts = (over: Partial<Facts> = {}): Facts => ({ posts: [], settings: { ...settings, publishing: 'live' }, connected: true, cloud: cloud(), refused: { times: 0, status: 0, error: '' }, wait: null, captionsLastRun: 'x', now: NOW, at: new Date('2027-01-04T08:00:00Z'), ...over })
  const ids = (over: Partial<Facts> = {}) => alerts(facts(over)).map((a) => a.id)
  const minutes = (wait: Facts['wait'], from: string, n: number, pending = true) => { for (let i = 0, t = at(from).getTime(); i < n; i++) wait = countNights(wait, pending, new Date(t + i * 60_000)); return wait }

  it('treats a step still to do as trouble only once posting is on', () => {
    const never = cloud({ instagram: { connected: false, missing: true }, threads: { connected: false, missing: true } })
    expect(ids({ cloud: never })).toEqual(['instagram', 'threads'])
    expect(ids({ cloud: never, settings: { ...settings, publishing: 'test' } })).toEqual([])
    expect(alerts(facts({ cloud: never })).map((a) => a.text).join()).not.toMatch(/undefined|says/)
  })
  it('counts only nights this computer was on for', () => {
    expect([nightOf(at('2027-01-04T21:29')), nightOf(at('2027-01-04T21:30'))]).toEqual(['2027-01-03', '2027-01-04'])
    let w = minutes(null, '2027-01-04T18:00', 120)
    expect(w!.missed).toBe(0) // the first night has not come yet
    w = minutes(w, '2027-01-04T21:40', 30)
    expect(w!.missed).toBe(0)
    w = minutes(w, '2027-01-05T09:00', 300) // caught up in the morning, or not
    expect(w!.missed).toBe(1)
    w = minutes(w, '2027-01-20T22:00', 90) // two weeks away count for one night
    expect(w!.missed).toBe(2)
    expect(ids({ wait: w })).toEqual(['captions'])
    expect(minutes(w, '2027-01-21T10:00', 1, false)).toBeNull()
  })
  it('is quiet when all is well, and about trouble that passes', () => {
    expect(ids()).toEqual([])
    expect(ids({ cloud: cloud({ instagram: { connected: false, error: 'busy', temporary: true } }), refused: { times: 2, status: 503, error: 'x' } })).toEqual([])
    expect(ids({ cloud: null, connected: false })).toEqual([])
    expect(ids({ cloud: cloud({ threads: { connected: false } }) })).toEqual([]) // never connected
  })
  it('names lost logins, a stopped schedule and a refused key', () => {
    const gone = { connected: false, error: 'Token expired' }
    expect(ids({ cloud: cloud({ instagram: gone, threads: gone }) })).toEqual(['instagram', 'threads'])
    expect(ids({ cloud: cloud({ threads: gone }), settings: { ...settings, threads: { ...settings.threads, enabled: false } } })).toEqual([])
    expect(ids({ cloud: cloud({ lastRun: '2027-01-03T05:00:00Z' }) })).toEqual(['schedule'])
    expect(ids({ refused: { times: 1, status: 401, error: 'x' } })).toEqual(['online'])
  })
  it('points at a post that is late, but not when today is already taken', () => {
    const late = post({ status: 'approved', caption: 'Lake', images: ['u'], scheduledAt: '2027-01-04T09:00' })
    expect(ids({ posts: [late], now: '2027-01-04T11:59' })).toEqual([])
    expect(ids({ posts: [late], now: '2027-01-04T12:00' })).toEqual([`late-${late.id}`])
    expect(ids({ posts: [late], now: '2027-01-05T08:00' })).toEqual([]) // goes out at nine
    expect(ids({ posts: [late, post({ status: 'posted', postedAt: '2027-01-04T08:01:00Z' })], now: '2027-01-04T13:00' })).toEqual([])
    expect(ids({ posts: [late], now: '2027-01-04T13:00', settings })).toEqual([]) // test mode
  })
  it('tells about a new version', () => {
    expect([isNewer('1.10.0', '1.9.3'), isNewer('1.2.0', '1.2.0'), isNewer('1.1.9', '1.2.0')]).toEqual([true, false, false])
    const update = { version: '1.4.0', notes: '', phase: 'available' as const, done: 0 }
    expect(ids({ update })).toEqual(['update-1.4.0'])
    expect(alerts(facts({ update: { ...update, phase: 'downloading', done: 0.429 } }))[0]).toMatchObject({ label: 'Downloading 42%', canHide: false })
  })
  it('takes only a release it can check, for this computer', () => {
    const digest = `sha256:${'a'.repeat(64)}`
    const names = ['mac-arm64.dmg', 'mac-x64.dmg', 'windows.exe']
    const release = { tag_name: 'v1.10.0', body: 'Faster.\n\nMore', assets: names.map((n) => ({ name: `Postcard-1.10.0-${n}`, size: 9, digest, browser_download_url: n })) }
    expect(offer(release, '1.9.0', 'darwin', 'arm64')).toMatchObject({ version: '1.10.0', url: 'mac-arm64.dmg', notes: 'Faster.', sha256: 'a'.repeat(64) })
    expect(offer(release, '1.9.0', 'darwin', 'x64')?.url).toBe('mac-x64.dmg')
    expect(offer(release, '1.9.0', 'win32', 'x64')?.url).toBe('windows.exe')
    for (const r of [null, {}, { ...release, draft: true }, { ...release, prerelease: true }, { ...release, assets: [] }, { ...release, tag_name: 'v1.9.0' }, { ...release, assets: release.assets.map((a) => ({ ...a, digest: null })) }])
      expect(offer(r, '1.9.0', 'win32', 'x64')).toBeNull()
  })
  it('knows whether tonight comes first', () => {
    const now = at('2027-01-04T12:00')
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(nightComesFirst('2027-01-04T21:00', zone, now)).toBe(false)
    expect(nightComesFirst('2027-01-05T09:00', zone, now)).toBe(true)
  })
})

it('names days briefly', () => {
  expect(S.sayDay('2027-01-01', '2026-12-29', true)).toBe('Fri 1 Jan')
  expect(S.sayDay('2025-01-01', '2026-12-29', true)).toContain('2025')
})

describe('framing', () => {
  it('cuts to the chosen shape and keeps the chosen part', () => {
    expect(R.cropSize(3000, 2000, 0.8)).toMatchObject({ sx: 700, sy: 0, sw: 1600, sh: 2000, cw: 1440, ch: 1800 })
    expect(R.cropSize(3000, 2000, 0.8, { x: 0, y: 0.5 }).sx).toBe(0)
    expect(R.cropSize(3000, 2000, 0.8, { x: 1, y: 0.5 }).sx).toBe(1400)
    for (let i = 0; i < 3000; i++) {
      const [w, h, ratio] = [200 + Math.floor(Math.random() * 6000), 200 + Math.floor(Math.random() * 6000), 0.8 + Math.random() * 1.11]
      const c = R.cropSize(w, h, ratio, { x: Math.random(), y: Math.random() })
      expect(c.cw / c.ch).toBeGreaterThanOrEqual(0.8)
      expect(c.cw / c.ch).toBeLessThanOrEqual(1.91)
      expect(c.cw).toBeLessThanOrEqual(1440)
      expect(c.sx + c.sw).toBeLessThanOrEqual(w + 0.01)
      expect(c.sy + c.sh).toBeLessThanOrEqual(h + 0.01)
    }
  })
  it('keeps only sensible values', () => {
    expect(R.cleanFrame({ shape: '9:16', fill: 1, color: 'red', focus: { a: { x: 4, y: 'no' }, gone: { x: 0, y: 0 } } } as any, ['a'])).toEqual({ shape: 'auto', fill: true, focus: { a: { x: 1, y: 0.5 } } })
    expect(R.postRatio({ shape: '1:1', fill: false, focus: {} }, [{ w: 3, h: 2 }])).toBe(1)
    expect(R.postRatio(undefined, [{ w: 3, h: 2 }])).toBe(1.5)
  })
})

it('finds a time on a day someone picks', () => {
  expect(S.timeOn('2027-01-06', settings, NOW)).toBe('2027-01-06T09:00')
  expect(S.timeOn('2027-01-05', settings, NOW)).toBe('2027-01-05T09:00') // not a posting day
  expect(S.timeOn('2027-01-04', settings, NOW)).toBe('2027-01-04T09:00')
  expect(S.timeOn('2027-01-04', settings, '2027-01-04T10:10')).toBe('2027-01-04T11:00')
  expect(S.timeOn('2027-01-04', settings, '2027-01-04T23:40')).toBeNull()
  expect(S.timeOn('2027-01-03', settings, NOW)).toBeNull()
})

it('sums up earlier posts without being fooled by one lucky one', () => {
  expect([median([]), median([5]), median([1, 2, 900]), median([1, 2, 4, 900])]).toEqual([null, 5, 2, 3])
  const p = (i: number, likes: number) => ({ id: `${i}`, date: S.addDays('2027-01-04', -7 * i), permalink: null, title: '', likes, comments: 0, subjects: i % 2 ? ['lake'] : [] })
  const o = overview([p(0, 9999), ...[1, 2, 3, 4, 5].map((i) => p(i, i * 10))], '2027-01-04')
  expect(o.recentCount).toBe(5) // today's post is still collecting likes
  expect(o.weekdays[0]).toEqual({ name: 'Monday', likes: 30, count: 5 })
  expect(o.weekdays[1].likes).toBeNull()
  expect(o.subjects).toEqual([{ name: 'Lake', likes: 30, count: 3 }])
  expect(o.before).toBeNull()
})

describe('setup', () => {
  const base = { inboxFolders: [], connected: false, cloud: null, settings: R.DEFAULT_SETTINGS, captionsLastRun: null, photos: [] } as any
  const cloud = { publishing: 'test', instagram: { connected: true, username: 'me' }, threads: { connected: false }, photos: { connected: true }, lastRun: '2027-01-04T09:00:00Z', code: CLOUD_CODE, log: [] }
  const done = (s: any) => steps(s).filter((x) => x.done).map((x) => x.id)
  it('ticks only what really works', () => {
    expect(done(base)).toEqual([])
    expect(done({ ...base, cloud })).toEqual([]) // an answer from before disconnecting counts for nothing
    expect(done({ ...base, connected: true, cloud })).toEqual(['online', 'connect', 'instagram', 'schedule'])
    expect(done({ ...base, settings: { ...R.DEFAULT_SETTINGS, threads: { enabled: false, topicTag: '' } } })).toEqual(['threads'])
  })
  it('writes a prompt that fits the computer and never asks for secrets', () => {
    const facts = { online: 'C:\\x y\\online half', captions: 'C:\\x y\\captions', steps: steps(base) }
    const win = aiPrompt({ ...facts, platform: 'win32' })
    expect(win).toContain('npx.cmd vercel@latest deploy --prod')
    expect(win).not.toMatch(/npx vercel|autopilot|undefined|test mode|IG_ACCESS_TOKEN|THREADS_APP/i)
    expect(win).toContain('Never ask me to paste a password')
  })
  it('opens Claude with the whole request, on any computer', () => {
    const folder = 'C:\\Users\\Zoë & co\\captions'
    const link = new URL(claudeLink(PROMPT(folder), folder))
    expect(link.href).toMatch(/^claude:\/\/code\/new\?/)
    expect([link.searchParams.get('q'), link.searchParams.get('folder')]).toEqual([PROMPT(folder), folder])
    expect(TASK_PROMPT(folder)).toContain(`every day at ${NIGHT}`)
  })
  it('knows the same number as the online half', () => {
    const server = readFileSync(new URL('../../cloud/organizer/server.py', import.meta.url), 'utf8')
    expect(Number(/^CODE = (\d+)/m.exec(server)![1])).toBe(CLOUD_CODE)
  })
})

describe('frames', () => {
  /** A picture with noise in it, and a plain frame of t, r, b, l around it. */
  const picture = (w: number, h: number, [t, r, b, l]: number[], frame: number, inside = (x: number, y: number) => 60 + ((x * 7 + y * 13) % 120)) => {
    const d = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.fill(x < l || x >= w - r || y < t || y >= h - b ? frame : inside(x, y), (y * w + x) * 4, (y * w + x) * 4 + 3)
    return d
  }
  it('finds a frame that is part of the picture', () => {
    const near = (got: any, x: number, y: number, w: number, h: number) => { for (const [k, v] of Object.entries({ x, y, w, h })) expect(Math.abs(got[k] - v)).toBeLessThan(0.02) }
    near(F.findFrame(picture(400, 500, [100, 20, 100, 20], 255), 400, 500), 0.05, 0.2, 0.9, 0.6)
    near(F.findFrame(picture(400, 500, [110, 0, 110, 0], 0), 400, 500), 0, 0.22, 1, 0.56)
    near(F.findFrame(picture(400, 500, [20, 20, 90, 20], 252), 400, 500), 0.05, 0.04, 0.9, 0.78)
  })
  it('leaves photos without a frame alone', () => {
    expect(F.findFrame(picture(400, 500, [0, 0, 0, 0], 255), 400, 500)).toBeNull()
    expect(F.findFrame(picture(400, 500, [200, 0, 0, 0], 0), 400, 500)).toBeNull() // a black sky
    expect(F.findFrame(picture(400, 500, [160, 0, 60, 0], 0, (x, y) => (x > 150 && x < 200 && y > 170 ? 200 : 5)), 400, 500)).toBeNull() // a lamp in the night
    expect(F.findFrame(picture(400, 500, [500, 0, 0, 0], 255), 400, 500)).toBeNull()
    expect(F.findFrame(picture(400, 500, [40, 40, 40, 40], 128), 400, 500)).toBeNull() // grey is not a frame
  })
  it('draws an even frame that fits the shape of the photo', () => {
    for (const [w, h] of [[3000, 2000], [2000, 2500], [2000, 2000], [900, 600]]) for (const border of [1, 4, 10, 20]) {
      const s = F.placeSlide(w, h, F.framedRatio(w / h, border), border, false)
      expect(Math.abs(s.dx - s.dy)).toBeLessThanOrEqual(border === 4 ? 2 : 3)
      expect(Math.abs(s.dx - (Math.min(s.cw, s.ch) * border) / 100)).toBeLessThanOrEqual(3)
      expect(s.dw).toBeLessThanOrEqual(w + 2)
    }
    for (let i = 0; i < 3000; i++) {
      const [w, h, ratio, border] = [200 + Math.floor(Math.random() * 6000), 200 + Math.floor(Math.random() * 6000), 0.8 + Math.random() * 1.11, Math.floor(Math.random() * 41) / 2]
      const s = F.placeSlide(w, h, ratio, border, i % 2 === 0, { x: Math.random(), y: Math.random() })
      expect(s.cw / s.ch).toBeGreaterThanOrEqual(0.8)
      expect(s.cw / s.ch).toBeLessThanOrEqual(1.91)
      expect(s.cw).toBeLessThanOrEqual(1440)
      expect(Math.min(s.dx, s.dy)).toBeGreaterThanOrEqual(0)
      expect(Math.max(s.dx + s.dw - s.cw, s.dy + s.dh - s.ch)).toBeLessThanOrEqual(0)
      expect(s.sx + s.sw).toBeLessThanOrEqual(w + 0.01)
      expect(s.sy + s.sh).toBeLessThanOrEqual(h + 0.01)
      expect(Math.abs(s.dw / s.dh / (s.sw / s.sh) - 1)).toBeLessThan(0.03)
    }
  })
  it('a post follows Settings until it has its own frame, and keeps its look once posted', () => {
    const settings = { ...R.DEFAULT_SETTINGS, border: 5 }
    expect(F.lookOf({ status: 'draft' }, settings)).toEqual({ border: 5, color: '#ffffff', trim: true })
    expect(F.lookOf({ status: 'draft' }, R.DEFAULT_SETTINGS)).toEqual({ border: 0, color: '#ffffff', trim: false })
    expect(F.lookOf({ status: 'approved', frame: { ...R.NO_FRAME, border: 0, color: '#000000' } }, settings)).toEqual({ border: 0, color: '#000000', trim: true })
    expect(F.lookOf({ status: 'posted' }, settings)).toMatchObject({ border: 0, trim: false })
    expect(R.cleanFrame({ ...R.NO_FRAME, border: 90 }, []).border).toBe(20)
  })
})

it('suggests only a few posts, and never more on top of a pile', () => {
  const idea = (n: number, over = {}) => ({ id: `s${n}`, status: 'draft', suggested: true, photoIds: [], typed: [], images: [], alts: {}, hashtags: ['#a'], caption: 'x', threadsText: 'y', scheduledAt: null, captioned: true, origin: 'new', ...over }) as any
  const inbox = [{ id: 'p', root: '/', path: '/p.jpg', name: 'p.jpg', folder: '', exportedAt: 1, w: 3, h: 2 }]
  const todo = (posts: any[]) => buildTodo({ posts, photos: [], inbox, settings: R.DEFAULT_SETTINGS }, { post: (i) => i, inbox: (p) => p.path, has: () => true }, '')
  expect([todo([]).rules.suggestions, todo([]).unusedPhotos.length]).toEqual([5, 1])
  expect(todo([idea(1), idea(2)]).rules.suggestions).toBe(3)
  expect(todo([1, 2, 3, 4, 5, 6].map((n) => idea(n))).unusedPhotos).toEqual([])
  expect([idea(1), idea(1, { typed: ['caption'] }), idea(1, { scheduledAt: '2027-01-01T09:00' }), idea(1, { status: 'approved' })].map(R.isSuggestion)).toEqual([true, false, false, false])
})

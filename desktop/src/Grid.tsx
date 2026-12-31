import { useMemo, useState } from 'react'
import { bareSize, innerOf, lookOf } from '../shared/frames'
import { postRatio } from '../shared/rules'
import { dayOf, isUpcoming, plannedFillers, sayDay } from '../shared/schedule'
import type { Post } from '../shared/types'
import type { Shared } from './App'
import { attempt, call } from './api'
import { Empty, Icon, label, photoBox, Thumb, withoutFrame } from './ui'

interface Tile { key: string; photo?: string; many: boolean; at: string; post?: Post; note: string; kind: 'next' | 'draft' | 'auto' | 'old' }

/** The cover as the profile shows it: with its frame, cut to the profile's 3:4. */
function Slide({ tile: { photo, post }, state, here }: { tile: Tile } & Pick<Shared, 'state' | 'here'>) {
  const cover = state.photos.find((p) => p.id === photo)
  const { border, color, trim } = post ? lookOf(post, state.settings) : { border: 0, color: '', trim: false }
  if (!post || !cover || !here.has(cover.id) || (!border && !trim)) return <Thumb id={photo} here={here} />
  const photos = post.photoIds.flatMap((id) => { const p = state.photos.find((x) => x.id === id); return p ? [bareSize(p, trim)] : [] })
  const ratio = postRatio(post.frame, photos, border)
  const focus = post.frame?.focus[cover.id] ?? { x: 0.5, y: 0.5 }
  return (
    <span className="thumb slide" style={{ aspectRatio: String(ratio), background: color }}>
      <img src={`photo://thumb/${cover.id}`} alt="" loading="lazy" draggable={false} style={{ ...photoBox(ratio, border), ...withoutFrame(innerOf(cover, trim)), objectFit: post.frame?.fill ? 'cover' : 'contain', objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }} />
    </span>
  )
}

export function Grid({ state, now, here, open }: Shared) {
  const [drafts, setDrafts] = useState(true)
  const [over, setOver] = useState<string | null>(null)
  const { posts, photos, settings, skips } = state
  const today = now.slice(0, 10)
  const tiles = useMemo(() => {
    const list: Tile[] = []
    for (const p of posts) {
      const day = dayOf(p, settings.timezone)
      if (!day) continue
      const base = { key: p.id, photo: p.photoIds[0], many: p.photoIds.length > 1, post: p }
      if (isUpcoming(p) && (p.status === 'approved' || (drafts && p.scheduledAt! >= now))) list.push({ ...base, at: p.scheduledAt!, note: sayDay(day, today, true), kind: p.status === 'draft' ? 'draft' : 'next' })
      else if (['posted', 'publishing', 'unclear'].includes(p.status)) list.push({ ...base, at: p.postedAt ?? p.attemptedAt ?? day, note: '', kind: 'old' })
    }
    for (const f of plannedFillers(posts, settings, skips, now, 21)) if (f.post && !f.skipped) list.push({ key: `f${f.day}`, photo: f.post.photoIds[0], many: true, at: `${f.day}T${f.time}`, post: f.post, note: `${sayDay(f.day, today, true)}, if free`, kind: 'auto' })
    const own = new Set(posts.map((p) => p.mediaId).filter(Boolean))
    const feed = new Map<string, Tile>()
    for (const p of photos) {
      if (!p.firstPosted || !p.sourceMediaId || own.has(p.sourceMediaId)) continue
      const seen = feed.get(p.sourceMediaId)
      if (seen) seen.many = true
      else feed.set(p.sourceMediaId, { key: p.sourceMediaId, photo: p.id, many: false, at: p.firstPosted, note: '', kind: 'old' })
    }
    const rank = (t: Tile) => (t.kind === 'old' ? 0 : 1)
    return [...list, ...feed.values()].sort((a, b) => rank(b) - rank(a) || b.at.localeCompare(a.at))
  }, [posts, photos, settings, skips, now, today, drafts])

  return (
    <div className="page">
      <header className="bar">
        <h1>Grid</h1><span className="quiet">Your profile as it will look. Drag upcoming posts to trade their days.</span>
        <span className="spacer" />
        <label className="check"><input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.target.checked)} />Show drafts</label>
      </header>
      {tiles.length === 0 ? <Empty title="Nothing to show yet"><p>Posts with a day appear here, above what is already on your profile.</p></Empty> : (
        <div className="scroll">
          <div className="profile">
            {tiles.map((t) => {
              const moves = t.kind === 'next' || t.kind === 'draft'
              return (
                <button key={t.key} className={`cell ${t.kind}${over === t.key ? ' target' : ''}`} draggable={moves} aria-label={t.post ? label(t.post) : 'Older post'} disabled={!t.post}
                  onClick={() => t.post && open(t.post.id)}
                  onDragStart={(e) => e.dataTransfer.setData('text/post', t.post!.id)}
                  onDragOver={(e) => { if (moves && e.dataTransfer.types.includes('text/post')) { e.preventDefault(); setOver(t.key) } }}
                  onDragLeave={() => setOver(null)}
                  onDrop={(e) => { setOver(null); const a = e.dataTransfer.getData('text/post'); if (a && t.post && a !== t.post.id) void attempt(call('swapDates', { a, b: t.post.id }), 'Days swapped.') }}>
                  <Slide tile={t} state={state} here={here} />
                  {t.many && <span className="many"><Icon name="stack" size={15} /></span>}
                  {t.note && <span className="tag">{t.kind === 'draft' ? `${t.note} · draft` : t.note}</span>}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

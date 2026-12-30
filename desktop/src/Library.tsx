import { useMemo, useState } from 'react'
import { lastUsed, MAX_SLIDES, whyNotReusable } from '../shared/rules'
import { sayDay } from '../shared/schedule'
import type { Photo } from '../shared/types'
import type { Shared } from './App'
import { attempt, call } from './api'
import { Dialog, Empty, Icon, Preview, Thumb } from './ui'

type Filter = 'all' | 'free' | 'untagged'

export function Library({ state, now, here, open, go }: Shared) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [chosen, setChosen] = useState<string[]>([])
  const [sort, setSort] = useState<'new' | 'liked'>('new')
  const [looking, setLooking] = useState<string | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const today = now.slice(0, 10)
  const posted = useMemo(() => state.photos.filter((p) => p.firstPosted && !p.dismissed), [state.photos])
  const free = useMemo(() => new Set(posted.filter((p) => !whyNotReusable(p, state.settings, today)).map((p) => p.id)), [posted, state.settings, today])
  const subjects = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of posted) for (const s of p.subjects) counts.set(s, (counts.get(s) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14)
  }, [posted])
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const list = posted.filter((p) => (filter === 'all' || (filter === 'free' ? free.has(p.id) : !p.subjects.length)) && words.every((w) => p.subjects.some((s) => s.includes(w)) || p.place.toLowerCase().includes(w)))
    .sort((a, b) => (sort === 'liked' ? (b.likes ?? -1) - (a.likes ?? -1) : 0) || (b.firstPosted ?? '').localeCompare(a.firstPosted ?? '') || a.id.localeCompare(b.id))
  const picked = chosen.filter((id) => posted.some((p) => p.id === id))
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  const photo = detail ? state.photos.find((p) => p.id === detail) : undefined
  const untagged = posted.filter((p) => !p.subjects.length).length

  if (!posted.length) return (
    <div className="page"><header className="bar"><h1>Library</h1></header>
      <Empty title="Your posted photos will be here"><p>Remixes are built from them. Bring over your older Instagram posts.</p><button className="primary" onClick={() => go('settings')}>Open import settings</button></Empty>
    </div>
  )
  return (
    <div className="page">
      <header className="bar">
        <h1>Library</h1>
        <input type="search" className="search" placeholder="Search a subject or place" aria-label="Search the library" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="group" role="group" aria-label="Filter">
          {([['all', `All ${posted.length}`], ['free', `Can return ${free.size}`], ['untagged', `No subject ${untagged}`]] as [Filter, string][]).map(([k, n]) => <button key={k} aria-pressed={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{n}</button>)}
        </div>
        <span className="spacer" />
        {posted.some((p) => p.likes) && <select className="sort" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as 'new' | 'liked')}><option value="new">Newest first</option><option value="liked">Most liked first</option></select>}
      </header>
      <div className="chips">{subjects.map(([s, n]) => <button key={s} aria-pressed={query === s} className={query === s ? 'on' : ''} onClick={() => setQuery(query === s ? '' : s)}>{s} <small>{n}</small></button>)}</div>
      {list.length === 0 ? <Empty title="No photos match"><button onClick={() => { setQuery(''); setFilter('all') }}>Show all photos</button></Empty> : (
        <div className="scroll">
          <div className="tiles">
            {list.map((p) => {
              const n = picked.indexOf(p.id)
              return (
                <div key={p.id} className={`tile${n >= 0 ? ' chosen' : ''}`} style={{ aspectRatio: `${Math.max(0.6, Math.min(1.9, p.w / p.h))}` }}>
                  <button className="cover" aria-label={p.place || p.subjects.join(', ') || 'Photo'} onClick={() => setDetail(p.id)}><Thumb id={p.id} here={here} /></button>
                  {here.has(p.id) && <button className="peek" tabIndex={-1} aria-label="Look closer" title="Look closer" onClick={() => setLooking(p.id)}><Icon name="expand" size={14} /></button>}
                  <button className="pick" aria-pressed={n >= 0} aria-label="Choose for a remix" onClick={() => toggle(p.id)}>{n >= 0 ? n + 1 : <Icon name="plus" size={14} />}</button>
                  {!free.has(p.id) && <span className="tag">Resting</span>}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {picked.length > 0 && (
        <div className="action-bar">
          <b>{picked.length} chosen</b><button className="plain" onClick={() => setChosen([])}>Clear</button>
          {picked.some((id) => !free.has(id)) && <span className="quiet">Some were shown recently.</span>}
          <span className="spacer" />
          <button className="primary" disabled={picked.length < 2 || picked.length > MAX_SLIDES} onClick={() => void attempt(call('createPost', { photoIds: picked, origin: 'remix' }).then((id) => { setChosen([]); open(id) }))}>{picked.length < 2 ? 'Choose one more' : picked.length > MAX_SLIDES ? `At most ${MAX_SLIDES}` : 'Make a remix'}</button>
        </div>
      )}
      {looking && <Preview start={looking} list={list.filter((p) => here.has(p.id)).map((p) => ({ id: p.id, name: p.place || 'Photo', note: p.subjects.join(', '), from: 'copy' }))} close={() => setLooking(null)} />}
      {photo && <Details photo={photo} here={here} today={today} why={whyNotReusable(photo, state.settings, today)} close={() => setDetail(null)} />}
    </div>
  )
}

function Details({ photo, here, today, why, close }: { photo: Photo; here: Set<string>; today: string; why: string | null; close: () => void }) {
  const [subjects, setSubjects] = useState(photo.subjects.join(', '))
  const [place, setPlace] = useState(photo.place)
  const [alt, setAlt] = useState(photo.alt ?? '')
  const last = lastUsed(photo)
  const reason = why?.replace(/\d{4}-\d\d-\d\d/, (d) => sayDay(d, today, true))
  return (
    <Dialog title={photo.place || 'Photo'} onClose={close}>
      <div className="details">
        <Thumb id={photo.id} here={here} />
        <div>
          <label className="field"><span className="field-top"><b>Subjects</b></span><input value={subjects} placeholder="lake, mountain" onChange={(e) => setSubjects(e.target.value)} /></label>
          <label className="field"><span className="field-top"><b>Place</b></span><input value={place} onChange={(e) => setPlace(e.target.value)} /></label>
          <label className="field"><span className="field-top"><b>Description</b></span><textarea rows={2} maxLength={1000} value={alt} placeholder="What the photo shows, for people who can’t see it" onChange={(e) => setAlt(e.target.value)} /></label>
          <p className="quiet">{last && `Last shown ${sayDay(last, today, true).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase())}. `}{reason ? `${reason}.` : 'Can be used in a remix.'}</p>
          <ul className="history">{photo.uses.map((u) => <li key={u.date + u.kind + u.post}><span>{sayDay(u.date, today, true)}</span><span>{{ original: 'First posted', repost: 'Repost', remix: 'Remix' }[u.kind]}</span>{u.post.startsWith('https://') && <button className="plain" onClick={() => void call('openLink', { url: u.post })}>Open</button>}</li>)}</ul>
        </div>
      </div>
      <footer><span className="spacer" /><button onClick={close}>Close</button><button className="primary" onClick={() => void attempt(call('savePhoto', { id: photo.id, patch: { subjects: subjects.split(','), place, alt } }).then(close), 'Saved.')}>Save</button></footer>
    </Dialog>
  )
}

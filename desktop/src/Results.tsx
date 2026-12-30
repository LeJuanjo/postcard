import { useEffect, useMemo, useState } from 'react'
import { MIN_POSTS, overview, type Bar } from '../shared/results'
import { sayDay } from '../shared/schedule'
import type { Results as Data } from '../shared/types'
import type { Shared } from './App'
import { call } from './api'
import { Empty, Thumb } from './ui'

let last: Data | null = null // shown at once when coming back to this screen

/** How earlier posts did, so the next ones can be planned with that in mind. */
export function Results({ state, now, here, go }: Shared) {
  const [data, setData] = useState(last)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sort, setSort] = useState<'liked' | 'new'>('liked')
  const load = (fresh = false) => {
    setBusy(true)
    setError('')
    call('results', { fresh }).then((r) => { last = r; setData(r) }).catch((e: Error) => setError(e.message)).finally(() => setBusy(false))
  }
  useEffect(() => load(), [state.connected])
  const today = now.slice(0, 10)
  const o = useMemo(() => data && overview(data.posts, today), [data, today])
  const list = useMemo(() => [...(data?.posts ?? [])].sort((a, b) => (sort === 'liked' ? b.likes - a.likes : 0) || b.date.localeCompare(a.date)).slice(0, 60), [data, sort])

  return (
    <div className="page">
      <header className="bar">
        <h1>Results</h1>{data && !error && <span className="quiet">Likes on your photo posts, reposts left out. Read {new Date(data.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.</span>}
        <span className="spacer" />
        {state.connected && <button disabled={busy} onClick={() => load(true)}>{busy ? 'Reading' : 'Read again'}</button>}
      </header>
      {error && data && <p className="note bad">{error}</p>}
      {!data || !o ? (busy ? <Empty title="Reading your posts"><p>This takes a few seconds.</p></Empty>
        : !state.connected ? <Empty title="See what your followers like"><p>Once the online half is connected, this shows which posts, weekdays and subjects do best.</p><button className="primary" onClick={() => go('settings')}>Open settings</button></Empty>
        : <Empty title="The numbers could not be read"><p>{error}</p><button className="primary" onClick={() => load(true)}>Try again</button></Empty>)
        : data.posts.length === 0 ? <Empty title="No photo posts yet"><p>Results appear once you have posted.</p></Empty> : (
          <div className="scroll">
            <div className="figures">
              <div><b>{o.recent ?? '–'}</b><span>typical likes, last {o.recentCount} posts</span>{o.before !== null && o.recent !== null && <small>{o.recent === o.before ? 'The same as' : o.recent > o.before ? `Up from ${o.before} on` : `Down from ${o.before} on`} the {o.beforeCount} before them</small>}</div>
              {o.best && <div><b>{o.best.likes}</b><span>likes, your best post</span><small>{o.best.title || 'No caption'}</small></div>}
            </div>
            <div className="charts">
              <Bars title="By weekday" bars={o.weekdays} />
              <Bars title="By subject" bars={o.subjects} empty="Subjects show once older posts are imported and tagged by the nightly captions." />
            </div>
            <p className="quiet chart-note">Typical means the middle value, so one lucky post does not tip it. Bars built on fewer than {MIN_POSTS} posts are pale: too few to trust. Posts from the last three days are left out, as they are still collecting likes.</p>
            <header className="list-head"><h2>Posts</h2><div className="segments" role="group" aria-label="Sort"><button aria-pressed={sort === 'liked'} onClick={() => setSort('liked')}>Most liked</button><button aria-pressed={sort === 'new'} onClick={() => setSort('new')}>Newest</button></div></header>
            <ul className="result-list">
              {list.map((p) => (
                <li key={p.id}><button disabled={!p.permalink} title="Open on Instagram" onClick={() => p.permalink && void call('openLink', { url: p.permalink })}>
                  <Thumb id={p.photoId} here={here} /><span className="what"><b>{p.title || 'No caption'}</b><small>{sayDay(p.date, today, true)}</small></span><span className="tabular">{p.likes} {p.likes === 1 ? 'like' : 'likes'}<small>{p.comments} {p.comments === 1 ? 'comment' : 'comments'}</small></span>
                </button></li>
              ))}
            </ul>
          </div>
        )}
    </div>
  )
}

function Bars({ title, bars, empty }: { title: string; bars: Bar[]; empty?: string }) {
  const most = Math.max(1, ...bars.map((b) => b.likes ?? 0))
  return (
    <section className="bars"><h2>{title}</h2>
      {bars.length === 0 ? <p className="quiet">{empty}</p> : (
        <table><tbody>{bars.map((b) => (
          <tr key={b.name} className={b.count < MIN_POSTS ? 'few' : ''} title={b.likes === null ? `${b.name}: no posts` : `${b.name}: typically ${b.likes} likes, from ${b.count} ${b.count === 1 ? 'post' : 'posts'}`}>
            <th scope="row">{b.name}</th><td><i style={{ width: b.likes === null ? 0 : `${(b.likes / most) * 100}%` }} /></td><td className="tabular">{b.likes ?? '–'}</td><td className="tabular quiet">{b.count} {b.count === 1 ? 'post' : 'posts'}</td>
          </tr>
        ))}</tbody></table>
      )}
    </section>
  )
}

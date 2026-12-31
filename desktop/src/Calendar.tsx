import { Fragment, useMemo, useState, type DragEvent } from 'react'
import { addDays, dayOf, DAYS, isUpcoming, plannedFillers, sayDay, timeOn, weekday, type Filler } from '../shared/schedule'
import { isSuggestion, waitsForText } from '../shared/rules'
import type { Post } from '../shared/types'
import type { Shared } from './App'
import { attempt, call, say } from './api'
import { Dialog, Icon, label, StatusTag, Thumb } from './ui'

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function Calendar({ state, now, here, open, plan }: Shared) {
  const today = now.slice(0, 10)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [filler, setFiller] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const { posts, settings, skips } = state

  const byDay = useMemo(() => {
    const map = new Map<string, Post[]>()
    for (const p of posts) {
      if (p.status === 'reserve' || (p.status === 'failed' && !p.scheduledAt)) continue
      const day = dayOf(p, settings.timezone)
      if (day) map.set(day, [...(map.get(day) ?? []), p])
    }
    for (const list of map.values()) list.sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''))
    return map
  }, [posts, settings.timezone])
  const fillers = useMemo(() => new Map(plannedFillers(posts, settings, skips, now, 42).map((f) => [f.day, f])), [posts, settings, skips, now])

  const first = `${month}-01`
  let start = addDays(first, -DAYS.indexOf(weekday(first)))
  const next = addDays(first, 32).slice(0, 7)
  let weeks = Math.ceil((Date.parse(`${next}-01`) - Date.parse(start)) / 604800_000)
  // Late in the month what matters is ahead: always show the coming three weeks.
  while (month === today.slice(0, 7) && addDays(start, weeks * 7 - 1) < addDays(today, 20)) {
    if (weeks < 5) weeks++
    else start = addDays(start, 7)
  }
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i))
  const loose = posts.filter((p) => p.status === 'draft' && (!p.scheduledAt || p.scheduledAt < now)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const ideas = loose.filter(isSuggestion)
  const [clearing, setClearing] = useState(false)

  const drop = (e: DragEvent, day: string) => {
    setTarget(null)
    const post = posts.find((p) => p.id === e.dataTransfer.getData('text/post'))
    if (!post) return
    e.preventDefault()
    const kept = post.scheduledAt && post.scheduledAt > now ? `${day}T${post.scheduledAt.slice(11)}` : null
    const to = kept && kept > now ? kept : timeOn(day, settings, now)
    if (!to) { say('This day is over.', { bad: true }); return }
    void attempt(call('move', { id: post.id, scheduledAt: to }))
  }
  const shown = filler ? fillers.get(filler) : undefined

  return (
    <div className="page calendar-page">
      <header className="bar">
        <h1>{new Date(`${first}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h1>
        <div className="group">
          <button className="square" aria-label="Previous month" onClick={() => setMonth(addDays(first, -1).slice(0, 7))}><Icon name="left" /></button>
          <button onClick={() => setMonth(today.slice(0, 7))}>Today</button>
          <button className="square" aria-label="Next month" onClick={() => setMonth(next)}><Icon name="right" /></button>
        </div>
        <span className="spacer" />
        <button className="primary" onClick={() => plan(null)}>New post</button>
      </header>
      <div className="calendar-split">
        <div className="month" style={{ gridTemplateRows: `auto repeat(${weeks}, minmax(104px, 1fr))` }}>
          {WEEK.map((d) => <div className="weekday" key={d}>{d}</div>)}
          {days.map((day) => {
            const list = byDay.get(day) ?? []
            const f = list.some((p) => p.status !== 'draft' && p.status !== 'failed') ? undefined : fillers.get(day)
            return (
              <div key={day} data-day={day} className={['day', (month === today.slice(0, 7) ? day < today : day.slice(0, 7) !== month) && 'outside', day === today && 'today', day < today && 'past', target === day && 'target'].filter(Boolean).join(' ')}
                onDragOver={(e) => { if (day >= today && e.dataTransfer.types.includes('text/post')) { e.preventDefault(); setTarget(day) } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setTarget(null) }}
                onDrop={(e) => drop(e, day)}>
                <time dateTime={day}>{day.endsWith('-01') ? new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : Number(day.slice(8))}</time>
                {timeOn(day, settings, now) && <button className="add-here" aria-label={`New post for ${sayDay(day, today)}`} title="New post for this day" onClick={() => plan(timeOn(day, settings, now))}><Icon name="plus" size={14} /></button>}
                {list.slice(0, 3).map((p) => <Entry key={p.id} post={p} here={here} open={open} small={list.length > 1} />)}
                {list.length > 3 && <span className="more">{list.length - 3} more</span>}
                {f && list.length < 2 && <Ghost filler={f} here={here} small={list.length > 0} onClick={() => setFiller(day)} />}
              </div>
            )
          })}
        </div>
        <aside className="tray" aria-label="Drafts">
          <h2>Drafts</h2>
          {loose.length === 0 && <p className="quiet">Drafts without a day wait here. Drag one onto the calendar.</p>}
          {[...loose.filter((p) => !isSuggestion(p)), ...ideas].map((p, i) => (<Fragment key={p.id}>
            {p === ideas[0] && <h2 className={i ? 'later' : ''}><span>Suggestions</span><button className="plain" onClick={() => setClearing(true)}>Clear all</button></h2>}
            <button key={p.id} className="draft" draggable onDragStart={(e) => { e.dataTransfer.setData('text/post', p.id); e.dataTransfer.effectAllowed = 'move' }} onClick={() => open(p.id)}>
              <Thumb id={p.photoIds[0]} here={here} />
              <span><b>{label(p)}</b><small>{p.scheduledAt ? 'Its day has passed' : `${p.photoIds.length} ${p.photoIds.length === 1 ? 'photo' : 'photos'}`}</small><StatusTag post={p} /></span>
            </button></Fragment>
          ))}
        </aside>
      </div>
      {clearing && (
        <Dialog title="Clear all suggestions?" onClose={() => setClearing(false)}>
          <p>{ideas.length === 1 ? 'The suggested post goes away.' : `The ${ideas.length} suggested posts go away.`} Their photos stay in your inbox, and your own drafts stay too.</p>
          <footer><span className="spacer" /><button onClick={() => setClearing(false)}>Keep them</button><button className="primary" onClick={() => void attempt(call('clearSuggestions').then(() => setClearing(false)), 'Suggestions cleared.')}>Clear all</button></footer>
        </Dialog>
      )}
      {shown && <FillerDialog filler={shown} today={today} here={here} close={() => setFiller(null)} open={open} repostNote={!posts.some((p) => p.status === 'reserve')} />}
    </div>
  )
}

function Entry({ post, here, open, small }: { post: Post; here: Set<string>; open: (id: string) => void; small: boolean }) {
  return (
    <button className={`entry is-${post.status}${small ? ' small' : ''}`} draggable={isUpcoming(post)} onClick={() => open(post.id)}
      onDragStart={(e) => { e.dataTransfer.setData('text/post', post.id); e.dataTransfer.effectAllowed = 'move' }}>
      <Thumb id={post.photoIds[0]} here={here} />
      <span>
        <small>{post.status === 'posted' && <Icon name="check" size={12} />}{post.status === 'posted' ? 'Posted' : post.scheduledAt?.slice(11)}{post.status === 'draft' && ' · draft'}{post.status === 'approved' && waitsForText(post) && <Icon name="moon" size={12} />}</small>
        <b>{label(post)}</b>
      </span>
    </button>
  )
}

function Ghost({ filler, here, small, onClick }: { filler: Filler; here: Set<string>; small: boolean; onClick: () => void }) {
  return (
    <button className={`entry ghost${small ? ' small' : ''}${filler.post && !filler.skipped ? '' : ' plain-sign'}${filler.skipped ? ' skipped' : ''}`} onClick={onClick}>
      {filler.post && !filler.skipped ? <Thumb id={filler.post.photoIds[0]} here={here} /> : <span className="thumb sign"><Icon name="repeat" size={16} /></span>}
      <span><small>{filler.skipped ? 'Skipped' : 'If free'}</small><b>{filler.skipped ? 'No post' : filler.post ? label(filler.post) : filler.kind === 'remix' ? 'Remix' : 'Repost'}</b></span>
    </button>
  )
}

function FillerDialog({ filler, today, here, close, open, repostNote }: { filler: Filler; today: string; here: Set<string>; close: () => void; open: (id: string) => void; repostNote: boolean }) {
  const { post, day, skipped } = filler
  const skip = (on: boolean) => void attempt(call('skipDay', { day, skip: on }).then(close))
  return (
    <Dialog title={skipped ? `${sayDay(day, today)} is skipped` : `${sayDay(day, today)}: ${post ? 'a remix' : 'a repost'}, if nothing else is approved`} onClose={close}>
      {skipped ? <p>Nothing goes out on this day unless you approve a post for it.</p> : post
        ? <><div className="strip">{post.photoIds.map((id) => <Thumb key={id} id={id} here={here} />)}</div><p className="caption-text">{post.caption}</p></>
        : <p>One of your best older posts goes out again, marked [repost]. It is chosen on the day itself.{repostNote && ' Remixes start once the library has at least three older photos of the same subject.'}</p>}
      <footer>
        {skipped ? <button className="primary" onClick={() => skip(false)}>Fill this day again</button> : (
          <>
            <button onClick={() => skip(true)}>Skip this day</button>
            {post && <button onClick={() => void attempt(call('swapFiller', { id: post.id }))}>Another remix</button>}
            {post && <button onClick={() => { close(); open(post.id) }}>Edit remix</button>}
          </>
        )}
        <span className="spacer" /><button onClick={close}>Close</button>
      </footer>
    </Dialog>
  )
}

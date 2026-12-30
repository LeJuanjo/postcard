import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { nightComesFirst } from '../shared/alerts'
import { undescribed } from '../shared/captions'
import { cleanHashtags, fullCaption, MAX_CAPTION, MAX_HASHTAGS, MAX_SLIDES, MAX_THREADS, NO_FRAME, postRatio, problems, waitsForText } from '../shared/rules'
import { countPerDay, instant, nextFreeSlot, sayDay, sayWhen, slotsOn } from '../shared/schedule'
import type { Frame, Post, Shape, TextField } from '../shared/types'
import type { Shared } from './App'
import { askClaude, attempt, call, say } from './api'
import { waitingPhotos } from './Inbox'
import { Dialog, Icon, StatusTag, Thumb } from './ui'

type Draft = Pick<Post, 'caption' | 'hashtags' | 'threadsText' | 'place' | 'alts' | 'frame'>
/** 'Tomorrow, 09:00' in the middle of a sentence. */
const inline = (s: string) => s.replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase())
const fields = (p: Post): Draft => ({ caption: p.caption, hashtags: p.hashtags, threadsText: p.threadsText, place: p.place, alts: p.alts, frame: p.frame })

export function Builder({ state, now, here, post, close }: Shared & { post: Post; close: () => void }) {
  const { settings } = state
  const today = now.slice(0, 10)
  const locked = ['posted', 'publishing', 'unclear'].includes(post.status)
  const [slide, setSlide] = useState(0)
  const [adding, setAdding] = useState(false)
  const [ask, setAsk] = useState<string[] | null>(null)
  const [sure, setSure] = useState(false)
  const [naming, setNaming] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  const [tagText, setTagText] = useState(post.hashtags.join(' '))
  const [draft, setDraft] = useState<Draft>(fields(post))
  const pending = useRef<Partial<Draft>>({})
  const sending = useRef<Partial<Draft>>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Text arriving from the nightly captions shows up, unless that field is being edited.
  useEffect(() => {
    setDraft((d) => ({ ...d, ...fields(post), ...sending.current, ...pending.current }))
    if (!('hashtags' in pending.current) && !('hashtags' in sending.current)) setTagText((t) => (cleanHashtags(t).join() === post.hashtags.join() ? t : post.hashtags.join(' ')))
  }, [post])
  const flush = async () => {
    clearTimeout(timer.current)
    const patch = pending.current
    pending.current = {}
    if (!Object.keys(patch).length) return
    sending.current = { ...sending.current, ...patch }
    try { await call('savePost', { id: post.id, patch }) } finally {
      for (const k of Object.keys(patch) as (keyof Draft)[]) if (sending.current[k] === patch[k]) delete sending.current[k]
    }
  }
  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }))
    Object.assign(pending.current, patch)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void attempt(flush()), 500)
  }
  const last = useRef(flush)
  last.current = flush
  useEffect(() => {
    const leave = () => void last.current()
    window.addEventListener('blur', leave)
    return () => { window.removeEventListener('blur', leave); leave() }
  }, [])

  const photos = useMemo(() => post.photoIds.map((id) => state.photos.find((p) => p.id === id)), [post.photoIds, state.photos])
  const frame = draft.frame ?? NO_FRAME
  const ratio = postRatio(frame, photos.flatMap((p) => (p ? [p] : [])))
  const border = frame.color ?? settings.padColor
  const at = Math.min(slide, Math.max(0, post.photoIds.length - 1))
  const current = photos[at]
  const live: Post = { ...post, ...draft }
  const wrong = problems(live)
  const setPhotos = (photoIds: string[]) => void attempt(flush().then(() => call('savePost', { id: post.id, patch: { photoIds } })))
  const shift = (from: number, to: number) => {
    const ids = [...post.photoIds]
    ids.splice(to, 0, ...ids.splice(from, 1))
    setPhotos(ids)
    setSlide(to)
  }
  const reframe = (patch: Partial<Frame>) => edit({ frame: { ...frame, ...patch } })
  // Moving a photo inside its frame: only along the side that is cut off.
  const pull = useRef<{ x: number; y: number } | null>(null)
  const focus = (current && frame.focus[current.id]) || { x: 0.5, y: 0.5 }
  const loose = current ? { x: current.w / current.h > ratio * 1.001, y: current.w / current.h < ratio / 1.001 } : { x: false, y: false }
  const movable = !locked && frame.fill && (loose.x || loose.y)
  const nudge = (dx: number, dy: number) => {
    if (!current) return
    const part = (v: number) => Math.min(1, Math.max(0, v))
    reframe({ focus: { ...frame.focus, [current.id]: { x: loose.x ? part(focus.x + dx) : 0.5, y: loose.y ? part(focus.y + dy) : 0.5 } } })
  }
  const slideBy = (e: PointerEvent<HTMLDivElement>) => {
    if (!pull.current || !current) return
    const box = e.currentTarget.getBoundingClientRect()
    const [dx, dy] = [e.clientX - pull.current.x, e.clientY - pull.current.y]
    pull.current = { x: e.clientX, y: e.clientY }
    const shape = current.w / current.h
    nudge(loose.x ? -dx / (box.height * shape - box.width) : 0, loose.y ? -dy / (box.width / shape - box.height) : 0)
  }
  const nudgeKey = (e: KeyboardEvent) => {
    const by: Record<string, [number, number]> = { ArrowLeft: [-0.03, 0], ArrowRight: [0.03, 0], ArrowUp: [0, -0.03], ArrowDown: [0, 0.03] }
    if (!movable || !by[e.key]) return
    e.preventDefault()
    e.stopPropagation()
    nudge(...by[e.key])
  }
  const sets = settings.hashtagSets
  const useTags = (tags: string[]) => {
    const before = draft.hashtags
    const put = (t: string[]) => { setTagText(t.join(' ')); edit({ hashtags: t }) }
    put(tags)
    if (before.length && before.join() !== tags.join()) say('Hashtags replaced.', { undo: () => put(before) })
  }
  const again = post.origin === 'new' && !locked ? photos.filter((p) => p?.firstPosted) : []
  const written = (f: TextField) => post.typed.includes(f)
  const helper = (f: TextField): ReactNode => locked ? null : written(f) ? null : post.captioned && draft[f].length ? 'Written by the nightly captions. Change anything you like.' : <><Icon name="moon" size={13} />Written tonight. Or type your own.</>
  const bare = locked ? [] : undescribed(live)
  const free = nextFreeSlot(state.posts, settings, now, post.id)
  const when = post.scheduledAt ?? free
  const inTime = !when || nightComesFirst(when, settings.timezone, new Date())
  const clash = post.scheduledAt && !locked ? (countPerDay(state.posts, settings, post.id).get(post.scheduledAt.slice(0, 10)) ?? 0) >= settings.maxPerDay : false
  const past = !!post.scheduledAt && post.scheduledAt < now && post.status !== 'approved'
  const here_ = Intl.DateTimeFormat().resolvedOptions().timeZone
  const local = when && here_ !== settings.timezone ? instant(when, settings.timezone).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null

  const run = async (name: string, work: () => Promise<unknown>) => { setBusy(name); await attempt(flush().then(work)); setBusy('') }
  const approve = () => run('approve', async () => {
    const scheduledAt = past || !post.scheduledAt ? free ?? undefined : post.scheduledAt
    await call('approve', { id: post.id, scheduledAt })
    say(waitsForText(live) ? `Approved for ${inline(sayWhen(scheduledAt!, today))}. The caption is written tonight.` : `Approved for ${inline(sayWhen(scheduledAt!, today))}.${bare.length && !inTime ? ` ${bare.length === 1 ? 'One photo has' : `${bare.length} photos have`} no description, and it goes out before tonight’s captions.` : ''}`)
    close()
  })
  const keys = useRef<(e: globalThis.KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (e.defaultPrevented || document.querySelector('dialog[open]')) return
    const typing = (e.target as HTMLElement).matches('input, textarea, select')
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { if (!locked && post.status !== 'reserve' && post.status !== 'approved' && !busy && !wrong.length) { e.preventDefault(); void approve() } }
    else if (e.key === 'Escape') { if (typing) (e.target as HTMLElement).blur(); else close() }
    else if (!typing && e.key === 'ArrowRight') setSlide(Math.min(post.photoIds.length - 1, at + 1))
    else if (!typing && e.key === 'ArrowLeft') setSlide(Math.max(0, at - 1))
  }
  useEffect(() => { const f = (e: globalThis.KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [])
  const now_ = (confirmed: boolean) => run('now', async () => {
    const r = await call('postNow', { id: post.id, confirmed }).finally(() => setAsk(null))
    if (r.ask) { setAsk(r.ask); return }
    say(r.test ? 'This post is ready, but posting is off, so nothing was posted. You can turn it on in Settings.' : 'Posted to Instagram.')
  })
  const remove = () => run('delete', async () => { pending.current = {}; await call('deletePost', { id: post.id }); say('Post deleted. Its photos are back in the inbox.'); close() })

  return (
    <div className="page builder">
      <header className="bar">
        <button className="square" aria-label="Back" onClick={close}><Icon name="left" /></button>
        <h1>{locked ? 'Post' : post.status === 'reserve' ? 'Remix kept ready' : post.origin === 'remix' ? 'Remix' : 'Post'}</h1>
        <StatusTag post={live} />
        <span className="spacer" />
        {!locked && (waitsForText(live) || bare.length > 0) && <button onClick={() => void attempt(flush().then(() => askClaude('now')))}>Write captions now</button>}
        {post.permalink && <button onClick={() => void call('openLink', { url: post.permalink! })}><Icon name="link" size={16} />Instagram</button>}
        {post.threads?.permalink && <button onClick={() => void call('openLink', { url: post.threads!.permalink! })}><Icon name="link" size={16} />Threads</button>}
        {!locked && post.status !== 'reserve' && <button onClick={() => setSure(true)}>Delete</button>}
      </header>
      <div className="builder-split">
        <section className="stage" aria-label="Photos">
          <div className="frame-space">
            <div className={`frame${frame.fill ? ' filled' : ''}${movable ? ' movable' : ''}`} style={{ aspectRatio: String(ratio), background: border, '--ratio': ratio } as React.CSSProperties}
              tabIndex={movable ? 0 : undefined} role={movable ? 'group' : undefined} aria-label={movable ? 'Photo in its frame. Drag it, or use the arrow keys, to choose the part that shows' : undefined} onKeyDown={nudgeKey}
              onPointerDown={(e) => { if (movable && !(e.target as HTMLElement).closest('button')) { pull.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId) } }} onPointerMove={slideBy} onPointerUp={() => { pull.current = null }} onPointerCancel={() => { pull.current = null }}>
              {post.photoIds[at] && (here.has(post.photoIds[at]) ? <img src={`photo://copy/${post.photoIds[at]}`} alt={draft.alts[post.photoIds[at]] ?? ''} draggable={false} style={{ objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }} /> : <span className="quiet">This photo is still arriving</span>)}
              {post.photoIds.length > 1 && <span className="counter">{at + 1}/{post.photoIds.length}</span>}
              {at > 0 && <button className="turn prev" aria-label="Previous photo" onClick={() => setSlide(at - 1)}><Icon name="left" /></button>}
              {at < post.photoIds.length - 1 && <button className="turn next" aria-label="Next photo" onClick={() => setSlide(at + 1)}><Icon name="right" /></button>}
            </div>
          </div>
          <div className="strip" role="list">
            {post.photoIds.map((id, i) => (
              <button key={id} role="listitem" className={i === at ? 'on' : ''} draggable={!locked} aria-label={`Photo ${i + 1}`} onClick={() => setSlide(i)}
                onDragStart={(e) => e.dataTransfer.setData('text/slide', String(i))} onDragOver={(e) => { if (e.dataTransfer.types.includes('text/slide')) e.preventDefault() }}
                onDrop={(e) => { const from = e.dataTransfer.getData('text/slide'); if (from && Number(from) !== i) shift(Number(from), i) }}><Thumb id={id} here={here} />{i === 0 && post.photoIds.length > 1 && <span>Cover</span>}</button>
            ))}
            {!locked && post.photoIds.length < MAX_SLIDES && <button className="add" aria-label="Add photos" onClick={() => setAdding(true)}><Icon name="plus" /></button>}
          </div>
          {!locked && (
            <div className="frame-tools">
              {post.photoIds.length > 1 && (
                <div className="group">
                  <button className="square" aria-label="Move left" title="Move left" disabled={at === 0} onClick={() => shift(at, at - 1)}><Icon name="left" size={16} /></button>
                  <button className="square" aria-label="Move right" title="Move right" disabled={at === post.photoIds.length - 1} onClick={() => shift(at, at + 1)}><Icon name="right" size={16} /></button>
                  <button disabled={at === 0} onClick={() => shift(at, 0)}>Make cover</button>
                  <button onClick={() => { setPhotos(post.photoIds.filter((_, i) => i !== at)); setSlide(Math.max(0, at - 1)) }}>Remove</button>
                </div>
              )}
              <div className="segments" role="group" aria-label="Shape">{([['auto', 'Auto'], ['4:5', '4:5'], ['1:1', 'Square'], ['3:2', '3:2']] as [Shape, string][]).map(([shape, name]) => <button key={shape} aria-pressed={frame.shape === shape} onClick={() => reframe({ shape })}>{name}</button>)}</div>
              <div className="segments" role="group" aria-label="Fit"><button aria-pressed={!frame.fill} onClick={() => reframe({ fill: false })}>Whole</button><button aria-pressed={frame.fill} onClick={() => reframe({ fill: true })}>Fill</button></div>
              {frame.fill ? <small className="quiet">{movable ? 'Drag the photo to choose what shows.' : 'This photo already fits.'}</small> : (
                <div className="swatches" role="group" aria-label="Border colour">{[...new Set(['#ffffff', '#000000', settings.padColor.toLowerCase()])].map((c) => <button key={c} style={{ background: c }} aria-label={c === '#ffffff' ? 'White border' : c === '#000000' ? 'Black border' : 'Border colour from Settings'} aria-pressed={border.toLowerCase() === c} onClick={() => reframe({ color: c })} />)}<label className="swatch-own" title="Another colour"><input type="color" aria-label="Another border colour" value={border} onChange={(e) => reframe({ color: e.target.value })} /></label></div>
              )}
            </div>
          )}
          {again.length > 0 && <p className="note">{again.length === 1 ? 'One of these photos was' : `${again.length} of these photos were`} already posted ({again.map((p) => sayDay(p!.firstPosted!, today, true)).slice(0, 2).join(', ')}).</p>}
        </section>

        <section className="form" aria-label="Text and date">
          <fieldset disabled={locked}>
            <Field title="Caption" count={[...fullCaption(live)].length} max={MAX_CAPTION} help={helper('caption')}>
              <textarea rows={4} value={draft.caption} placeholder={locked ? '' : 'Caption'} onChange={(e) => edit({ caption: e.target.value })} />
            </Field>
            <Field title="Hashtags" count={draft.hashtags.length} max={MAX_HASHTAGS} help={helper('hashtags')}>
              <input value={tagText} placeholder={locked ? '' : '#lakebled #slovenia'} onChange={(e) => { setTagText(e.target.value); edit({ hashtags: cleanHashtags(e.target.value) }) }} onBlur={() => setTagText(draft.hashtags.join(' '))} />
            </Field>
            {!locked && (sets.length > 0 || draft.hashtags.length > 0) && (
              <div className="tag-sets" role="group" aria-label="Saved hashtags">
                {sets.map((s) => <button type="button" key={s.name} title={s.tags.join(' ')} aria-pressed={s.tags.join() === draft.hashtags.join()} onClick={() => useTags(s.tags)}>{s.name}</button>)}
                {draft.hashtags.length > 0 && draft.hashtags.length <= MAX_HASHTAGS && !sets.some((s) => s.tags.join() === draft.hashtags.join()) && <button type="button" className="plain" onClick={() => setNaming('')}>Save these hashtags</button>}
              </div>
            )}
            {settings.threads.enabled && (
              <Field title="Threads" count={[...draft.threadsText].length} max={MAX_THREADS} help={helper('threadsText')}>
                <textarea rows={3} value={draft.threadsText} placeholder={locked ? '' : 'Text for Threads'} onChange={(e) => edit({ threadsText: e.target.value })} />
              </Field>
            )}
            <Field title="Place"><input value={draft.place} onChange={(e) => edit({ place: e.target.value })} /></Field>
            {current && (
              <Field title={post.photoIds.length > 1 ? `Description of photo ${at + 1}` : 'Photo description'} note={bare.length && post.photoIds.length > 1 ? `${post.photoIds.length - bare.length} of ${post.photoIds.length} described` : undefined}
                help={!bare.includes(current.id) ? null : inTime ? <><Icon name="moon" size={13} />Written tonight. Or type your own.</> : 'This goes out before tonight’s captions, so write it yourself.'}>
                <textarea rows={2} maxLength={1000} value={draft.alts[current.id] ?? ''} placeholder={locked ? '' : 'What the photo shows, for people who can’t see it'} onChange={(e) => edit({ alts: { ...draft.alts, [current.id]: e.target.value } })} />
              </Field>
            )}
          </fieldset>

          {post.status === 'posted' && <p className="note">Posted {inline(sayDay((post.postedAt ?? '').slice(0, 10) || today, today))}.{post.threads?.status === 'failed' && ` Threads did not take it: ${post.threads.error ?? 'no reason given'}.`} Instagram does not let apps change a post afterwards.</p>}
          {post.status === 'reserve' && <p className="note">This goes out on a free posting day, without asking you. Your changes are kept.</p>}
          {!locked && post.status !== 'reserve' && (
            <div className="schedule">
              <label className="field"><span className="field-top"><b>Goes out</b></span>
                <input type="datetime-local" value={when ?? ''} min={now} onChange={(e) => { if (e.target.value) void attempt(flush().then(() => call('savePost', { id: post.id, patch: { scheduledAt: e.target.value.slice(0, 16) } }))) }} />
              </label>
              <p className="quiet">
                {past ? 'That time has passed. ' : ''}{(!post.scheduledAt || past) && (free ? (past ? `Next free slot: ${inline(sayWhen(free, today))}. ` : 'The next free slot. ') : 'No posting days are set. ')}
                {when && `${settings.timezone.split('/').pop()!.replace(/_/g, ' ')} time${local ? `, ${local} for you` : ''}.`}
              </p>
              {post.scheduledAt && free && free !== post.scheduledAt && !past && <button className="plain" onClick={() => void attempt(flush().then(() => call('savePost', { id: post.id, patch: { scheduledAt: free } })))}>Use next free slot</button>}
              {clash && <p className="note">Another post is planned for this day. {settings.maxPerDay === 1 ? 'Only one goes out per day' : `Only ${settings.maxPerDay} go out per day`}, so this one would move to the next day.</p>}
              {post.scheduledAt && slotsOn(post.scheduledAt.slice(0, 10), settings).length === 0 && <p className="quiet">This is not one of your usual posting days. That’s fine.</p>}
            </div>
          )}
          {wrong.length > 0 && !locked && <ul className="note bad">{wrong.map((w) => <li key={w}>{w}</li>)}</ul>}
          {!locked && post.status !== 'reserve' && (
            <footer className="decide">
              <button disabled={!!busy || wrong.length > 0 || !state.connected} title={state.connected ? '' : 'Connect the online half in Settings first'} onClick={() => void now_(false)}>{busy === 'now' ? 'Posting' : 'Post now'}</button>
              <span className="spacer" />
              {post.status === 'approved'
                ? <button disabled={!!busy} onClick={() => void run('back', () => call('unapprove', { id: post.id }))}>Back to draft</button>
                : <button className="primary" disabled={!!busy || wrong.length > 0} onClick={() => void approve()}>Approve{when ? ` for ${inline(sayWhen(past || !post.scheduledAt ? free ?? when : when, today, true))}` : ''}</button>}
            </footer>
          )}
        </section>
      </div>
      {adding && <AddPhotos state={state} post={post} here={here} close={() => setAdding(false)} />}
      {ask && <Dialog title="Post this now?" onClose={() => setAsk(null)}>{ask.map((line) => <p key={line}>{line}</p>)}<footer><span className="spacer" /><button onClick={() => setAsk(null)}>Not now</button><button className="primary" disabled={!!busy} onClick={() => void now_(true)}>{busy ? 'Posting' : 'Post now'}</button></footer></Dialog>}
      {naming !== null && (
        <Dialog title="Save these hashtags" onClose={() => setNaming(null)}>
          <form onSubmit={(e) => { e.preventDefault(); const name = naming.trim(); if (name) void attempt(call('saveSettings', { hashtagSets: [...sets.filter((s) => s.name.toLowerCase() !== name.toLowerCase()), { name, tags: draft.hashtags }] }).then(() => setNaming(null)), 'Saved. It is one click away on every post.') }}>
            <p className="quiet">{draft.hashtags.join(' ')}</p>
            <label className="field"><span className="field-top"><b>Name</b></span><input autoFocus maxLength={30} value={naming} placeholder="Japan" onChange={(e) => setNaming(e.target.value)} /></label>
            <footer><span className="spacer" /><button type="button" onClick={() => setNaming(null)}>Cancel</button><button className="primary" disabled={!naming.trim()}>Save</button></footer>
          </form>
        </Dialog>
      )}
      {sure && <Dialog title="Delete this post?" onClose={() => setSure(false)}><p>The text is lost. The photos stay where they are.</p><footer><span className="spacer" /><button onClick={() => setSure(false)}>Keep it</button><button className="primary" onClick={() => void remove()}>Delete post</button></footer></Dialog>}
    </div>
  )
}

function Field({ title, count, max, note, help, children }: { title: string; count?: number; max?: number; note?: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-top"><b>{title}</b>{max !== undefined && count! > 0 && <small className={count! > max ? 'over' : ''}>{count}/{max}</small>}{note && <small>{note}</small>}</span>
      {children}
      {help && <small className="help">{help}</small>}
    </label>
  )
}

function AddPhotos({ state, post, here, close }: { state: Shared['state']; post: Post; here: Set<string>; close: () => void }) {
  const [chosen, setChosen] = useState<string[]>([])
  const remix = post.origin === 'remix'
  const options = remix ? state.photos.filter((p) => p.firstPosted && here.has(p.id)).map((p) => p.id) : waitingPhotos(state).sort((a, b) => b.exportedAt - a.exportedAt).map((p) => p.id)
  const list = options.filter((id) => !post.photoIds.includes(id))
  const room = MAX_SLIDES - post.photoIds.length
  return (
    <Dialog title={remix ? 'Add photos from the library' : 'Add photos from the inbox'} onClose={close}>
      {list.length === 0 ? <p>{remix ? 'There are no other photos in the library.' : 'There are no other new photos. Export some to your folder first.'}</p> : (
        <div className="tiles pick">
          {list.map((id) => <button key={id} aria-pressed={chosen.includes(id)} aria-label="Photo" className={`tile${chosen.includes(id) ? ' chosen' : ''}`} onClick={() => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < room ? [...c, id] : c))}><Thumb id={id} here={null} />{chosen.includes(id) && <span className="number">{chosen.indexOf(id) + 1}</span>}</button>)}
        </div>
      )}
      <footer><span className="spacer" /><button onClick={close}>Close</button>{list.length > 0 && <button className="primary" disabled={!chosen.length} onClick={() => void attempt(call('addPhotos', { id: post.id, photoIds: chosen }).then(close))}>Add {chosen.length || ''}</button>}</footer>
    </Dialog>
  )
}

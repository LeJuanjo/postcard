import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { batches, isSuggestion, MAX_SLIDES } from '../shared/rules'
import type { AppState, InboxPhoto, Status } from '../shared/types'
import type { Shared } from './App'
import { sayDay } from '../shared/schedule'
import { attempt, call, say } from './api'
import { addFolder, Folders } from './Folders'
import { Dialog, Empty, Icon, Preview, Thumb } from './ui'

const sets = (state: AppState) => ({
  used: new Map(state.posts.filter((p) => !isSuggestion(p)).flatMap((p) => p.photoIds.map((id) => [id, p.status] as const))),
  suggested: new Set(state.posts.filter(isSuggestion).flatMap((p) => p.photoIds)),
  dismissed: new Set(state.photos.filter((p) => p.dismissed).map((p) => p.id)),
})
const USED: Record<Status, string> = { draft: 'In your draft', failed: 'In your draft', approved: 'Planned', reserve: 'In a remix', publishing: 'Posting', unclear: 'Posted', posted: 'Posted' }
/** Photos in the export folder that are not in a post yet. */
export function waitingPhotos(state: AppState): InboxPhoto[] {
  const { used, dismissed } = sets(state)
  return state.inbox.filter((p) => !used.has(p.id) && !dismissed.has(p.id) && !p.seenAs)
}

export function Inbox({ state, open, now, day, setDay, folder, setFolder }: Shared & { day: string | null; setDay: (day: string | null) => void; folder: string | null; setFolder: (path: string | null) => void }) {
  const [chosen, setChosen] = useState<string[]>([])
  const [view, setView] = useState<'new' | 'excluded' | 'all'>('new')
  const [busy, setBusy] = useState(false)
  const [looking, setLooking] = useState<string | null>(null)
  const [managing, setManaging] = useState(false)
  const anchor = useRef<string | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const { used, suggested, dismissed } = useMemo(() => sets(state), [state])
  const waiting = useMemo(() => waitingPhotos(state), [state])
  const excluded = useMemo(() => state.inbox.filter((p) => dismissed.has(p.id) && !used.has(p.id)), [state.inbox, dismissed, used])
  const folders = state.inboxFolders
  const shown = folders.some((f) => f.path === folder) ? folder : null
  const groups = useMemo(() => batches((view === 'all' ? state.inbox : view === 'excluded' ? excluded : waiting).filter((p) => !shown || p.root === shown)), [state.inbox, waiting, excluded, view, shown])
  const order = groups.flatMap((g) => g.photos)
  const picked = chosen.filter((id) => state.inbox.some((p) => p.id === id))
  const toggle = (id: string) => { anchor.current = id; setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id])) }
  const pick = (id: string, e: MouseEvent) => {
    const [from, to] = [order.findIndex((p) => p.id === anchor.current), order.findIndex((p) => p.id === id)]
    if (!e.shiftKey || from < 0) { toggle(id); return }
    const between = order.slice(Math.min(from, to), Math.max(from, to) + 1).map((p) => p.id)
    setChosen((c) => [...c, ...(to < from ? between.reverse() : between).filter((x) => !c.includes(x))])
  }

  const make = async (ids: string[]) => {
    if (!ids.length || busy) return
    if (ids.length > MAX_SLIDES) { say(`A post can hold ${MAX_SLIDES} photos. Choose fewer.`, { bad: true }); return }
    setBusy(true)
    const id = await attempt(call('createPost', { photoIds: ids, scheduledAt: day }))
    setBusy(false)
    if (id) { setChosen([]); setDay(null); open(id) }
  }
  const separately = async (ids: string[]) => {
    setBusy(true)
    for (const id of ids) if (!(await attempt(call('createPost', { photoIds: [id] })))) break
    setBusy(false)
    setChosen([])
    say(`${ids.length} drafts are waiting next to the calendar.`)
  }
  /** Only for photos that are still free: one in a post or on the profile stays in the library. */
  const free = (id: string) => waiting.some((p) => p.id === id)
  const exclude = (list: string[], on = true) => {
    const ids = on ? list.filter(free) : list
    if (!ids.length) return
    setChosen((c) => c.filter((id) => !ids.includes(id)))
    void attempt(call('dismiss', { ids, dismissed: on }).then(() => {
      const what = ids.length === 1 ? 'Photo' : `${ids.length} photos`
      say(on ? `${what} excluded. Your ${ids.length === 1 ? 'file stays' : 'files stay'} where ${ids.length === 1 ? 'it is' : 'they are'}.` : `${what} back in the inbox.`, { undo: () => void call('dismiss', { ids, dismissed: !on }) })
    }))
  }
  const when = (at: number) => new Date(at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const name = (root: string) => folders.find((f) => f.path === root)?.name ?? ''

  // Select all, clear, and make the post, from anywhere on this screen.
  const keys = useRef<(e: globalThis.KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (document.querySelector('dialog[open]') || (e.target as HTMLElement).matches('input, textarea, select')) return
    if (e.key === 'a' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setChosen(order.filter((p) => !used.has(p.id) && (view === 'excluded' || !dismissed.has(p.id))).map((p) => p.id)) }
    else if (e.key === 'Escape') setChosen([])
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      const id = (e.target as HTMLElement).dataset.photo
      if (picked.length || id) { e.preventDefault(); exclude(picked.length ? picked : [id!]) }
    }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void make(picked) }
  }
  useEffect(() => { const f = (e: globalThis.KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [])
  const tileKey = (e: KeyboardEvent, id: string) => {
    if (e.key === ' ') { e.preventDefault(); setLooking(id); return }
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    const next = step && order[order.findIndex((p) => p.id === id) + step]
    if (next) { e.preventDefault(); focusTile(next.id) }
  }
  const focusTile = (id: string) => area.current?.querySelector<HTMLElement>(`[data-photo="${id}"]`)?.focus()

  return (
    <div className="page">
      <header className="bar">
        <h1>Inbox</h1>
        {state.inboxBusy > 0 && <span className="quiet">Reading {state.inboxBusy} {state.inboxBusy === 1 ? 'photo' : 'photos'}</span>}
        <span className="spacer" />
        {folders.length > 0 && <div className="segments" role="group" aria-label="Show">{([['new', 'New'], ['excluded', excluded.length ? `Excluded ${excluded.length}` : 'Excluded'], ['all', 'All']] as const).map(([v, text]) => <button key={v} aria-pressed={view === v} onClick={() => { setView(v); setChosen([]) }}>{text}</button>)}</div>}
      </header>
      {folders.length > 0 && (
        <div className="where">
          {folders.length === 1
            ? <button className="plain folder-path" title="Open this folder" onClick={() => void call('openFolder', { which: 'inbox', folder: folders[0].path })}><Icon name="folder" size={16} /><span>{folders[0].path}</span></button>
            : <div className="group" role="group" aria-label="Folder">
              <button aria-pressed={!shown} className={shown ? '' : 'on'} onClick={() => setFolder(null)}>All folders</button>
              {folders.map((f) => <button key={f.path} title={f.path} aria-pressed={shown === f.path} className={shown === f.path ? 'on' : ''} onClick={() => setFolder(f.path)}><Icon name="folder" size={15} />{f.name} <small>{waiting.filter((p) => p.root === f.path).length}</small></button>)}
            </div>}
          <span className="spacer" />
          {folders.length === 1 && <button onClick={() => void addFolder({ instead: folders[0].path })}>Change folder</button>}
          <button onClick={() => setManaging(true)}>Folders</button>
        </div>
      )}
      {day && <p className="note day-note"><span>Choose the photos for <b>{sayDay(day.slice(0, 10), now.slice(0, 10))}, {day.slice(11)}</b>.</span><button className="plain" onClick={() => setDay(null)}>Any day</button></p>}
      {folders.filter((f) => f.problem).map((f) => <p className="note bad" key={f.path}><b>{f.name}:</b> {f.problem}</p>)}
      {state.inboxUnsupported > 0 && <p className="note">{state.inboxUnsupported} {state.inboxUnsupported === 1 ? 'file' : 'files'} in the folder can’t be used. Export photos as JPG.</p>}
      {!folders.length ? <Empty title="Where are your finished photos?"><p>Choose the folder you export to. New photos in it appear here by themselves.</p><button className="primary" onClick={() => void addFolder()}>Choose folder</button></Empty>
        : groups.length === 0 && !state.inboxBusy && !folders.some((f) => f.problem) ? view === 'excluded' ? <Empty title="No excluded photos"><p>Exclude a photo and it waits here, out of the way. Your files are never moved or deleted.</p></Empty> : <Empty title="No new photos"><p>Export photos to your folder, or drop them here.{folders.some((f) => f.older) && ' Older photos are hidden; you can show them under Folders.'}</p></Empty>
        : <div className="scroll" ref={area}>
          {groups.map((g) => {
            const free = g.photos.filter((p) => !used.has(p.id) && !dismissed.has(p.id)).map((p) => p.id)
            const out = g.photos.filter((p) => waiting.includes(p)).map((p) => p.id)
            return (
              <section className="batch" key={g.key}>
                <header>
                  <h2>{g.folder || when(g.at)}</h2>
                  <span className="quiet">{g.photos.length} {g.photos.length === 1 ? 'photo' : 'photos'}{g.folder ? '' : g.photos.length > 1 ? ' exported together' : ''}{folders.length > 1 && !shown && `, in ${name(g.root)}`}</span>
                  <span className="spacer" />
                  {out.length > 1 && !picked.length && <button className="plain" onClick={() => exclude(out)}>Exclude all {out.length}</button>}
                  {view === 'excluded' && g.photos.length > 1 && !picked.length && <button onClick={() => exclude(g.photos.map((p) => p.id), false)}>Bring all back</button>}
                  {free.length > 0 && free.length <= MAX_SLIDES && !picked.length && <button disabled={busy} onClick={() => void make(free)}>Make {free.length === 1 ? 'a post' : 'one post'}</button>}
                </header>
                <div className="tiles">
                  {g.photos.map((p) => {
                    const n = picked.indexOf(p.id)
                    const note = used.has(p.id) ? USED[used.get(p.id)!] : dismissed.has(p.id) ? 'Excluded' : p.seenAs ? 'Posted before' : ''
                    return (
                      <div key={p.id} className={`tile${n >= 0 ? ' chosen' : ''}${note && view !== 'excluded' ? ' used' : ''}`} style={{ aspectRatio: `${Math.max(0.6, Math.min(1.9, p.w / p.h))}` }}>
                        <button className="cover" data-photo={p.id} aria-pressed={n >= 0} aria-label={p.name} title={p.name} onClick={(e) => pick(p.id, e)} onKeyDown={(e) => tileKey(e, p.id)}><Thumb id={p.id} here={null} /></button>
                        <button className="peek" tabIndex={-1} aria-label="Look closer" title="Look closer (Space)" onClick={() => setLooking(p.id)}><Icon name="expand" size={14} /></button>
                        {!note && <button className="out" tabIndex={-1} aria-label={`Exclude ${p.name}`} title="Exclude (Delete)" onClick={() => exclude([p.id])}><Icon name="close" size={14} /></button>}
                        {note === 'Excluded' && <button className="back" tabIndex={-1} aria-label={`Bring back ${p.name}`} onClick={() => exclude([p.id], false)}>Bring back</button>}
                        {n >= 0 && <span className="number">{n + 1}</span>}
                        {note && view !== 'excluded' && <span className="tag">{note}</span>}
                        {!note && suggested.has(p.id) && <span className="tag" title="Claude suggested a post with this photo. You can still use it as you like.">Suggested</span>}
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>}
      {picked.length > 0 && (
        <div className="action-bar">
          <b>{picked.length} chosen</b>
          <button className="plain" onClick={() => setChosen([])}>Clear</button>
          {picked.length > MAX_SLIDES && <span className="quiet">A post can hold {MAX_SLIDES}.</span>}
          <span className="spacer" />
          {picked.every((id) => dismissed.has(id)) ? <button onClick={() => exclude(picked, false)}>Bring back</button> : picked.some(free) && <button onClick={() => exclude(picked)}>Exclude</button>}
          {picked.length > 1 && <button disabled={busy} title="One draft for each photo" onClick={() => void separately(picked)}>Separate posts</button>}
          <button className="primary" disabled={busy || picked.length > MAX_SLIDES} onClick={() => void make(picked)}><Icon name="stack" size={16} />{picked.length === 1 ? 'Make a post' : 'Make one post'}</button>
        </div>
      )}
      {looking && <Preview start={looking} list={order.map((p) => ({ id: p.id, name: p.name, note: `${p.w} × ${p.h}`, from: 'original' }))} close={(last) => { setLooking(null); setTimeout(() => focusTile(last)) }}
        action={{ label: (id) => (picked.includes(id) ? 'Chosen' : 'Choose'), run: toggle }} />}
      {managing && <Dialog title="Inbox folders" onClose={() => setManaging(false)}><p className="quiet">The app reads these folders on this computer, and the folders inside them. It never changes your files.</p><Folders state={state} /><footer><span className="spacer" /><button onClick={() => setManaging(false)}>Done</button></footer></Dialog>}
    </div>
  )
}

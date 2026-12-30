import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { waitsForText } from '../shared/rules'
import type { StepId } from '../shared/setup'
import { wallClock } from '../shared/schedule'
import type { Alert, AppState } from '../shared/types'
import { askClaude, attempt, call, forget, lookForUpdate, say, useAppState, useToasts } from './api'
import { Builder } from './Builder'
import { Calendar } from './Calendar'
import { addFolder } from './Folders'
import { Grid } from './Grid'
import { Inbox, waitingPhotos } from './Inbox'
import { Library } from './Library'
import { Results } from './Results'
import { Settings } from './Settings'
import { Setup } from './Setup'
import { Dialog, Icon, label, useTopDialog } from './ui'
import { Welcome } from './Welcome'

export type View = 'setup' | 'calendar' | 'inbox' | 'grid' | 'library' | 'results' | 'settings'
export interface Shared { state: AppState; now: string; here: Set<string>; open: (postId: string) => void; go: (view: View) => void; guide: (step: StepId) => void; plan: (day: string | null) => void }

export function App() {
  const state = useAppState()
  const [view, setView] = useState<View>('calendar')
  const [postId, setPostId] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [day, setDay] = useState<string | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [first, setFirst] = useState(false)
  const [step, setStep] = useState<StepId | null>(null)
  const [help, setHelp] = useState(false)
  const [, setMinute] = useState(0)
  useEffect(() => { const t = setInterval(() => setMinute((m) => m + 1), 30_000); return () => clearInterval(t) }, [])
  const here = useMemo(() => new Set(state?.here), [state?.here])
  const go = useCallback((v: View) => { setDay(null); setPostId(null); setFirst(false); setStep(null); setView(v) }, [])
  const guide = useCallback((id: StepId) => { go('setup'); setStep(id) }, [go])
  const plan = useCallback((when: string | null) => { setDay(when); setPostId(null); setView('inbox') }, [])
  const ready = !!state?.welcomed
  useEffect(() => (ready ? window.organizer.onOpen((what) => {
    if (what === 'shortcuts') setHelp(true)
    else if (what === 'folder') { go('inbox'); void addFolder() }
    else if (what === 'new') plan(null)
    else if (what === 'captions') void askClaude('now')
    else if (what === 'updates') { go('settings'); void lookForUpdate() }
    else go(what as View)
  }) : undefined), [ready, go, plan])
  if (!state?.ready) return <div className="loading" />
  const now = wallClock(state.settings.timezone)
  const shared: Shared = { state, now, here, open: setPostId, go, guide, plan }
  if (!state.welcomed) return <><Welcome {...shared} go={(v) => { setFirst(true); setView(v) }} /><Toasts /></>

  const post = postId ? state.posts.find((p) => p.id === postId) : undefined
  const trouble = state.posts.filter((p) => p.status === 'failed' || p.status === 'unclear')
  const wordless = state.posts.filter((p) => p.status === 'approved' && waitsForText(p) && p.scheduledAt! < now)
  const inboxCount = waitingPhotos(state).length
  const nav: [View, string, number][] = [['calendar', 'Calendar', 0], ['inbox', 'Inbox', inboxCount], ['grid', 'Grid', 0], ['library', 'Library', 0], ['results', 'Results', 0], ['settings', 'Settings', 0]]
  const tab = view === 'setup' ? 'settings' : view // the guide is a page of Settings

  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setOver(false)
    const paths = [...e.dataTransfer.files].map((f) => window.organizer.pathOf(f)).filter(Boolean)
    void attempt(call('dropFiles', { paths, folder: folder ?? undefined }).then((r) => {
      go('inbox')
      if (r.folders) say(r.folders === 1 ? 'The folder was added to your inbox.' : `${r.folders} folders were added to your inbox.`)
      else if (!r.photos) say('Those photos are already in your inbox.')
    }))
  }

  return (
    <div className={`app ${state.platform}`} onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (e.currentTarget === e.target || !e.relatedTarget) setOver(false) }} onDrop={drop}>
      <nav className="side" aria-label="Main">
        <div className="drag-region" />
        {nav.map(([key, name, count]) => (
          <button key={key} className={tab === key && !post ? 'on' : ''} aria-current={tab === key && !post ? 'page' : undefined} onClick={() => go(key)}>
            <Icon name={key} />{name}{count > 0 && <span className="count">{count}</span>}
          </button>
        ))}
        <SyncLine state={state} go={go} />
      </nav>
      <main>
        {trouble.length + wordless.length + state.alerts.length > 0 && !post && (
          <div className="trouble" role="alert">
            {wordless.slice(0, 1).map((p) => <div key={p.id}><Icon name="moon" /><p><b>An approved post is only waiting for its caption.</b> It goes out after tonight’s captions, or as soon as it has one.</p><button onClick={() => void askClaude('now')}>Write captions now</button><button onClick={() => setPostId(p.id)}>Open post</button></div>)}
            {state.alerts.slice(0, 3).map((a) => <AlertLine key={a.id} alert={a} open={setPostId} go={go} guide={guide} login={!!state.cloud?.threadsLogin} />)}
            {trouble.slice(0, 3).map((p) => (
              <div key={p.id}>
                <Icon name="alert" />
                <p>{p.status === 'unclear'
                  ? <><b>Did “{label(p)}” go out?</b> Instagram gave no clear answer. Look at your profile, then choose.</>
                  : <><b>“{label(p)}” was not posted.</b> {p.error}</>}</p>
                {p.status === 'unclear'
                  ? <><button onClick={() => void attempt(call('resolve', { id: p.id, outcome: 'posted' }), 'Marked as posted.')}>It’s there</button><button onClick={() => void attempt(call('resolve', { id: p.id, outcome: 'retry' }), p.origin === 'repost' ? 'Noted.' : 'It will be posted again.')}>It’s not there</button></>
                  : p.origin === 'repost'
                    ? <button onClick={() => void attempt(call('deletePost', { id: p.id }))}>Dismiss</button>
                    : <button onClick={() => setPostId(p.id)}>Open post</button>}
              </div>
            ))}
          </div>
        )}
        {post ? <Builder key={post.id} {...shared} post={post} close={() => setPostId(null)} />
          : view === 'setup' ? <Setup key={step} {...shared} first={first} at={step} />
          : view === 'calendar' ? <Calendar {...shared} />
          : view === 'inbox' ? <Inbox {...shared} day={day} setDay={setDay} folder={folder} setFolder={setFolder} />
          : view === 'grid' ? <Grid {...shared} />
          : view === 'library' ? <Library {...shared} />
          : view === 'results' ? <Results {...shared} />
          : <Settings {...shared} />}
      </main>
      {over && <div className="drop-here">Drop photos, or a folder of them, to add them to your inbox</div>}
      {help && <Shortcuts mac={state.platform === 'darwin'} close={() => setHelp(false)} />}
      <Toasts />
    </div>
  )
}

function AlertLine({ alert: a, open, go, guide, login }: { alert: Alert; open: (id: string) => void; go: (v: View) => void; guide: Shared['guide']; login: boolean }) {
  const act = () => {
    if (a.action === 'post') open(a.post!)
    else if (a.action === 'instagram' || (a.action === 'threads' && !login)) guide(a.action)
    else if (a.action === 'threads') void attempt(call('linkThreads'), 'Finish in your browser, then come back.')
    else if (a.action === 'update') void attempt(call('getUpdate'))
    else go(a.action === 'setup' ? 'setup' : 'settings')
  }
  return (
    <div className={a.serious ? '' : 'mild'}>
      <Icon name={a.serious ? 'alert' : 'info'} /><p><b>{a.title}</b> {a.text}</p>
      {a.canHide && <button className="plain" onClick={() => void attempt(call('hideAlert', { id: a.id }))}>{a.action === 'update' ? 'Later' : 'Hide for a week'}</button>}
      <button disabled={a.action === 'update' && !a.canHide} onClick={act}>{a.label}</button>
    </div>
  )
}

function Shortcuts({ mac, close }: { mac: boolean; close: () => void }) {
  const c = mac ? '⌘' : 'Ctrl '
  const list: [string, [string, string][]][] = [
    ['Anywhere', [[`${c}1 … 5`, 'Calendar, Inbox, Grid, Library, Results'], [`${c}N`, 'New post'], [`${c}O`, 'Add an inbox folder'], [`${c},`, 'Settings']]],
    ['Inbox', [['Space', 'Look at a photo'], ['← →', 'Next or previous photo'], ['Shift click', 'Choose everything in between'], [`${c}A`, 'Choose all'], [`${c}Enter`, 'Make one post'], ['Esc', 'Clear the choice']]],
    ['Preview', [['Z', 'Zoom in or out'], ['Enter', 'Choose'], ['Space', 'Close']]],
    ['Post', [['← →', 'Next or previous photo'], [`${c}Enter`, 'Approve'], ['Esc', 'Back']]],
  ]
  return <Dialog title="Keyboard shortcuts" onClose={close}><div className="shortcuts">{list.map(([title, keys]) => <section key={title}><h3>{title}</h3><dl>{keys.map(([k, what]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{what}</dd></div>)}</dl></section>)}</div><footer><span className="spacer" /><button onClick={close}>Close</button></footer></Dialog>
}

function SyncLine({ state, go }: { state: AppState; go: (v: View) => void }) {
  const live = state.settings.publishing === 'live'
  const [tone, title, detail] = !state.connected && state.sync.state !== 'error' ? ['off', 'Not connected', 'Nothing will be posted yet']
    : state.sync.state === 'error' ? ['bad', 'Not up to date', state.sync.error ?? '']
    : state.importing ? ['busy', 'Importing photos', `${state.importing.done} of ${state.importing.total}`]
    : state.uploading.length ? ['busy', 'Uploading photos', 'Keep the app open']
    : live ? ['ok', 'Posting is on', state.sync.state === 'busy' ? 'Checking' : 'Everything is up to date'] : ['test', 'Posting is off', 'Nothing goes out until you turn it on']
  return <button className={`sync ${tone}`} onClick={() => go(state.connected || state.sync.state === 'error' ? 'settings' : 'setup')} title={detail}><i /><span><b>{title}</b><small>{detail}</small></span></button>
}

function Toasts() {
  const toasts = useToasts()
  const top = useTopDialog()
  const ref = useRef<HTMLDivElement>(null)
  // Shown as a popover, raised for each new message, and inside an open dialog so its buttons work.
  useEffect(() => {
    const el = ref.current
    if (!el?.isConnected) return // its dialog just closed; it moves to the page next
    if (el.matches(':popover-open')) el.hidePopover()
    if (toasts.length) el.showPopover()
  }, [toasts, top])
  return createPortal(
    <div className="toasts" popover="manual" ref={ref} aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={t.bad ? 'toast bad' : 'toast'} role={t.bad ? 'alert' : 'status'}>
          <span>{t.text}</span>
          {t.undo && <button onClick={() => { t.undo!(); forget(t.id) }}>Undo</button>}
          <button className="plain" aria-label="Close message" onClick={() => forget(t.id)}><Icon name="close" size={14} /></button>
        </div>
      ))}
    </div>, top ?? document.body)
}

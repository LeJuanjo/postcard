import { useState, type ReactNode } from 'react'
import { framedRatio } from '../shared/frames'
import { updateLabel } from '../shared/release'
import { MAX_HASHTAGS } from '../shared/rules'
import { DAYS } from '../shared/schedule'
import { steps } from '../shared/setup'
import type { Settings as All, Theme } from '../shared/types'
import type { Shared } from './App'
import { askClaude, attempt, call, lookForUpdate, say } from './api'
import { Folders } from './Folders'
import { Dialog, FrameChoice, Icon, photoBox } from './ui'

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const ZONES = Intl.supportedValuesOf('timeZone')

export function Settings({ state, here, go, guide }: Shared) {
  const { settings: s, cloud } = state
  const left = steps(state).filter((x) => !x.done && !x.optional).length
  const [golive, setGolive] = useState(false)
  const [each, setEach] = useState(new Set(s.slots.map((x) => x.time)).size > 1)
  const save = (patch: Partial<All>) => attempt(call('saveSettings', patch))
  const time = s.slots[0]?.time ?? '09:00'
  const live = s.publishing === 'live'
  const doImport = async (work: Promise<string | undefined>) => { const text = await attempt(work); if (text) say(text) }

  return (
    <div className="page"><header className="bar"><h1>Settings</h1></header>
      <div className="scroll settings">
        <Section title="Setup" about="Every step to get everything working, and a prompt that lets your AI do most of it."><div className="row"><span>{left ? `${left} ${left === 1 ? 'step' : 'steps'} to go` : 'Everything is set up'}</span><button onClick={() => go('setup')}>{left ? 'Continue the setup' : 'Open the setup guide'}</button></div></Section>
        <Section title="Inbox" about="Where the app looks for new photos on this computer. It never changes your files. Each computer has its own folders.">
          <Folders state={state} />
        </Section>

        <Section title="Posting" about={live ? 'Approved posts go out on Instagram and Threads.' : 'While this is off, Postcard plans and prepares everything as usual, so you can see what it would do. Nothing goes to Instagram or Threads until you turn it on.'}>
          <div className="row"><span><b>{live ? 'Posting is on' : 'Posting is off'}</b></span>
            {live ? <button onClick={() => void save({ publishing: 'test' })}>Turn posting off</button> : <button className="primary" disabled={!cloud?.instagram.connected} onClick={() => setGolive(true)}>Turn posting on</button>}</div>
          {!live && !cloud?.instagram.connected && <p className="quiet">Connect the online half and Instagram first. <button className="link" onClick={() => go('setup')}>Open the setup guide</button></p>}
          <div className="row"><span>Posting days</span>
            <div className="days">{DAYS.map((d, i) => { const on = s.slots.some((x) => x.day === d); return <button key={d} aria-pressed={on} className={on ? 'on' : ''} onClick={() => void save({ slots: on ? s.slots.filter((x) => x.day !== d) : [...s.slots, { day: d, time }].sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day)) })}>{DAY_NAMES[i]}</button> })}</div></div>
          {each ? s.slots.map((slot) => <label className="row" key={slot.day}><span>{DAY_LONG[DAYS.indexOf(slot.day)]}</span><input type="time" value={slot.time} onChange={(e) => { if (e.target.value) void save({ slots: s.slots.map((x) => (x.day === slot.day ? { ...x, time: e.target.value } : x)) }) }} /></label>)
            : <label className="row"><span>Time</span><input type="time" value={time} onChange={(e) => { if (e.target.value) void save({ slots: s.slots.map((x) => ({ ...x, time: e.target.value })) }) }} /></label>}
          <Switch label="A different time on each day" on={each} set={(on) => { setEach(on); if (!on) void save({ slots: s.slots.map((x) => ({ ...x, time })) }) }} />
          <label className="row"><span>Time zone</span><select value={s.timezone} onChange={(e) => void save({ timezone: e.target.value })}>{!ZONES.includes(s.timezone) && <option>{s.timezone}</option>}{ZONES.map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="row"><span>Most posts in one day</span><input type="number" min={1} max={5} value={s.maxPerDay} onChange={(e) => { const n = Number(e.target.value); if (n >= 1 && n <= 5) void save({ maxPerDay: n }) }} /></label>
        </Section>

        <Section title="When you’re away" about="On a posting day with nothing approved, an older photo set goes out by itself: a remix one time, a repost the next.">
          <Switch label="Fill free posting days" on={s.fallback.enabled} set={(enabled) => void save({ fallback: { ...s.fallback, enabled } })} />
          <Amount label="Photos must be at least this old (days)" value={s.fallback.minAgeDays} set={(minAgeDays) => void save({ fallback: { ...s.fallback, minAgeDays } })} />
          <Amount label="Days before a photo is shown again" value={s.fallback.minDaysBetween} set={(minDaysBetween) => void save({ fallback: { ...s.fallback, minDaysBetween } })} />
          <Amount label="Times a photo can return" value={s.fallback.maxPerPhoto} set={(maxPerPhoto) => void save({ fallback: { ...s.fallback, maxPerPhoto } })} />
        </Section>

        <Section title="Automatic captions" about="The Claude app writes them every night on this computer, at no extra cost. You can also have them written right now.">
          <div className="row"><span>{state.captionsLastRun ? `Last captions arrived ${new Date(state.captionsLastRun).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'No captions have arrived yet'}</span>
            <div className="group"><button className="primary" onClick={() => void askClaude('now')}>Write captions now</button><button onClick={() => guide('captions')}>{state.captionsLastRun ? 'Nightly task' : 'Set up the nightly task'}</button><button onClick={() => void call('openFolder', { which: 'captions' })}>Open folder</button></div></div>
          <Text label="Language" value={s.captions.language} set={(language) => void save({ captions: { ...s.captions, language } })} />
          <Text label="Caption style" long value={s.captions.style} set={(style) => void save({ captions: { ...s.captions, style } })} />
          <Amount label="Hashtags" max={MAX_HASHTAGS} value={s.captions.hashtags} set={(hashtags) => void save({ captions: { ...s.captions, hashtags } })} />
          <Text label="Threads style" long value={s.captions.threadsStyle} set={(threadsStyle) => void save({ captions: { ...s.captions, threadsStyle } })} />
        </Section>

        <Section title="Look of posts" about="The frame goes on when a post is prepared, so export your photos without one. You can choose differently in any post.">
          <div className="row"><span><b>Frame around each photo</b></span><FrameChoice border={s.border} color={s.padColor} set={({ color, border }) => void save({ ...(color ? { padColor: color } : {}), ...(border === undefined ? {} : { border }) })} /></div>
          <div className="looks" aria-hidden="true">{[3 / 2, 4 / 5].map((r) => { const ratio = framedRatio(r, s.border); return <div key={r} style={{ aspectRatio: String(ratio), background: s.padColor }}><span style={photoBox(ratio, s.border)} /></div> })}</div>
          <Switch label="Leave out a white or black frame that is already in a photo" on={s.trim ?? s.border > 0} set={(trim) => void save({ trim })} />
          <p className="quiet">This also counts for remixes, so older photos you framed yourself get a frame that fits their new post. Your files and the copies kept here stay as they are.</p>
          {s.hashtagSets.length === 0 ? <p className="quiet">Saved hashtags appear here. Save them from any post.</p> : s.hashtagSets.map((h) => <div className="row" key={h.name}><span><b>{h.name}</b><small>{h.tags.join(' ')}</small></span><button aria-label={`Delete ${h.name}`} onClick={() => void save({ hashtagSets: s.hashtagSets.filter((x) => x.name !== h.name) }).then(() => say(`“${h.name}” deleted.`, { undo: () => void save({ hashtagSets: s.hashtagSets }) }))}>Delete</button></div>)}
        </Section>

        <Connection state={state} guide={guide} />

        <Section title="Import" about="Remixes need older photos. Importing only reads; nothing changes on Instagram.">
          {state.autopilot && <div className="row"><span><b>From the autopilot</b><small>Its photo library, and posts still in its queue as drafts</small></span><button disabled={!!state.importing} onClick={() => void doImport(call('importAutopilot', {}).then((r) => r ? `Imported ${r.photos} ${r.photos === 1 ? 'photo' : 'photos'}${r.drafts ? ` and ${r.drafts} ${r.drafts === 1 ? 'draft' : 'drafts'}` : ''}.` : undefined))}>Choose its folder</button></div>}
          <div className="row"><span><b>From Instagram</b><small>Your older photo posts</small></span><button disabled={!!state.importing || !cloud?.instagram.connected} onClick={() => void doImport(call('importFeed').then((r) => `Added ${r.added} older photos.${r.missed ? ` ${r.missed} posts could not be read; try again later.` : ''}`))}>Import older posts</button></div>
          {state.importing && <progress max={state.importing.total || 1} value={state.importing.done} aria-label="Import progress" />}
        </Section>

        <Section title="This computer">
          <Switch label="Start with the computer, so nothing waits for you to open the app" on={state.launchAtLogin} set={(on) => void attempt(call('setLaunchAtLogin', { on }))} />
          <div className="row"><span>Appearance</span><div className="segments" role="group" aria-label="Appearance">{([['system', 'Like the computer'], ['light', 'Light'], ['dark', 'Dark']] as [Theme, string][]).map(([t, name]) => <button key={t} aria-pressed={state.theme === t} onClick={() => void attempt(call('setTheme', { theme: t }))}>{name}</button>)}</div></div>
          <p className="quiet">{here.size} photos kept here.</p>
        </Section>

        <Updates state={state} />
      </div>
      {golive && (
        <Dialog title="Turn posting on?" onClose={() => setGolive(false)}>
          <p>From now on approved posts go out for real{cloud?.instagram.username ? ` on @${cloud.instagram.username}` : ''}, and free posting days are filled.</p>
          {state.autopilot && <p><b>Switch the autopilot off first.</b> If both are on, the same day can get two posts.</p>}
          <footer><span className="spacer" /><button onClick={() => setGolive(false)}>Not yet</button><button className="primary" onClick={() => void save({ publishing: 'live' }).then(() => setGolive(false))}>{state.autopilot ? 'The autopilot is off, turn posting on' : 'Turn posting on'}</button></footer>
        </Dialog>
      )}
    </div>
  )
}

function Updates({ state: { version, update: u, updateChecked } }: { state: Shared['state'] }) {
  const [looking, setLooking] = useState(false)
  const busy = u?.phase === 'downloading' || u?.phase === 'installing'
  return (
    <Section title="Updates" about="Updating keeps your photos, posts and settings, and opens the app again by itself.">
      <div className="row"><span><b>{u ? `Version ${u.version} is ready` : `Version ${version}`}</b><small>{u ? `You have ${version}. ${u.notes}` : updateChecked ? 'The newest' : ''}</small></span>
        {u ? <button className="primary" disabled={busy} onClick={() => void attempt(call('getUpdate'))}>{updateLabel(u)}</button>
          : <button disabled={looking} onClick={() => { setLooking(true); void lookForUpdate().finally(() => setLooking(false)) }}>{looking ? 'Looking' : 'Check for updates'}</button>}</div>
      {u?.phase === 'downloading' && <progress max={1} value={u.done} aria-label="Download progress" />}
      {u?.phase === 'failed' && <p className="quiet" role="alert">{u.error} <button className="link" onClick={() => void call('openReleases')}>Open the download page</button></p>}
    </Section>
  )
}

export function ConnectForm({ state }: { state: Shared['state'] }) {
  const [url, setUrl] = useState(state.cloudUrl)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const connect = async () => { setBusy(true); await attempt(call('connect', { url, key }).then(() => setKey('')), 'Connected.'); setBusy(false) }
  return (
    <form className="connect" onSubmit={(e) => { e.preventDefault(); void connect() }}>
      <label className="field"><span className="field-top"><b>Address</b></span><input value={url} placeholder="your-project.vercel.app" onChange={(e) => setUrl(e.target.value)} /></label>
      <label className="field"><span className="field-top"><b>Key</b></span><input type="password" autoComplete="off" value={key} placeholder={state.hasKey ? 'Leave empty: this computer already has it' : ''} onChange={(e) => setKey(e.target.value)} /></label>
      <button className="primary" disabled={busy || !url.trim()}>{busy ? 'Connecting' : 'Connect'}</button>
    </form>
  )
}

/** The key of the online half: hidden until asked for, never part of the app's state. */
export function YourKey() {
  const [key, setKey] = useState('')
  return (
    <div className="copy">
      <p>Your key. It is the password between Postcard and your online half, so keep it private. On this computer it is filled in for you; another computer asks for it.</p>
      <div><code aria-label="Your key">{key || '••••••••••••••••'}</code>
        <button onClick={() => key ? setKey('') : void attempt(call('showKey').then(setKey))}>{key ? 'Hide key' : 'Show key'}</button>
        <button onClick={() => void attempt(call('copyKey'), 'Key copied.')}>Copy key</button></div>
    </div>
  )
}

export function Connection({ state, guide }: Pick<Shared, 'state' | 'guide'>) {
  const { cloud } = state
  const Line = ({ name, on, detail, children }: { name: string; on?: boolean; detail?: string; children?: ReactNode }) => <div className="row"><span className={on ? 'linked' : 'unlinked'}><Icon name={on ? 'check' : 'close'} size={15} /><b>{name}</b><small>{detail}</small></span>{children}</div>
  return (
    <Section title="Online half" about="It posts while your computers are off and keeps both in step. Use the same address and key on each computer.">
      {!state.connected ? (
        <><ConnectForm state={state} />{state.hasKey && <YourKey />}</>
      ) : (
        <>
          <Line name="Online half" on={state.sync.state !== 'error'} detail={state.sync.error ?? state.cloudUrl.replace('https://', '')}><button onClick={() => void attempt(call('disconnect'), 'Disconnected on this computer.')}>Disconnect</button></Line>
          <YourKey />
          <Line name="Instagram" on={cloud?.instagram.connected} detail={cloud?.instagram.username ? `@${cloud.instagram.username}` : cloud?.instagram.error ?? 'Not connected yet'}>{!cloud?.instagram.connected && <button onClick={() => guide('instagram')}>Show me how</button>}<button onClick={() => void attempt(call('refreshStatus'), 'Checked.')}>Check again</button></Line>
          <Line name="Threads" on={cloud?.threads.connected} detail={cloud?.threads.username ? `@${cloud.threads.username}` : cloud?.threads.error ?? 'Not connected yet'}><button onClick={() => cloud?.threadsLogin ? void attempt(call('linkThreads'), 'Finish in your browser, then come back.') : guide('threads')}>{cloud?.threads.connected ? 'Connect again' : 'Connect Threads'}</button></Line>
          <Line name="Photo storage" on={cloud?.photos.connected} detail={cloud?.photos.error} />
          <Switch label="Also post to Threads" on={state.settings.threads.enabled} set={(enabled) => void attempt(call('saveSettings', { threads: { ...state.settings.threads, enabled } }))} />
          <Text label="Threads topic" value={state.settings.threads.topicTag} set={(topicTag) => void attempt(call('saveSettings', { threads: { ...state.settings.threads, topicTag } }))} />
          {!!cloud?.log.length && <details><summary>What happened lately</summary><ul className="log">{cloud.log.map((l) => <li key={l.at + l.message}><time>{new Date(l.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>{l.message}</li>)}</ul></details>}
        </>
      )}
    </Section>
  )
}

const Section = ({ title, about, children }: { title: string; about?: string; children: ReactNode }) => <section className="setting"><div><h2>{title}</h2>{about && <p className="quiet">{about}</p>}</div><div>{children}</div></section>
const Switch = ({ label, on, set }: { label: string; on: boolean; set: (on: boolean) => void }) => <label className="row"><span>{label}</span><input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.target.checked)} /></label>

function Text({ label, value, set, long }: { label: string; value: string; set: (v: string) => void; long?: boolean }) {
  const [v, setV] = useState(value)
  const [from, setFrom] = useState(value)
  if (from !== value) { setFrom(value); setV(value) }
  const done = () => { if (v !== value) set(v) }
  return <label className={long ? 'row tall' : 'row'}><span>{label}</span>{long ? <textarea rows={3} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} /> : <input value={v} onChange={(e) => setV(e.target.value)} onBlur={done} />}</label>
}
function Amount({ label, value, set, max = 3650 }: { label: string; value: number; set: (v: number) => void; max?: number }) {
  const [v, setV] = useState(String(value))
  const [from, setFrom] = useState(value)
  if (from !== value) { setFrom(value); setV(String(value)) }
  const done = () => { const n = Math.round(Number(v)); if (n >= 1 && n <= max) { if (n !== value) set(n) } else setV(String(value)) }
  return <label className="row"><span>{label}</span><input type="number" min={1} max={max} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} /></label>
}

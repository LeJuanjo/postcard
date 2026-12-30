import { useEffect, useState, type ReactNode } from 'react'
import { CLOUD_CODE, NIGHT } from '../shared/alerts'
import { commands, LINKS, redeploy, steps, type StepId } from '../shared/setup'
import type { Shared } from './App'
import { attempt, call, say } from './api'
import { addFolder } from './Folders'
import { ConnectForm } from './Settings'
import { Icon } from './ui'

const Link = ({ to, children }: { to: string; children: ReactNode }) => <button className="link" onClick={() => void attempt(call('openLink', { url: to }))}>{children}</button>
const copy = (text: string) => void attempt(call('copyText', { text }), 'Copied.')

/** A line to paste somewhere else, with its own copy button. */
function Copy({ text, about }: { text: string; about?: string }) {
  return <div className="copy">{about && <p>{about}</p>}<div><code>{text}</code><button aria-label={`Copy ${text}`} onClick={() => copy(text)}>Copy</button></div></div>
}

export function Setup({ state, go, first }: Shared & { first: boolean }) {
  const { cloud, platform } = state
  const list = steps(state)
  const left = list.filter((s) => !s.done && !s.optional)
  const [open, setOpen] = useState<StepId | null>(() => list.find((s) => !s.done)?.id ?? null)
  const [saved, setSaved] = useState(false)
  const outdated = !!cloud && (cloud.code ?? 0) < CLOUD_CODE
  useEffect(() => { if (state.connected) void call('refreshStatus').catch(() => {}) }, [state.connected])
  const check = <button onClick={() => void attempt(call('refreshStatus'), 'Checked.')} disabled={!state.connected}>Check again</button>
  const callback = `${state.cloudUrl || 'https://your-project.vercel.app'}/api/threads/callback`
  const variables = <>Open your project on <Link to={LINKS.dashboard}>Vercel</Link>, go to Settings, Environment Variables, and add it for Production under this name.</>
  const again = <Copy text={redeploy(platform)} about="Changes on Vercel only count after going online again. Run this in the folder of the online half:" />
  const save = async () => { if (await attempt(call('prepareOnline'), 'The files are ready.')) setSaved(true) }

  const body: Record<StepId, ReactNode> = {
    inbox: <><p>The folder you save finished photos to. New ones show up in the app by themselves, and your files are never changed.</p>
      <div className="group"><button className={state.inboxFolders.length ? '' : 'primary'} onClick={() => void addFolder()}>{state.inboxFolders.length ? 'Add another folder' : 'Choose folder'}</button></div></>,
    online: <>
      <p>The online half posts for you while your computer is off. It runs on your own free account at Vercel, with a free database and photo storage. Vercel’s free plan is for personal or non-commercial use.</p>
      {state.autopilot && !state.connected && <p className="aside"><b>You used the autopilot.</b> Make a new project, but connect the storage the autopilot already has instead of making another, so earlier reposts are remembered. On Vercel: Storage, your Blob store, Projects, Connect to Project, with “Add a read-write token” ticked. The same Instagram token and Threads app work here too.</p>}
      <ol className="todo">
        <li>Make an account at <Link to={LINKS.vercel}>Vercel</Link>, and install <Link to={LINKS.node}>Node.js</Link>, which runs the commands below.</li>
        <li>{outdated ? 'Get the newest files of the online half.' : 'Let the app write the files of the online half, together with two new keys.'}
          <div className="group"><button className={saved ? '' : 'primary'} onClick={() => void save()}>{saved ? 'Prepare the files again' : 'Prepare the files'}</button>{saved && <button onClick={() => void call('openFolder', { which: 'online' })}>Open the folder</button>}</div></li>
        {outdated ? <li>Run these in {platform === 'win32' ? 'PowerShell' : 'Terminal'}, on the computer that put it online the first time.<Copy text={`cd "${state.onlineFolder}"`} /><Copy text={redeploy(platform)} /><p className="quiet">If your project is connected to a Git repository, update it there instead.</p></li>
          : <li>Open {platform === 'win32' ? 'PowerShell' : 'Terminal'} and run these, one after the other. Choose the free plan wherever it asks.
            {commands(platform, state.onlineFolder).map((c) => <Copy key={c.text} {...c} />)}</li>}
      </ol></>,
    connect: state.connected ? <><p>Connected to {state.cloudUrl.replace('https://', '')}. For another computer, install the app there and enter the same address and key.</p><div className="group"><button onClick={() => void attempt(call('copyKey'), 'Key copied. Paste it on your other computer.')}>Copy key</button></div></>
      : <><p>Enter the project’s main address, which Vercel shows after the last command. Leave the key empty if the app on this computer made the files. For an online half you already have, enter its key.</p><ConnectForm state={state} /></>,
    instagram: <>
      <p>Your account must be a professional one: Creator or Business, free to switch in Instagram’s settings.</p>
      <ol className="todo">
        <li>Open <Link to={LINKS.meta}>Meta for Developers</Link> and create an app with the use case <b>Manage messaging &amp; content on Instagram</b>. Connect a business portfolio when it asks; that is free. The app can stay unpublished.</li>
        <li>Go to Use cases, Customize, <b>API setup with Unified login</b>, Generate access tokens, and press <b>Add account</b>.</li>
        <li>Accept the invitation in Instagram: Settings, Website permissions, Apps and websites, Tester invites.</li>
        <li>Press <b>Generate token</b>. It is shown only once, so save it right away. {variables}<Copy text="IG_ACCESS_TOKEN" /></li>
        <li>{again}</li>
      </ol><div className="group">{check}</div></>,
    threads: <>
      <p>Every post can also go to Threads. You can skip this.</p>
      <ol className="todo">
        <li>In the same <Link to={LINKS.meta}>Meta app</Link>, add the use case <b>Access the Threads API</b> with the permissions threads_basic and threads_content_publish.</li>
        <li>In its Settings, add this redirect address. If the page also wants addresses for uninstalling and deleting data, use the same one.<Copy text={callback} /></li>
        <li>Under App roles, add yourself as a Threads Tester. Accept it in Threads: Settings, Account, Website permissions.</li>
        <li>Copy the Threads app ID and the Threads app secret, each to its own variable. {variables}<Copy text="THREADS_APP_ID" /><Copy text="THREADS_APP_SECRET" /></li>
        <li>{again}</li>
      </ol>
      <div className="group"><button className="primary" disabled={!state.connected} onClick={() => void attempt(call('linkThreads'), 'Finish in your browser, then come back.')}>Connect Threads</button>{check}
        {state.settings.threads.enabled ? <button onClick={() => void attempt(call('saveSettings', { threads: { ...state.settings.threads, enabled: false } }))}>I don’t use Threads</button> : <button onClick={() => void attempt(call('saveSettings', { threads: { ...state.settings.threads, enabled: true } }))}>Use Threads after all</button>}</div></>,
    schedule: <>
      <p>There is nothing to make: the online half brings its own schedule. Vercel looks for posts every 30 minutes, day and night. This gets its check mark after the first look, within about 45 minutes of going online.</p>
      <p>To see it, open your project on <Link to={LINKS.dashboard}>Vercel</Link>, then Observability and Schedules. <b>Run Schedule</b> there does one check right away. In test mode nothing is posted.</p>
      <p>Your posting days and times are yours to choose, in Settings.</p>
      <div className="group">{check}<button onClick={() => go('settings')}>Choose posting days</button></div></>,
    captions: <>
      <p>Every night Claude looks at your new photos and writes captions, hashtags, Threads texts and descriptions. It uses the Claude plan you have, so there is no extra bill. Do this once on each computer that has photos.</p>
      <ol className="todo">
        <li>In the <Link to={LINKS.claude}>Claude app</Link>, open the Code tab, then Scheduled, and make a new task.</li>
        <li>Paste this as its instruction. <div className="group"><button onClick={() => void attempt(call('copyPrompt'), 'Prompt copied.')}>Copy the nightly prompt</button></div></li>
        <li>Turn on <b>Only on this computer</b>, and choose this folder.<Copy text={state.captionsFolder} /></li>
        <li>Set it to every day at {NIGHT}, and the permission mode to <b>Accept edits</b>.</li>
        <li>Press <b>Run now</b> once and answer its questions with “always allow”, so later nights run by themselves.</li>
      </ol>
      <p className="quiet">The computer has to be on, with the Claude app open. A missed night is caught up later. Another assistant works too, if it can run every night and read and write files on this computer.</p></>,
    photos: <><p>On a posting day with nothing approved, older photos go out again as a remix or a repost. For that the app needs to know them. Importing only reads.</p>
      <div className="group"><button disabled={!!state.importing || !cloud?.instagram.connected} onClick={() => void attempt(call('importFeed').then((r) => say(`Added ${r.added} older photos.`)))}>{state.importing ? `Importing ${state.importing.done} of ${state.importing.total}` : 'Import from Instagram'}</button>{!cloud?.instagram.connected && <span className="quiet">Connect Instagram first.</span>}</div></>,
    live: <><p>The app starts in test mode: everything is planned and prepared, but nothing is posted. Watch it for a few days, then turn posting on.</p>
      {state.autopilot && <p className="aside"><b>Switch the autopilot off first.</b> If both are on, the same day can get two posts.</p>}
      <div className="group"><button onClick={() => go('settings')}>Open posting settings</button></div></>,
  }

  return (
    <div className="page"><header className="bar"><h1>Setup</h1><span className="quiet">{left.length ? `${left.length} of ${list.filter((s) => !s.optional).length} steps to go` : 'Everything is set up'}</span><span className="spacer" />
      {first ? <button onClick={() => { go('calendar'); if (left.length) say('You can continue any time, under Settings.') }}>{left.length ? 'Do this later' : 'Start using Postcard'}</button> : <button onClick={() => go('settings')}>Back to Settings</button>}</header>
      <div className="scroll setup">
        {left.length > 0 && <section className="ai">
          <div><h2>Let your AI do most of it</h2><p>Paste this into an assistant that can run commands on this computer, such as Claude Code. It knows every step below and what you have already done. Your passwords and tokens stay out of the chat.</p></div>
          <button className="primary" onClick={() => void attempt(call('copyAiPrompt'), 'Copied. Paste it into your AI.')}>Copy the prompt for your AI</button>
        </section>}
        <ol className="steps">
          {list.map((s, i) => {
            const mark = s.done && !(s.id === 'online' && outdated)
            return (
              <li key={s.id}>
                <h2><button className="step-head" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                  <span className={mark ? 'step done' : 'step'}>{mark ? <Icon name="check" size={16} /> : i + 1}</span>
                  <span>{s.title}{mark && <span className="hidden"> (done)</span>}<small>{s.id === 'online' && outdated ? 'An update is waiting' : s.note || (s.optional && !s.done ? 'Optional' : '')}</small></span>
                  <Icon name="right" size={16} />
                </button></h2>
                {open === s.id && <div className="step-body">{body[s.id]}</div>}
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}

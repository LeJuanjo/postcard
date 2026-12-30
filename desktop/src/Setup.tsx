import { useEffect, useState, type ReactNode } from 'react'
import { CLOUD_CODE, NIGHT } from '../shared/alerts'
import { commands, LINKS, redeploy, steps, type StepId } from '../shared/setup'
import type { Shared } from './App'
import { askClaude, attempt, call, say } from './api'
import { addFolder } from './Folders'
import { ConnectForm, YourKey } from './Settings'
import { Icon } from './ui'

const Link = ({ to, children }: { to: string; children: ReactNode }) => <button className="link" onClick={() => void attempt(call('openLink', { url: to }))}>{children}</button>
const copy = (text: string) => void attempt(call('copyText', { text }), 'Copied.')

/** A line to paste somewhere else, with its own copy button. */
function Copy({ text, about }: { text: string; about?: string }) {
  return <div className="copy">{about && <p>{about}</p>}<div><code>{text}</code><button aria-label={`Copy ${text}`} onClick={() => copy(text)}>Copy</button></div></div>
}

/** Where a pasted access token goes. It is checked before it is kept, so a wrong text says what is wrong. */
function TokenForm({ which, off }: { which: 'instagram' | 'threads'; off: string }) {
  const name = which === 'instagram' ? 'Instagram' : 'Threads'
  const [token, setToken] = useState('')
  const [wrong, setWrong] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    setWrong('')
    try { const user = await call('useToken', { which, token }); setToken(''); say(`Connected to ${name} as @${user}.`) } catch (e) { setWrong((e as Error).message) }
    setBusy(false)
  }
  return (
    <form className="connect token" onSubmit={(e) => { e.preventDefault(); void send() }}>
      <label className="field"><span className="field-top"><b>{name} token</b></span><input type="password" autoComplete="off" value={token} disabled={!!off} placeholder="Paste it here" onChange={(e) => { setToken(e.target.value); setWrong('') }} /></label>
      {(off || wrong) && <p role={wrong ? 'alert' : undefined} className={wrong ? 'wrong' : 'quiet'}>{off || wrong}</p>}
      <button className="primary" disabled={busy || !!off || !token.trim()}>{busy ? 'Checking' : `Connect ${name}`}</button>
      <p className="quiet">It goes straight to your own online half and is kept there, encrypted. Never paste it anywhere else: with it, someone could post as you.</p>
    </form>
  )
}

const Trouble = ({ list }: { list: [string, ReactNode][] }) => <details className="stuck"><summary>Something looks different, or doesn’t work</summary><dl>{list.map(([q, a]) => <div key={q}><dt>{q}</dt><dd>{a}</dd></div>)}</dl></details>

export function Setup({ state, go, first, at }: Shared & { first: boolean; at: StepId | null }) {
  const { cloud, platform } = state
  const list = steps(state)
  const left = list.filter((s) => !s.done && !s.optional)
  const [open, setOpen] = useState<StepId | null>(() => at ?? list.find((s) => !s.done)?.id ?? null)
  useEffect(() => { if (at) document.querySelector('.step-head[aria-expanded=true]')?.scrollIntoView({ block: 'start' }) }, [at])
  const [saved, setSaved] = useState(false)
  const outdated = !!cloud && (cloud.code ?? 0) < CLOUD_CODE
  useEffect(() => { if (state.connected) void call('refreshStatus').catch(() => {}) }, [state.connected])
  const check = <button onClick={() => void attempt(call('refreshStatus'), 'Checked.')} disabled={!state.connected}>Check again</button>
  const off = !state.connected ? 'First connect this app to your online half, one step up.' : outdated ? 'Your online half needs its update first. Open the step “Put the online half on Vercel”.' : ''
  /** Connected accounts show their name first; the guide stays at hand for another account or a new token. */
  const account = (which: 'instagram' | 'threads', guide: ReactNode) => cloud?.[which].connected
    ? <><p>Connected as @{cloud[which].username}. Postcard keeps this working by itself.</p><details className="stuck"><summary>Use another account, or a new token</summary>{guide}</details></> : <>{cloud?.[which].error && <p className="wrong">{cloud[which].error}</p>}{guide}</>
  const save = async () => { if (await attempt(call('prepareOnline'), 'The files are ready.')) setSaved(true) }

  const body: Record<StepId, ReactNode> = {
    inbox: <><p>The folder you save finished photos to. New ones show up in the app by themselves, and your files are never changed.</p>
      <div className="group"><button className={state.inboxFolders.length ? '' : 'primary'} onClick={() => void addFolder()}>{state.inboxFolders.length ? 'Add another folder' : 'Choose folder'}</button></div></>,
    online: <>
      <p>The online half posts for you while your computer is off. It runs on your own free account at Vercel, with a free database and photo storage. Vercel’s free plan is for personal or non-commercial use.</p>
      <ol className="todo">
        <li>Make an account at <Link to={LINKS.vercel}>Vercel</Link>, and install <Link to={LINKS.node}>Node.js</Link>, which runs the commands below.</li>
        <li>{outdated ? 'Get the newest files of the online half.' : 'Let the app write the files of the online half, together with two new keys.'}
          <div className="group"><button className={saved ? '' : 'primary'} onClick={() => void save()}>{saved ? 'Prepare the files again' : 'Prepare the files'}</button>{saved && <button onClick={() => void call('openFolder', { which: 'online' })}>Open the folder</button>}</div></li>
        {outdated ? <li>Run these in {platform === 'win32' ? 'PowerShell' : 'Terminal'}, on the computer that put it online the first time.<Copy text={`cd "${state.onlineFolder}"`} /><Copy text={redeploy(platform)} /><p className="quiet">If your project is connected to a Git repository, update it there instead.</p></li>
          : <li>Open {platform === 'win32' ? 'PowerShell' : 'Terminal'} and run these, one after the other. Choose the free plan wherever it asks.
            {commands(platform, state.onlineFolder).map((c) => <Copy key={c.text} {...c} />)}</li>}
      </ol></>,
    connect: state.connected ? <><p>Connected to {state.cloudUrl.replace('https://', '')}. For another computer, install the app there and enter the same address and key.</p><YourKey /></>
      : <><p>Enter the project’s main address, which Vercel shows after the last command. Leave the key empty if the app on this computer made the files. For an online half you already have, enter its key.</p><ConnectForm state={state} />{state.hasKey && <YourKey />}</>,
    instagram: account('instagram', <>
      <p>Instagram lets Postcard post with an <b>access token</b>: one long text that works like a key to your account, without your password. You make it yourself on Meta’s website for developers. You write no code, it costs nothing, and you do it once. Take about 20 minutes.</p>
      <ol className="todo">
        <li><b>Make your account a professional one.</b> In the Instagram app: Settings, Account type and tools, Switch to professional account. Creator or Business both work, and both are free. The account has to be public.</li>
        <li><b>Create a Meta app.</b> Open <Link to={LINKS.meta}>Meta for Developers</Link>, sign in with Facebook and press <b>Create app</b>. Any name will do, such as “My posts”. Nobody else will see this app.
          <ul>
            <li>At Use cases, tick <b>Manage messaging &amp; content on Instagram</b>. If you use Threads, also tick <b>Access the Threads API</b>.</li>
            <li>At Business, choose your business portfolio or create one. It is only a free folder for your accounts; you don’t need a company.</li>
          </ul></li>
        <li><b>Put your Instagram account in that portfolio.</b> Open <Link to={LINKS.portfolio}>Meta Business settings</Link>, then Accounts, Instagram accounts, <b>Add</b>, and sign in to Instagram.</li>
        <li><b>Open the Instagram page of your app.</b> Back in your Meta app: Use cases, <b>Customize</b> next to Instagram, then <b>API setup with Unified login</b>. Under “Configure your app”, press <b>Create new configuration</b> and keep everything it suggests.</li>
        <li><b>Invite yourself.</b> Under “Generate access tokens”, press <b>Add account</b> and add your account as Instagram Tester. Then accept: open <Link to={LINKS.instagram}>Instagram in your browser</Link> (not on your phone), Settings, Website permissions, Apps and websites, <b>Tester invites</b>.</li>
        <li><b>Get the token.</b> Refresh Meta’s page and press <b>Generate token</b> next to your name. Sign in, choose your portfolio and your account, and copy the long text. Meta shows it only once.</li>
        <li><b>Paste it here.</b><TokenForm which="instagram" off={off} /></li>
      </ol>
      <Trouble list={[
        ['There is no “API setup with Unified login”', 'The app has no business portfolio yet. Connect one under App settings, Basic. If the page says “API setup with Instagram login” instead, you can use that: add the permission instagram_business_content_publish, then generate the token there.'],
        ['My account is not in the list, or can’t get a token', 'The invitation is not accepted yet. Accept it in the browser, then refresh Meta’s page.'],
        ['“Instagram Pro account required”, or an empty list', 'Your account is not in the portfolio yet, or it is still a personal account. Do steps 1 and 3 again.'],
        ['“Business name not allowed”', 'Give the portfolio a simple name, without special characters.'],
        ['I closed the page before copying', 'Press Generate token again. You can make as many as you like.'],
      ]} /></>),
    threads: account('threads', <>
      <p>Every post can also go to Threads. Threads has its own token, made in the same Meta app. You can skip this step, or do it later.</p>
      <ol className="todo">
        <li><b>Open the Threads page of your app.</b> In your <Link to={LINKS.meta}>Meta app</Link>: Use cases, then <b>Customize</b> next to <b>Access the Threads API</b>. If it isn’t there, press Add use cases first.</li>
        <li><b>Allow posting.</b> Under Permissions, press <b>Add</b> next to <b>threads_content_publish</b>. threads_basic is there already.</li>
        <li><b>Invite yourself.</b> Open Settings on that same page and scroll down to <b>User Token Generator</b>. Press <b>Add or Remove Threads Testers</b>, then Add People, choose <b>Threads Tester</b> and enter your Threads name.</li>
        <li><b>Accept the invitation.</b> Open <Link to={LINKS.threads}>Threads in your browser</Link>: Settings, Account, Website permissions, <b>Invites</b>.</li>
        <li><b>Get the token.</b> Go back to User Token Generator, press <b>Generate Access Token</b> next to your name, sign in, and copy the long text.</li>
        <li><b>Paste it here.</b><TokenForm which="threads" off={off} /></li>
      </ol>
      <Trouble list={[
        ['My name says “Pending”', 'The invitation is not accepted yet. Accept it in the browser, then refresh Meta’s page.'],
        ['The page asks for a redirect address, an app ID or a secret', 'You can leave those alone. Postcard only needs the token.'],
        ['The window stays blank after signing in', 'That happens on Meta’s side. Close it, refresh the page and try again.'],
      ]} />
      <div className="group">{cloud?.threadsLogin && <button onClick={() => void attempt(call('linkThreads'), 'Finish in your browser, then come back.')}>Sign in to Threads instead</button>}
        {state.settings.threads.enabled ? <button onClick={() => void attempt(call('saveSettings', { threads: { ...state.settings.threads, enabled: false } }))}>I don’t use Threads</button> : <button onClick={() => void attempt(call('saveSettings', { threads: { ...state.settings.threads, enabled: true } }))}>Use Threads after all</button>}</div></>),
    schedule: <>
      <p>There is nothing to make: the online half brings its own schedule. Vercel looks for posts every 30 minutes, day and night. This gets its check mark after the first look, within about 45 minutes of going online.</p>
      <p>To see it, open your project on <Link to={LINKS.dashboard}>Vercel</Link>, then Observability and Schedules. <b>Run Schedule</b> there does one check right away. As long as posting is off, nothing goes out.</p>
      <p>Your posting days and times are yours to choose, in Settings.</p>
      <div className="group">{check}<button onClick={() => go('settings')}>Choose posting days</button></div></>,
    captions: <>
      <p>Every night Claude looks at your new photos and writes captions, hashtags, Threads texts and descriptions. It uses the Claude plan you have, so there is no extra bill. Do this once on each computer that has photos.</p>
      <ol className="todo">
        <li>Install the <Link to={LINKS.claude}>Claude app</Link> and sign in. This needs a paid Claude plan, such as Pro.</li>
        <li>Press this button. Claude opens with the request filled in; press Enter there. If it asks whether to trust the folder, say yes.
          <div className="group"><button className="primary" onClick={() => void askClaude('nightly')}>Set it up with Claude</button></div></li>
        <li>In Claude, open the Code tab, then Scheduled, and the new task. Press <b>Run now</b> once and answer its questions with “always allow”, so later nights run by themselves.</li>
      </ol>
      <p>Don’t want to wait for the night? <button className="link" onClick={() => void askClaude('now')}>Write captions now</button> does the same work right away. You find it in Settings, in the File menu and on each post that has no caption yet.</p>
      <details className="stuck"><summary>Make the nightly task by hand</summary>
        <p>In Claude: Code tab, Scheduled, New task. Paste the instruction, turn on <b>Only on this computer</b>, choose the folder below, set it to every day at {NIGHT}, and the permission mode to <b>Accept edits</b>.</p>
        <Copy text={state.captionsFolder} /><div className="group"><button onClick={() => void attempt(call('copyPrompt'), 'Prompt copied.')}>Copy the instruction</button></div></details>
      <p className="quiet">The computer has to be on, with the Claude app open. A missed night is caught up later. Another assistant works too, if it can run every night and read and write files on this computer.</p></>,
    photos: <><p>On a posting day with nothing approved, older photos go out again as a remix or a repost. For that the app needs to know them. Importing only reads.</p>
      <div className="group"><button disabled={!!state.importing || !cloud?.instagram.connected} onClick={() => void attempt(call('importFeed').then((r) => say(`Added ${r.added} older photos.`)))}>{state.importing ? `Importing ${state.importing.done} of ${state.importing.total}` : 'Import from Instagram'}</button>{!cloud?.instagram.connected && <span className="quiet">Connect Instagram first.</span>}</div></>,
    live: <><p>Until now posting is off. Postcard already plans and prepares everything, so you can see in the calendar what it would do, but nothing goes to Instagram or Threads. Look at it for a few days if you like, then turn posting on.</p>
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

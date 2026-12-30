/** What a new owner sets up, how far they are, and the same steps written for an AI assistant. */
import { NIGHT } from './alerts'
import { PROMPT } from './captions'
import type { AppState } from './types'

export const LINKS = {
  node: 'https://nodejs.org/en/download',
  vercel: 'https://vercel.com/signup',
  dashboard: 'https://vercel.com/dashboard',
  meta: 'https://developers.facebook.com/apps',
  portfolio: 'https://business.facebook.com/settings',
  instagram: 'https://www.instagram.com/accounts/manage_access/',
  threads: 'https://www.threads.com/settings/account',
  claude: 'https://claude.ai/download',
} as const

export type StepId = 'inbox' | 'online' | 'connect' | 'instagram' | 'threads' | 'schedule' | 'captions' | 'photos' | 'live'
export interface Step { id: StepId; title: string; done: boolean; optional?: boolean; note?: string }
type Facts = Pick<AppState, 'inboxFolders' | 'connected' | 'cloud' | 'settings' | 'captionsLastRun' | 'photos'>

/** Checked against what really works, never ticked by hand. */
export function steps(s: Facts): Step[] {
  const cloud = s.connected ? s.cloud : null
  const old = s.photos.filter((p) => p.firstPosted).length
  return [
    { id: 'inbox', title: 'Choose your inbox folder', done: s.inboxFolders.length > 0, note: s.inboxFolders.map((f) => f.name).join(', ') },
    { id: 'online', title: 'Put the online half on Vercel', done: s.connected && !!cloud?.photos.connected, note: cloud?.photos.error },
    { id: 'connect', title: 'Connect this app to it', done: s.connected },
    { id: 'instagram', title: 'Connect Instagram', done: !!cloud?.instagram.connected, note: cloud?.instagram.username ? `@${cloud.instagram.username}` : cloud?.instagram.error },
    { id: 'threads', title: 'Connect Threads', optional: true, done: !!cloud?.threads.connected || !s.settings.threads.enabled, note: !s.settings.threads.enabled ? 'Not used' : cloud?.threads.username ? `@${cloud.threads.username}` : cloud?.threads.error },
    { id: 'schedule', title: 'Check the posting schedule', done: !!cloud?.lastRun, note: cloud?.lastRun ? `Last check ${new Date(cloud.lastRun).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : undefined },
    { id: 'captions', title: 'Schedule the nightly captions', done: !!s.captionsLastRun },
    { id: 'photos', title: 'Bring in your older photos', optional: true, done: old > 0, note: old ? `${old} photos` : undefined },
    { id: 'live', title: 'Turn posting on', done: s.settings.publishing === 'live' && s.connected },
  ]
}

export const npx = (platform: string) => (platform === 'win32' ? 'npx.cmd' : 'npx')

/** The commands that build the online half, run one after the other in its folder. */
export function commands(platform: string, folder: string): { text: string; about: string }[] {
  const v = `${npx(platform)} vercel@latest`
  return [
    { text: `cd "${folder}"`, about: 'Go to the folder with the online half.' },
    { text: `${v} login`, about: 'Sign in. Your browser opens.' },
    { text: `${v} link`, about: 'Make a new project. Any name will do, such as postcard-online.' },
    { text: `${v} integration add neon --no-env-pull`, about: 'Add the database, on Neon’s free plan.' },
    { text: `${v} storage create postcard-photos --type blob --access public`, about: 'Make the photo storage. It must be public, because Instagram fetches the photos from it.' },
    { text: `${v} storage connect postcard-photos --auth token --add-rw-token --yes`, about: 'Give the project access to that storage.' },
    { text: `${v} env set --file keys.env --environment production`, about: 'Hand over the two keys this app made for you.' },
    { text: `${v} deploy --prod`, about: 'Put it online. At the end you see its address.' },
  ]
}
export const redeploy = (platform: string) => `${npx(platform)} vercel@latest deploy --prod`

export interface PromptFacts { platform: string; online: string; captions: string; steps: Step[] }

export function aiPrompt(f: PromptFacts): string {
  const v = `${npx(f.platform)} vercel@latest`
  const list = commands(f.platform, f.online)
  const system = f.platform === 'darwin' ? 'a Mac' : f.platform === 'win32' ? 'Windows (use npx.cmd, as below)' : 'Linux'
  return `Help me set up Postcard, a desktop app that plans my photos and posts them to Instagram and Threads. This computer is ${system}. Do as much as you can yourself, one step at a time, and tell me in plain words what you need from me. I may never have used a terminal.

How it fits together
- The app on this computer is where I choose photos and approve posts.
- Its "online half" is a small Python project on my own Vercel account. It does the posting, so my computer can be off. The app has already put its files in: ${f.online}
- Every night at ${NIGHT} an AI task on this computer writes the captions, in: ${f.captions}

Where I am now (the app checks these itself, under Settings > Setup)
${f.steps.map((s) => `- [${s.done ? 'x' : ' '}] ${s.title}${s.optional ? ' (optional)' : ''}`).join('\n')}
Skip what is done.

Rules
- Never ask me to paste a password, key or token into this chat, and never print one. Do not open, show or change keys.env. If I paste a secret by mistake, tell me to replace it with a new one.
- Use only free plans. Ask me before accepting terms, choosing a plan or doing anything that could cost money. Vercel's free Hobby plan is for personal or non-commercial use only; tell me if that may not fit me.
- Do not turn posting on, publish anything, or delete any project, database or storage. Do not change the code in the folder.
- Menus on these websites change. If something looks different from what is written here, check the official documentation instead of guessing.
- If you can't run commands on this computer, guide me through them instead: one at a time, and wait for my answer.

1. Online half
Check that Node.js 22 or newer is installed; if not, help me get it from ${LINKS.node}. I need a Vercel account: ${LINKS.vercel}
Then, in this order:
${list.map((c, i) => `${i + 1}. ${c.text}\n   ${c.about}`).join('\n')}
Notes:
- Make a NEW project. Never link this folder to a project I already have, unless it is this one from an earlier try.
- Afterwards \`${v} env ls production\` must name DATABASE_URL, BLOB_READ_WRITE_TOKEN, APP_KEY and CRON_SECRET. If the database added a different name, set DATABASE_URL to the same connection without showing it.
- The app needs the project's main address, such as https://my-project.vercel.app. The longer address of one single deployment is locked by Vercel and does not work.
- Check: opening <address>/api/status without a key must answer {"error": "The key is not right."}. Any other answer means something is still missing.
Then tell me to open Postcard > Settings > Setup > Connect this app to it, and enter the address. The app fills in the key by itself.

2. Instagram
What I need is one long text from Meta, an access token. I paste it into Postcard myself, never here. Guide me in my browser: I click, you explain.
- My account must be a professional one (Creator or Business, free, in the Instagram app's settings) and public.
- ${LINKS.meta} > Create app. Use cases: "Manage messaging & content on Instagram", and "Access the Threads API" if I use Threads. Connect a business portfolio or make one (free). The app can stay unpublished, because it only serves my own account.
- ${LINKS.portfolio} > Accounts > Instagram accounts > Add: my account has to be in that same portfolio.
- Back in the app: Use cases > Customize (Instagram) > API setup with Unified login. Under "Configure your app" create a new configuration and keep what it suggests; instagram_basic and instagram_content_publish must be in it.
- Under "Generate access tokens": Add account, and add myself as Instagram Tester. I accept at instagram.com in a browser: Settings > Website permissions > Apps and websites > Tester invites.
- Refresh the page, Generate token, choose my portfolio and account, copy the token. It is shown once.
- I paste it in Postcard > Settings > Setup > Connect Instagram.

3. Threads (optional)
- In the same Meta app: Use cases > Customize (Access the Threads API). Add the permission threads_content_publish next to threads_basic.
- Settings of that use case, at the bottom, "User Token Generator" > Add or Remove Threads Testers > Add People > Threads Tester, my username. I accept at threads.com: Settings > Account > Website permissions > Invites.
- Back at the User Token Generator: Generate Access Token, sign in, copy it.
- I paste it in Postcard > Settings > Setup > Connect Threads. No redirect address, app ID or app secret is needed.

4. Posting schedule
Nothing to create: vercel.json already asks Vercel to look for posts every 30 minutes, which the free plan allows. Check that it is there with \`${v} schedules list\`. \`${v} schedules invoke publish\` does one check right away; while posting is off in the app, nothing is posted. The app then shows the last check.

5. Nightly captions
Make a scheduled task that runs on this computer (a local one, not in the cloud), every day at ${NIGHT}, in the folder ${f.captions}, with exactly this instruction:
  ${PROMPT(f.captions)}
In the Claude desktop app you can create it for me if we are in a local session. Otherwise: Code tab > Scheduled > New task, with "Only on this computer" on. It needs permission to edit files in that folder ("Accept edits"). Run it once now, so I can answer its questions with "always allow". The computer must be on and the Claude app open at that time; a missed night is caught up later.
Any other assistant that can run every night and read and write files here works too.

6. Finish
Tell me to look at Settings > Setup in the app: every step should have a check mark. Posting is still off then: the app plans and prepares everything, but nothing goes out. Suggest watching it like that for a few days. I turn posting on myself.
`
}

import { useSyncExternalStore } from 'react'
import type { AppState, Photo, Post, Results, Settings, Theme } from '../shared/types'

interface Actions {
  state: [void, AppState]
  createPost: [{ photoIds: string[]; origin?: 'new' | 'remix'; scheduledAt?: string | null }, string]
  addPhotos: [{ id: string; photoIds: string[] }, void]
  savePost: [{ id: string; patch: Partial<Post> }, void]
  hideAlert: [{ id: string }, void]
  getUpdate: [void, void]
  checkUpdate: [void, string | null]
  openReleases: [void, void]
  approve: [{ id: string; scheduledAt?: string }, void]
  unapprove: [{ id: string }, void]
  deletePost: [{ id: string }, void]
  move: [{ id: string; scheduledAt: string }, void]
  swapDates: [{ a: string; b: string }, void]
  postNow: [{ id: string; confirmed?: boolean }, { ask?: string[]; permalink?: string; test?: boolean }]
  resolve: [{ id: string; outcome: 'posted' | 'retry' }, void]
  skipDay: [{ day: string; skip: boolean }, void]
  swapFiller: [{ id: string }, void]
  savePhoto: [{ id: string; patch: Partial<Photo> }, void]
  clearSuggestions: [void, void]
  dismiss: [{ ids: string[]; dismissed: boolean }, void]
  dropFiles: [{ paths: string[]; folder?: string }, { photos: number; folders: number }]
  saveSettings: [Partial<Settings>, void]
  addInbox: [{ folder?: string; instead?: string }, { name: string; days: number } | null]
  setInbox: [{ path: string; days: number }, void]
  removeInbox: [{ path: string }, void]
  results: [{ fresh?: boolean }, Results]
  setTheme: [{ theme: Theme }, void]
  connect: [{ url: string; key?: string }, void]
  disconnect: [void, void]
  refreshStatus: [void, void]
  linkThreads: [void, void]
  useToken: [{ which: 'instagram' | 'threads'; token: string }, string]
  askClaude: [{ to: 'now' | 'nightly' }, 'opened' | 'nothing' | 'missing']
  setLaunchAtLogin: [{ on: boolean }, void]
  finishWelcome: [void, void]
  copyPrompt: [void, void]
  prepareOnline: [void, string]
  copyAiPrompt: [void, void]
  copyKey: [void, void]
  showKey: [void, string]
  copyText: [{ text: string }, void]
  openFolder: [{ which: 'inbox' | 'captions' | 'online' | 'photo'; id?: string; folder?: string }, void]
  openLink: [{ url: string }, void]
  importFeed: [void, { added: number; missed: number }]
  importAutopilot: [{ folder?: string }, { photos: number; drafts: number } | null]
}

declare global {
  interface Window {
    organizer: { call: (name: string, args?: unknown) => Promise<any>; onState: (f: (s: any) => void) => () => void; onOpen: (f: (what: string) => void) => () => void; pathOf: (f: File) => string }
  }
}

export function call<K extends keyof Actions>(name: K, ...args: Actions[K][0] extends void ? [] : [Actions[K][0]]): Promise<Actions[K][1]> {
  return window.organizer.call(name, args[0]).catch((e: Error) => { throw new Error(e.message.replace(/^Error invoking remote method.*?: (Error: )?/, '')) })
}

let current: AppState | null = null
const listeners = new Set<() => void>()
const set = (s: AppState) => { current = s; listeners.forEach((f) => f()) }
window.organizer.onState(set)
void call('state').then((s) => { if (!current) set(s) })

export const useAppState = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f) }, () => current)

// ---- short messages at the bottom of the window

export interface Toast { id: number; text: string; bad?: boolean; undo?: () => void }
let toasts: Toast[] = []
const toastListeners = new Set<() => void>()
const publish = (t: Toast[]) => { toasts = t; toastListeners.forEach((f) => f()) }
export const useToasts = () => useSyncExternalStore((f) => { toastListeners.add(f); return () => toastListeners.delete(f) }, () => toasts)
export function say(text: string, options: { bad?: boolean; undo?: () => void } = {}): void {
  const toast = { id: Date.now() + Math.random(), text, ...options }
  publish([...toasts.filter((t) => t.bad).slice(-1), toast]) // the newest message, plus an unread problem
  setTimeout(() => forget(toast.id), options.bad ? 9000 : options.undo ? 7000 : 4000)
}
export const forget = (id: number) => publish(toasts.filter((t) => t.id !== id))

export async function lookForUpdate(): Promise<void> {
  try { const version = await call('checkUpdate'); say(version ? `Version ${version} is ready.` : 'This is the newest version.') } catch (e) { say((e as Error).message, { bad: true }) }
}

/** Claude writes the captions; this opens it with the request ready. */
export async function askClaude(to: 'now' | 'nightly'): Promise<void> {
  const r = await attempt(call('askClaude', { to }))
  if (r === 'nothing') say('Everything has its caption already.')
  else if (r === 'missing') say('The Claude app writes the captions, and it isn’t on this computer yet. Get it from claude.ai/download, sign in, and try again.', { bad: true })
  else if (r) say(to === 'now' ? 'Claude is open with the request filled in. Press Enter there, and the captions show up here by themselves.' : 'Claude is open with the request filled in. Press Enter there, and it makes the nightly task.')
}

/** Run an action; show what went wrong instead of failing quietly. */
export async function attempt<T>(work: Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const result = await work
    if (done) say(done)
    return result
  } catch (e) { say((e as Error).message, { bad: true }); return undefined }
}

/** Talks to the online half. */
import { net } from 'electron'
import type { Account, CloudStatus } from '../shared/types'
import type { Change } from './store'

export class CloudError extends Error { constructor(message: string, readonly status = 0) { super(message) } }

const MAIN_ADDRESS = 'Vercel keeps this address locked. Use the main address of the project, such as my-project.vercel.app.'

const DASHBOARD = 'That is the project’s page on Vercel. Use the project’s own address, which ends in .vercel.app.'
const NOT_POSTCARD = 'Something else answered at that address, not Postcard’s online half. Use the project’s own address, which ends in .vercel.app.'

const whole = (s: any): s is CloudStatus => !!s && typeof s.publishing === 'string' && [s.instagram, s.threads, s.photos].every((x) => typeof x?.connected === 'boolean') && Array.isArray(s.log)

/** Online halves up to code 3 named the missing Vercel variable; that is only a step still to do. */
const plain = (a: Account): Account => (a.error?.includes('is not set in the Vercel project') ? { connected: false, missing: true } : a)
const OLDER = 'Your online half needs its update first. In the setup guide, open “Put the online half on Vercel”.'

export class Cloud {
  constructor(private url: string, private key: string) {}

  static address(input: string): string {
    const url = new URL(/^https?:\/\//.test(input.trim()) ? input.trim() : `https://${input.trim()}`)
    const local = ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.protocol !== 'https:' && !local) throw new CloudError('The address must start with https://')
    if (/^(www\.)?vercel\.com$/.test(url.hostname)) throw new CloudError(DASHBOARD)
    return url.origin
  }

  private async call<T>(method: string, path: string, body?: object | Uint8Array, seconds = 30): Promise<T> {
    let response: Response
    try {
      response = await net.fetch(`${this.url}/api/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(seconds * 1000),
        headers: { authorization: `Bearer ${this.key}`, ...(body ? { 'content-type': body instanceof Uint8Array ? 'image/jpeg' : 'application/json' } : {}) },
        body: body instanceof Uint8Array ? (body as BodyInit) : body && JSON.stringify(body),
      })
    } catch { throw new CloudError('No connection to your online half. Everything is kept here and will be sent later.') }
    const data = await response.json().catch(() => null) as any
    if (response.ok && data) return data as T
    if (response.status === 401 && !data) throw new CloudError(MAIN_ADDRESS)
    if (response.status === 401) throw new CloudError('The key was not accepted. Check it in Settings.', 401)
    throw new CloudError(data?.error ?? `The online half answered with an error (${response.status}).`, response.status)
  }

  /** Any website can answer with some JSON, so make sure it is really the online half. */
  async status(): Promise<CloudStatus> {
    const s = await this.call<CloudStatus>('GET', 'status')
    if (!whole(s)) throw new CloudError(NOT_POSTCARD, 404)
    return { ...s, instagram: plain(s.instagram), threads: plain(s.threads) }
  }
  sync(changes: Change[], since: number) { return this.call<{ docs: Change[]; rev: number }>('POST', 'sync', { changes, since }) }
  async upload(name: string, data: Uint8Array) { return (await this.call<{ url: string }>('POST', `upload?name=${encodeURIComponent(name)}`, data, 120)).url }
  publish(id: string) { return this.call<{ action: string; error?: string; permalink?: string }>('POST', 'publish', { id }, 300) }
  resolve(id: string, outcome: 'posted' | 'retry') { return this.call<object>('POST', 'resolve', { id, outcome }) }
  async feed() { return (await this.call<{ posts: FeedPost[] }>('POST', 'feed', {}, 120)).posts }
  /** The token goes straight to the owner's own online half, and is not kept on this computer. */
  async useToken(which: 'instagram' | 'threads', token: string) {
    try { return (await this.call<{ username: string }>('POST', `${which}/token`, { token })).username } catch (e) { throw e instanceof CloudError && e.status === 404 ? new CloudError(OLDER, 404) : e }
  }
  async threadsLink() { return (await this.call<{ url: string }>('POST', 'threads/link', {})).url }
}

export interface FeedPost { id: string; date: string; permalink: string | null; caption: string; urls: string[]; likes: number; comments: number }

/** Fetch a picture; only from the web, never from this computer's own network in the real app. */
export async function download(address: string): Promise<Uint8Array> {
  const url = new URL(address)
  if (url.protocol !== 'https:' && !process.env.ORGANIZER_TEST) throw new CloudError('Bad picture address')
  const response = await net.fetch(url.href, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new CloudError(`A picture could not be fetched (${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

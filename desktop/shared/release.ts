/** What a release on GitHub offers this computer. */
import type { Update } from './types'

export const REPOSITORY = 'lejuanjo/postcard'
export const RELEASES = `https://github.com/${REPOSITORY}/releases`

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/** `version` only ever goes up, so apps can update; `name` is the number people see. */
export interface Offer { version: string; name: string; notes: string; file: string; url: string; size: number; sha256: string }

export const installerName = (version: string, platform: string, arch: string): string => (platform === 'win32' ? `Postcard-${version}-windows.exe` : `Postcard-${version}-mac-${arch}.dmg`)

/** Null when this release is not newer, or its installer is missing or can't be checked. */
export function offer(release: any, version: string, platform: string, arch: string): Offer | null {
  const found = /^v(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(release?.tag_name ?? '')?.[1]
  if (!found || release.draft || release.prerelease || !isNewer(found, version)) return null
  const file = installerName(found, platform, arch)
  const asset = release.assets?.find((a: any) => a.name === file)
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1]
  if (!sha256 || !asset.size) return null
  // The first line says what is new; the rest is about installing by hand.
  const notes = String(release.body ?? '').trim().split(/\r?\n/)[0].slice(0, 300)
  const name = /^Postcard (\d{1,4}(?:\.\d{1,4}){1,2})$/.exec(release.name ?? '')?.[1] ?? found
  return { version: found, name, notes, file, url: asset.browser_download_url, size: asset.size, sha256 }
}

/** The button that brings the app up to date. */
export function updateLabel(u: Update): string {
  if (u.phase === 'downloading') return `Downloading ${Math.floor(u.done * 100)}%`
  if (u.phase === 'installing') return 'Restarting'
  return u.phase === 'failed' ? 'Try again' : 'Update and restart'
}

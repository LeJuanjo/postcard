/** Frames: the one Postcard draws around a photo, and finding one that is already part of a picture. */
import { cropSize, MAX_RATIO, MIN_RATIO, slideSize } from './rules'
import type { Inner, Photo, Post, Settings } from './types'

/** Thickness, in percent of the slide's shorter side. */
export const MAX_BORDER = 20
export const USUAL_BORDER = 4

export const cleanBorder = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_BORDER, Math.max(0, Math.round(v * 2) / 2)) : 0)

export interface Look { border: number; color: string; trim: boolean }

/** How a post is framed. What has gone out keeps the look it went out with. */
export function lookOf(post: Pick<Post, 'status' | 'frame' | 'look'>, settings: Settings): Look {
  const color = post.frame?.color ?? settings.padColor
  if (['publishing', 'posted', 'unclear'].includes(post.status)) return post.look ?? { border: 0, color, trim: false }
  const border = post.frame?.border ?? settings.border
  return { border, color, trim: settings.trim ?? (border > 0 || settings.border > 0) }
}

/** The part of the picture to use: all of it, or what lies inside a frame it came with. */
export const innerOf = (photo: Pick<Photo, 'inner'> | undefined, trim: boolean): Inner | undefined => (trim && photo?.inner) || undefined

export function bareSize(photo: Pick<Photo, 'w' | 'h' | 'inner'>, trim: boolean): { w: number; h: number } {
  const inner = innerOf(photo, trim)
  return inner ? { w: photo.w * inner.w, h: photo.h * inner.h } : { w: photo.w, h: photo.h }
}

/** The slide's shape once an even frame is added around a photo of shape `ratio`. */
export function framedRatio(ratio: number, border: number): number {
  const p = border / 100
  const r = ratio >= 1 ? ratio * (1 - 2 * p) + 2 * p : 1 / ((1 / ratio) * (1 - 2 * p) + 2 * p)
  return Math.min(Math.max(r, MIN_RATIO), MAX_RATIO)
}

/** The frame as a share of the slide's width and of its height. */
export function borderShare(ratio: number, border: number): { x: number; y: number } {
  const short = Math.min(1, 1 / ratio) * (border / 100)
  return { x: short, y: short * ratio }
}

/** Where everything goes on a finished slide: the canvas, the part of the photo used, and its place. */
export function placeSlide(w: number, h: number, ratio: number, border: number, fill: boolean, focus = { x: 0.5, y: 0.5 }, maxWidth = 1440) {
  if (!border) {
    if (fill) { const f = cropSize(w, h, ratio, focus, maxWidth); return { cw: f.cw, ch: f.ch, sx: f.sx, sy: f.sy, sw: f.sw, sh: f.sh, dx: 0, dy: 0, dw: f.cw, dh: f.ch } }
    const s = slideSize(w, h, Math.min(Math.max(ratio, MIN_RATIO), MAX_RATIO), maxWidth)
    return { cw: s.cw, ch: s.ch, sx: 0, sy: 0, sw: w, sh: h, dx: Math.floor((s.cw - s.iw) / 2), dy: Math.floor((s.ch - s.ih) / 2), dw: s.iw, dh: s.ih }
  }
  const share = borderShare(ratio, border)
  // Never draw the photo larger than it is.
  const byWidth = w / (1 - 2 * share.x)
  const byHeight = (h * ratio) / (1 - 2 * share.y)
  const cw = Math.max(1, Math.min(maxWidth, Math.round(fill ? Math.min(byWidth, byHeight) : Math.max(byWidth, byHeight))))
  let ch = Math.max(1, Math.round(cw / ratio))
  while (cw / ch < MIN_RATIO) ch--
  while (cw / ch > MAX_RATIO) ch++
  const b = Math.round((Math.min(cw, ch) * border) / 100)
  const [bw, bh] = [Math.max(1, cw - 2 * b), Math.max(1, ch - 2 * b)]
  if (fill) {
    const wide = w / h > bw / bh
    const [sw, sh] = [wide ? (h * bw) / bh : w, wide ? h : (w * bh) / bw]
    return { cw, ch, sx: (w - sw) * focus.x, sy: (h - sh) * focus.y, sw, sh, dx: b, dy: b, dw: bw, dh: bh }
  }
  const scale = Math.min(bw / w, bh / h)
  // A pixel of rounding would show as an uneven frame, so a photo that nearly fits, fits.
  const near = (a: number, box: number) => { const n = Math.round(a); return box - n <= 2 ? box : Math.max(1, n) }
  const [dw, dh] = [near(w * scale, bw), near(h * scale, bh)]
  return { cw, ch, sx: 0, sy: 0, sw: w, sh: h, dx: Math.floor((cw - dw) / 2), dy: Math.floor((ch - dh) / 2), dw, dh }
}

const NEAR = 28

/** Finds a plain white or black frame that is part of the picture itself. Careful on purpose: a dark
 *  sky or a white wall must stay, so it wants opposite sides, and a clear edge where the photo starts. */
export function findFrame(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Inner | null {
  const corner = [rgba[0], rgba[1], rgba[2]]
  if (Math.min(...corner) < 239 && Math.max(...corner) > 16) return null
  const base = corner[0] > 127 ? 255 : 0
  const other = (x: number, y: number) => { const i = (y * w + x) * 4; return Math.abs(rgba[i] - base) > NEAR || Math.abs(rgba[i + 1] - base) > NEAR || Math.abs(rgba[i + 2] - base) > NEAR }
  /** The share of a line that is not the frame's colour. */
  const row = (y: number, x0: number, x1: number) => { let n = 0; for (let x = x0; x < x1; x++) if (other(x, y)) n++; return n / (x1 - x0) }
  const column = (x: number, y0: number, y1: number) => { let n = 0; for (let y = y0; y < y1; y++) if (other(x, y)) n++; return n / (y1 - y0) }
  const PLAIN = 0.003
  let [top, bottom, left, right] = [0, h, 0, w]
  while (top < h && row(top, 0, w) <= PLAIN) top++
  if (top === h) return null
  while (bottom > top + 1 && row(bottom - 1, 0, w) <= PLAIN) bottom--
  while (left < w - 1 && column(left, top, bottom) <= PLAIN) left++
  while (right > left + 1 && column(right - 1, top, bottom) <= PLAIN) right--
  if (right - left < w * 0.2 || bottom - top < h * 0.2) return null
  const pair = (a: number, b: number, size: number, edge: (from: 'a' | 'b') => number) => {
    if (Math.min(a, b) < Math.max(3, size * 0.004)) return false
    const sharp = [edge('a'), edge('b')].filter((share) => share >= 0.5).length
    return sharp === 2 || (sharp === 1 && Math.abs(a - b) <= Math.max(2, size * 0.004))
  }
  const IN = 4
  const upright = pair(top, h - bottom, h, (s) => row(s === 'a' ? Math.min(top + IN, bottom - 1) : Math.max(bottom - 1 - IN, top), left, right))
  const sideways = pair(left, w - right, w, (s) => column(s === 'a' ? Math.min(left + IN, right - 1) : Math.max(right - 1 - IN, left), top, bottom))
  if (!upright && !sideways) return null
  // Two more lines, so no soft edge of the old frame stays behind.
  const [t, b] = upright ? [top + 2, bottom - 2] : [0, h]
  const [l, r] = sideways ? [left + 2, right - 2] : [0, w]
  const part = (v: number) => Math.round(v * 1e5) / 1e5
  return { x: part(l / w), y: part(t / h), w: part((r - l) / w), h: part((b - t) / h) }
}

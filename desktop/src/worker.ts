/** Runs in a hidden window. Turns picture bytes into fingerprints, copies and slides. */
import { cropSize, MAX_RATIO, MIN_RATIO, slideSize } from '../shared/rules'

declare const picture: { onJob: (f: (id: number, job: string, args: any) => void) => void; done: (id: number, error: string | null, result?: unknown) => void }

const MAX_BYTES = 4_000_000

/** Decoding applies the camera's rotation and converts the colours to sRGB. */
const open = (data: Uint8Array) => createImageBitmap(new Blob([data as BlobPart]), { imageOrientation: 'from-image' })

function canvas(w: number, h: number, fill = '#ffffff') {
  const c = new OffscreenCanvas(w, h)
  const g = c.getContext('2d', { colorSpace: 'srgb', willReadFrequently: false })!
  g.imageSmoothingQuality = 'high'
  g.fillStyle = fill
  g.fillRect(0, 0, w, h)
  return { c, g }
}

/** Shrinking in halves first keeps fine detail clean when the original is much larger. */
function shrink(src: ImageBitmap, w: number, h: number): CanvasImageSource {
  let from: ImageBitmap | OffscreenCanvas = src
  while (from.width / 2 >= w && from.height / 2 >= h) {
    const { c, g } = canvas(Math.round(from.width / 2), Math.round(from.height / 2))
    g.drawImage(from, 0, 0, c.width, c.height)
    from = c
  }
  return from
}

async function jpeg(c: OffscreenCanvas, quality: number): Promise<Uint8Array> {
  for (let q = quality; ; q -= 0.06) {
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: q })
    if (blob.size <= MAX_BYTES || q < 0.55) return new Uint8Array(await blob.arrayBuffer())
  }
}

function fitted(img: ImageBitmap, maxW: number, maxH: number) {
  const scale = Math.min(1, maxW / img.width, maxH / img.height)
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const { c, g } = canvas(w, h)
  g.drawImage(shrink(img, w, h), 0, 0, w, h)
  return c
}

/** The same fingerprint as the autopilot's library, step for step: frame trimmed, greys shrunk to
 *  17x16 with the same Lanczos filter, then one bit for each neighbouring pair. */
export function fingerprint(img: ImageBitmap): string {
  const scale = Math.min(1, 1440 / img.width, 1800 / img.height)
  const w = Math.max(17, Math.round(img.width * scale))
  const h = Math.max(16, Math.round(img.height * scale))
  const { g } = canvas(w, h)
  g.drawImage(shrink(img, w, h), 0, 0, w, h)
  const rgb = g.getImageData(0, 0, w, h).data
  const grey = new Uint8Array(w * h)
  for (let i = 0; i < grey.length; i++) grey[i] = (rgb[i * 4] * 19595 + rgb[i * 4 + 1] * 38470 + rgb[i * 4 + 2] * 7471 + 0x8000) >> 16
  let [top, bottom, left, right] = [0, h, 0, w]
  const frame = grey[0]
  if (frame <= 20 || frame >= 235) {
    const plain = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (Math.abs(grey[y * w + x] - frame) > 24) return false
      return true
    }
    while (top < bottom - 1 && plain(0, top, w, top + 1)) top++
    while (bottom > top + 1 && plain(0, bottom - 1, w, bottom)) bottom--
    while (left < right - 1 && plain(left, top, left + 1, bottom)) left++
    while (right > left + 1 && plain(right - 1, top, right, bottom)) right--
  }
  const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
  const lanczos = (size: number, n: number) => Array.from({ length: n }, (_, i) => {
    const step = size / n
    const stretch = Math.max(1, step)
    const mid = (i + 0.5) * step
    const from = Math.max(0, Math.trunc(mid - 3 * stretch + 0.5))
    const to = Math.min(size, Math.trunc(mid + 3 * stretch + 0.5))
    const k = Array.from({ length: to - from }, (_, j) => { const x = (from + j + 0.5 - mid) / stretch; return Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0 })
    const sum = k.reduce((a, b) => a + b, 0)
    return { from, k: k.map((v) => v / sum) }
  })
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)))
  const columns = lanczos(right - left, 17)
  const narrow = Array.from({ length: bottom - top }, (_, y) => columns.map(({ from, k }) => {
    const at = (top + y) * w + left + from
    let v = 0
    for (let j = 0; j < k.length; j++) v += grey[at + j] * k[j]
    return byte(v)
  }))
  let bits = ''
  for (const { from, k } of lanczos(bottom - top, 16)) {
    const row = Array.from({ length: 17 }, (_, x) => byte(k.reduce((v, kj, j) => v + narrow[from + j][x] * kj, 0)))
    for (let i = 0; i < 16; i++) bits += row[i] < row[i + 1] ? '1' : '0'
  }
  return bits.match(/.{4}/g)!.map((b) => parseInt(b, 2).toString(16)).join('')
}

const jobs: Record<string, (a: any) => Promise<unknown>> = {
  async look({ data }) {
    const img = await open(data)
    const { width: w, height: h } = img
    const result = { id: fingerprint(img), w, h, thumb: await jpeg(fitted(img, 720, 900), 0.84) }
    img.close()
    return result
  },
  async copy({ data, width = 2160, height = 2700 }) {
    const img = await open(data)
    const result = { copy: await jpeg(fitted(img, width, height), 0.95), thumb: await jpeg(fitted(img, 720, 900), 0.84) }
    img.close()
    return result
  },
  async slide({ data, ratio, padColor, fill, focus }) {
    const img = await open(data)
    if (fill) {
      const f = cropSize(img.width, img.height, ratio, focus)
      const whole = shrink(img, Math.ceil((img.width * f.cw) / f.sw), Math.ceil((img.height * f.ch) / f.sh))
      const k = (whole as { width: number }).width / img.width
      const { c, g } = canvas(f.cw, f.ch)
      g.drawImage(whole, f.sx * k, f.sy * k, f.sw * k, f.sh * k, 0, 0, f.cw, f.ch)
      img.close()
      return jpeg(c, 0.92)
    }
    const s = slideSize(img.width, img.height, Math.min(Math.max(ratio, MIN_RATIO), MAX_RATIO))
    const { c, g } = canvas(s.cw, s.ch, padColor)
    g.drawImage(shrink(img, s.iw, s.ih), Math.floor((s.cw - s.iw) / 2), Math.floor((s.ch - s.ih) / 2), s.iw, s.ih)
    img.close()
    return jpeg(c, 0.92)
  },
}

picture.onJob(async (id, job, args) => {
  try { picture.done(id, null, await jobs[job](args)) } catch (e) { picture.done(id, e instanceof Error ? e.message : String(e)) }
})

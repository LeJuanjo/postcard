/** Picture files: reading the owner's originals (never changing them), copies, thumbnails, slides.
 *  The drawing itself happens in a hidden window, because a browser canvas handles rotation and
 *  colour profiles on both Mac and Windows without extra libraries. */
import { BrowserWindow, ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { Inner } from '../shared/types'
import { writeSafely } from './store'

export interface Seen { id: string; w: number; h: number; thumb: Uint8Array }

export class Pictures {
  private window: BrowserWindow | null = null
  private opening: Promise<BrowserWindow> | null = null
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  private n = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(readonly dir: string, private preload: string) {
    for (const sub of ['photos', 'thumbs']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
    ipcMain.on('picture-done', (event, id: number, error: string | null, result: unknown) => {
      if (event.sender !== this.window?.webContents) return
      const job = this.waiting.get(id)
      this.waiting.delete(id)
      if (error) job?.no(new Error(error))
      else job?.ok(result)
    })
  }

  private open(): Promise<BrowserWindow> {
    return (this.opening ??= (async () => {
      const w = new BrowserWindow({ show: false, webPreferences: { preload: this.preload, sandbox: true, backgroundThrottling: false } })
      this.window = w
      const gone = () => {
        this.window = null
        this.opening = null
        for (const job of this.waiting.values()) job.no(new Error('The picture could not be processed.'))
        this.waiting.clear()
      }
      w.webContents.on('render-process-gone', () => { gone(); w.destroy() })
      w.on('closed', gone)
      await w.loadURL('app://ui/worker.html')
      return w
    })())
  }

  /** One picture at a time keeps memory low with large originals. */
  private run<T>(job: string, args: object): Promise<T> {
    const next = this.queue.then(async () => {
      const w = await this.open()
      const id = ++this.n
      return new Promise<T>((ok, no) => {
        const limit = setTimeout(() => { this.waiting.delete(id); no(new Error('The picture took too long.')) }, 60_000)
        const end = <A>(f: (a: A) => void) => (a: A) => { clearTimeout(limit); f(a) }
        this.waiting.set(id, { ok: end(ok), no: end(no) })
        w.webContents.send('picture', id, job, args)
      })
    })
    this.queue = next.catch(() => {})
    return next
  }

  copyPath(id: string): string { return path.join(this.dir, 'photos', `${id}.jpg`) }
  thumbPath(id: string): string { return path.join(this.dir, 'thumbs', `${id}.jpg`) }
  hasCopy(id: string): boolean { return fs.existsSync(this.copyPath(id)) }

  async look(data: Uint8Array): Promise<Seen> { return this.run<Seen>('look', { data }) }

  keepThumb(seen: Seen): void { if (!fs.existsSync(this.thumbPath(seen.id))) writeSafely(this.thumbPath(seen.id), seen.thumb) }

  /** Keep a copy somewhat larger than Instagram shows (2160 wide), so a tighter crop stays sharp. */
  async keepCopy(id: string, data: Uint8Array): Promise<void> {
    const out = await this.run<{ copy: Uint8Array; thumb: Uint8Array }>('copy', { data })
    writeSafely(this.copyPath(id), out.copy)
    writeSafely(this.thumbPath(id), out.thumb)
  }

  /** The version that goes online for the other computer: 1440 wide, to spare the free storage. */
  async forSharing(id: string): Promise<Uint8Array> {
    return (await this.run<{ copy: Uint8Array }>('copy', { data: await fs.promises.readFile(this.copyPath(id)), width: 1440, height: 1800 })).copy
  }

  /** Looks for a white or black frame that is part of the kept copy. The copy itself never changes. */
  async inner(id: string): Promise<Inner | null> { return this.run<Inner | null>('inner', { data: await fs.promises.readFile(this.copyPath(id)) }) }

  async slide(id: string, how: { ratio: number; color: string; border: number; fill: boolean; focus?: { x: number; y: number }; inner?: Inner }): Promise<Uint8Array> {
    return this.run<Uint8Array>('slide', { data: await fs.promises.readFile(this.copyPath(id)), ...how })
  }
}

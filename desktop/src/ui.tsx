import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { postTitle, waitsForText } from '../shared/rules'
import { borderShare, MAX_BORDER, USUAL_BORDER } from '../shared/frames'
import type { Inner, Post } from '../shared/types'

const PATHS: Record<string, ReactNode> = {
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  inbox: <><path d="M4 13.5 6.4 5.6A1.5 1.5 0 0 1 7.8 4.5h8.4a1.5 1.5 0 0 1 1.4 1.1L20 13.5v4.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z" /><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20" /></>,
  grid: <><rect x="4" y="4" width="4.6" height="6.4" /><rect x="9.7" y="4" width="4.6" height="6.4" /><rect x="15.4" y="4" width="4.6" height="6.4" /><rect x="4" y="13.6" width="4.6" height="6.4" /><rect x="9.7" y="13.6" width="4.6" height="6.4" /><rect x="15.4" y="13.6" width="4.6" height="6.4" /></>,
  library: <><rect x="3.5" y="7.5" width="13" height="13" rx="1.5" /><path d="M7.5 7.5V5A1.5 1.5 0 0 1 9 3.5h10A1.5 1.5 0 0 1 20.5 5v10a1.5 1.5 0 0 1-1.5 1.5h-2.5M4 17l3.5-3.5 3 3 2-2 4 4" /></>,
  settings: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>,
  setup: <><path d="M4 6.5 5.500 8 8 5M4 12.500 5.500 14 8 11M4 18.500 5.500 20 8 17" /><path d="M11.500 6.500H20M11.500 12.500H20M11.500 18.500H20" /></>,
  moon: <path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  left: <path d="m14.5 5-7 7 7 7" />,
  right: <path d="m9.5 5 7 7-7 7" />,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.2" /></>,
  alert: <><path d="M12 4 21 19.5H3z" /><path d="M12 10v4.5M12 17v.2" /></>,
  repeat: <><path d="M5 11V9.5A2.5 2.5 0 0 1 7.5 7H18l-3-3M19 13v1.5a2.5 2.5 0 0 1-2.5 2.5H6l3 3" /></>,
  stack: <><rect x="7.5" y="3.5" width="13" height="13" rx="1.5" /><path d="M16.5 20.5H5A1.5 1.5 0 0 1 3.5 19V7.5" /></>,
  expand: <path d="M14 4h6v6M20 4l-6.500 6.500M10 20H4v-6M4 20l6.500-6.500" />,
  folder: <path d="M3.500 18V6.500A1.500 1.500 0 0 1 5 5h4.200l2 2.500H19A1.500 1.500 0 0 1 20.500 9v9a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 18z" />,
  results: <path d="M4 20.500h16M6.500 17v-5M12 17V5M17.500 17V9" />,
  link: <path d="M13.5 5H19v5.5M19 5l-8.5 8.5M17 14.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.500 18V8.5A1.5 1.5 0 0 1 6 7h3.5" />,
}
export const Icon = ({ name, size = 18 }: { name: keyof typeof PATHS | string; size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
)

export function Thumb({ id, here, alt = '' }: { id?: string; here: Set<string> | null; alt?: string }) {
  if (!id || (here && !here.has(id))) return <span className="thumb missing" title="This photo has not arrived on this computer yet" />
  return <img className="thumb" src={`photo://thumb/${id}`} alt={alt} loading="lazy" draggable={false} />
}

/** Where the photo sits on its slide, inside the frame. */
export function photoBox(ratio: number, border: number): CSSProperties {
  const { x, y } = borderShare(ratio, border)
  const pc = (v: number) => `${v * 100}%`
  return { left: pc(x), top: pc(y), width: pc(1 - 2 * x), height: pc(1 - 2 * y) }
}

/** Shows only what lies inside a frame that is already part of the picture. */
export const withoutFrame = (inner?: Inner): CSSProperties => (inner ? { objectViewBox: `inset(${[inner.y, 1 - inner.x - inner.w, 1 - inner.y - inner.h, inner.x].map((v) => `${Math.max(0, v) * 100}%`).join(' ')})` } as CSSProperties : {})

/** No frame or a frame, how thick, and in which colour. */
export function FrameChoice({ border, color, set }: { border: number; color: string; set: (v: { border?: number; color?: string }) => void }) {
  const [now, setNow] = useState(border)
  const [from, setFrom] = useState(border)
  const last = useRef(border || USUAL_BORDER)
  if (from !== border) { setFrom(border); setNow(border) }
  if (border) last.current = border
  const done = () => { if (now !== border) set({ border: now }) }
  const c = color.toLowerCase()
  return (
    <div className="frame-choice" role="group" aria-label="Frame">
      <div className="segments"><button type="button" aria-pressed={!border} onClick={() => set({ border: 0 })}>No frame</button><button type="button" aria-pressed={border > 0} onClick={() => { if (!border) set({ border: last.current }) }}>Frame</button></div>
      {border > 0 && <label className="thickness"><input type="range" aria-label="Thickness" min={0.5} max={MAX_BORDER} step={0.5} value={now} onChange={(e) => setNow(Number(e.target.value))} onPointerUp={done} onKeyUp={done} onBlur={done} /><output>{now}%</output></label>}
      <div className="swatches">
        {['#ffffff', '#000000'].map((x) => <button type="button" key={x} style={{ background: x }} aria-label={x === '#ffffff' ? 'White' : 'Black'} title={x === '#ffffff' ? 'White' : 'Black'} aria-pressed={c === x} onClick={() => set({ color: x })} />)}
        <label className="swatch-own" title="Another colour"><input type="color" aria-label="Another colour" value={color} onChange={(e) => set({ color: e.target.value })} /></label>
      </div>
    </div>
  )
}

export const STATUS: Record<string, string> = { draft: 'Draft', approved: 'Approved', reserve: 'Ready remix', publishing: 'Posting', posted: 'Posted', failed: 'Not posted', unclear: 'Check this' }

export function StatusTag({ post }: { post: Post }) {
  const late = waitsForText(post) && (post.status === 'draft' || post.status === 'approved')
  return (
    <span className="tags">
      <span className={`tag is-${post.status}`}>{post.suggested && post.status === 'draft' ? 'Suggestion' : STATUS[post.status]}</span>
      {late && <span className="tag night"><Icon name="moon" size={12} />Caption tonight</span>}
    </span>
  )
}

export const label = (post: Post) => postTitle(post).replace(/^\[repost\]\s*/i, '')

/** Open dialogs, the topmost last. Everything outside it is out of reach, so messages move inside. */
let dialogs: HTMLDialogElement[] = []
const dialogListeners = new Set<() => void>()
const setDialogs = (next: HTMLDialogElement[]) => { dialogs = next; dialogListeners.forEach((f) => f()) }
export const useTopDialog = () => useSyncExternalStore((f) => { dialogListeners.add(f); return () => dialogListeners.delete(f) }, () => dialogs.at(-1) ?? null)
function useModal(ref: RefObject<HTMLDialogElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current!
    if (!el.open) el.showModal()
    setDialogs([...dialogs, el])
    return () => setDialogs(dialogs.filter((d) => d !== el))
  }, [])
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useModal(ref)
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose() }} aria-label={title}>
      <div className="dialog-body"><h2>{title}</h2>{children}</div>
    </dialog>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2><div>{children}</div></div>
}

export interface Look { id: string; name?: string; note?: string; from: 'original' | 'copy' }

/** One photo as large as the window allows. A click zooms to its own pixels, to judge the sharpness. */
export function Preview({ list, start, close, action }: { list: Look[]; start: string; close: (last: string) => void; action?: { label: (id: string) => string; run: (id: string) => void } }) {
  const [id, setId] = useState(start)
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null)
  const [ready, setReady] = useState<{ id: string; width: number }>({ id: '', width: 0 })
  const ref = useRef<HTMLDialogElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const pull = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const at = Math.max(0, list.findIndex((p) => p.id === id))
  const photo = list[at]
  const go = (to: number) => { if (list[to]) { setZoom(null); setId(list[to].id) } }
  useModal(ref)
  useEffect(() => { ref.current?.focus() }, [])
  useLayoutEffect(() => {
    const el = pane.current
    if (el && zoom) el.scrollTo(zoom.x * el.scrollWidth - el.clientWidth / 2, zoom.y * el.scrollHeight - el.clientHeight / 2)
  }, [zoom])
  if (!photo) return null
  const key = (e: KeyboardEvent) => {
    const act: Record<string, () => void> = { ArrowRight: () => go(at + 1), ArrowLeft: () => go(at - 1), ' ': () => close(photo.id), z: () => setZoom(zoom ? null : { x: 0.5, y: 0.5 }), Enter: () => action?.run(photo.id) }
    if (!act[e.key] || (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'BUTTON')) return
    e.preventDefault()
    act[e.key]()
  }
  return (
    <dialog className="look" ref={ref} tabIndex={-1} aria-label={photo.name ?? 'Photo'} onKeyDown={key} onClose={() => close(photo.id)}>
      <header><b>{photo.name}</b><span>{photo.note}</span><span className="spacer" />
        {list.length > 1 && <span className="tabular">{at + 1} of {list.length}</span>}
        <button aria-pressed={!!zoom} onClick={() => setZoom(zoom ? null : { x: 0.5, y: 0.5 })}>{zoom ? 'Fit to window' : 'Zoom in'}</button>
        {action && <button className="primary" onClick={() => action.run(photo.id)}>{action.label(photo.id)}</button>}
        <button className="square" aria-label="Close preview" onClick={() => close(photo.id)}><Icon name="close" /></button></header>
      <div ref={pane} className={zoom ? 'pane zoomed' : 'pane'}
        onPointerDown={(e) => { pull.current = { x: e.clientX, y: e.clientY, moved: false }; if (zoom) e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={(e) => { const p = pull.current; if (!p || !zoom) return; const [dx, dy] = [e.clientX - p.x, e.clientY - p.y]; if (p.moved || Math.hypot(dx, dy) > 4) { e.currentTarget.scrollBy(-dx, -dy); pull.current = { x: e.clientX, y: e.clientY, moved: true } } }}
        onPointerUp={(e) => {
          const moved = pull.current?.moved
          pull.current = null
          if (moved) return
          if (zoom) { setZoom(null); return }
          const box = e.currentTarget.querySelector('img')!.getBoundingClientRect()
          const [x, y] = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height]
          if (x >= 0 && x <= 1 && y >= 0 && y <= 1) setZoom({ x, y })
          else close(photo.id)
        }}>
        <img key={photo.id} className={ready.id === photo.id ? '' : 'loading-photo'} src={`photo://${photo.from}/${photo.id}`} alt={photo.name ?? ''} draggable={false} style={zoom && ready.id === photo.id ? { width: ready.width } : undefined}
          onLoad={(e) => setReady({ id: photo.id, width: Math.max(e.currentTarget.naturalWidth / devicePixelRatio, e.currentTarget.width * 1.6) })} />
      </div>
      {!zoom && at > 0 && <button className="turn prev" aria-label="Previous photo" onClick={() => go(at - 1)}><Icon name="left" /></button>}
      {!zoom && at < list.length - 1 && <button className="turn next" aria-label="Next photo" onClick={() => go(at + 1)}><Icon name="right" /></button>}
    </dialog>
  )
}

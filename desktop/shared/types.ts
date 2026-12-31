export type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
export type Kind = 'post' | 'photo' | 'settings' | 'skip'
export type Status = 'draft' | 'approved' | 'reserve' | 'publishing' | 'posted' | 'failed' | 'unclear'
export type TextField = 'caption' | 'hashtags' | 'threadsText'

export interface Doc { id: string; updatedAt: string; deleted?: boolean }

export type Shape = 'auto' | '4:5' | '1:1' | '3:2'
/** How the photos sit in their slides. `border` is the frame's thickness in percent; without it the
 *  one from Settings counts. `focus` says which part stays when a photo fills the frame. */
export interface Frame { shape: Shape; fill: boolean; color?: string; border?: number; focus: Record<string, { x: number; y: number }> }
/** A part of a picture, as shares of its width and height. */
export interface Inner { x: number; y: number; w: number; h: number }

export interface Post extends Doc {
  origin: 'new' | 'remix' | 'repost'
  status: Status
  photoIds: string[]
  caption: string
  hashtags: string[]
  threadsText: string
  alts: Record<string, string>
  frame?: Frame
  /** Fields the owner wrote. The nightly captions never touch these. */
  typed: TextField[]
  /** Fields the nightly captions have filled at least once. */
  captioned?: boolean
  place: string
  /** 'YYYY-MM-DDTHH:MM' on the clock of the account's time zone, or null when not scheduled. */
  scheduledAt: string | null
  /** Addresses of the prepared slides, once uploaded. */
  images: string[]
  /** The frame the slides were made with, so a post keeps its look after it went out. */
  look?: { border: number; color: string; trim: boolean }
  createdAt: string
  suggested?: boolean
  error?: string | null
  attempts?: number
  attemptedAt?: string | null
  postedAt?: string
  permalink?: string
  mediaId?: string
  originalLink?: string
  threads?: { status?: string; permalink?: string; error?: string }
}

export interface Use { date: string; kind: 'original' | 'repost' | 'remix'; post: string }

export interface Photo extends Doc {
  w: number
  h: number
  source: 'inbox' | 'feed' | 'autopilot'
  subjects: string[]
  place: string
  firstPosted: string | null
  sourceMediaId: string | null
  uses: Use[]
  likes?: number
  /** What the photo shows, for people who can’t see it. New posts start with it. */
  alt?: string
  /** Its place in the Instagram post it came from, counted from 0. */
  sourceIndex?: number
  /** Address of the online copy, so the other computer can fetch it. */
  url: string | null
  dismissed?: boolean
  /** What lies inside a white or black frame that is part of the picture. Null: it has none. */
  inner?: Inner | null
}

export interface Settings extends Doc {
  timezone: string
  slots: { day: Day; time: string }[]
  maxPerDay: number
  publishing: 'test' | 'live'
  fallback: { enabled: boolean; minAgeDays: number; maxPerPhoto: number; minDaysBetween: number }
  threads: { enabled: boolean; topicTag: string }
  captions: { language: string; style: string; hashtags: number; threadsStyle: string }
  padColor: string
  /** Thickness of the frame around every photo, in percent. 0 is no frame. */
  border: number
  /** Whether a frame that is already in a picture is left out. Unset: only when the app adds its own. */
  trim?: boolean
  hashtagSets: { name: string; tags: string[] }[]
}

export interface Skip extends Doc {}

/** A photo found in the export folder of this computer. */
export interface InboxPhoto {
  id: string
  /** The watched folder it was found in. */
  root: string
  path: string
  name: string
  folder: string
  exportedAt: number
  w: number
  h: number
  /** The same picture, already known under another export. */
  seenAs?: string
}

/** A folder this computer watches for new photos. `days` hides older exports; 0 shows everything. */
export interface InboxFolder { path: string; days: number }
export interface InboxFolderState extends InboxFolder { name: string; found: number; older: number; problem: string | null }

export interface ResultPost { id: string; date: string; permalink: string | null; title: string; likes: number; comments: number; photoId?: string; subjects: string[] }
export interface Results { at: string; posts: ResultPost[] }
export type Theme = 'system' | 'light' | 'dark'

/** `missing`: never connected, a step still to do. `temporary`: trouble that usually passes by itself. */
export interface Account { connected: boolean; username?: string; error?: string; missing?: boolean; temporary?: boolean }

export interface CloudStatus {
  /** 'test' is what the app calls "Posting is off". */
  publishing: 'test' | 'live'
  instagram: Account
  threads: Account
  /** This online half also has a Threads app ID and secret, so signing in through the browser works too. */
  threadsLogin?: boolean
  photos: { connected: boolean; error?: string }
  /** When the online half last looked for posts to publish. */
  lastRun?: string | null
  /** How new its code is; see CLOUD_CODE. */
  code?: number
  log: { at: string; message: string }[]
}

/** Nights that passed with work waiting for the captions. */
export interface Wait { began: string; night: string; minutes: number; missed: number }

export interface Alert {
  id: string
  title: string
  text: string
  /** Also worth a system notification. */
  serious?: boolean
  canHide?: boolean
  action: 'settings' | 'setup' | 'instagram' | 'threads' | 'post' | 'update'
  label: string
  post?: string
}

/** A newer version of this app, and how far its installation is. `done` goes from 0 to 1. */
export interface Update { version: string; name: string; notes: string; phase: 'available' | 'downloading' | 'installing' | 'failed'; done: number; error?: string }

export interface AppState {
  alerts: Alert[]
  update: Update | null
  /** When GitHub last told what the newest version is. */
  updateChecked: string | null
  version: string
  platform: string
  ready: boolean
  posts: Post[]
  photos: Photo[]
  settings: Settings
  skips: string[]
  inbox: InboxPhoto[]
  inboxFolders: InboxFolderState[]
  inboxUnsupported: number
  inboxBusy: number
  suggestedFolders: string[]
  /** This owner used the autopilot before. */
  autopilot: boolean
  onlineFolder: string
  captionsFolder: string
  captionsLastRun: string | null
  connected: boolean
  /** There is a key to show: the one in use, or the one made for a new online half. */
  hasKey: boolean
  cloudUrl: string
  sync: { state: 'off' | 'busy' | 'ok' | 'error'; at?: string; error?: string }
  uploading: string[]
  cloud: CloudStatus | null
  importing: { done: number; total: number } | null
  launchAtLogin: boolean
  theme: Theme
  welcomed: boolean
  /** Photos of which a picture is available on this computer. */
  here: string[]
}

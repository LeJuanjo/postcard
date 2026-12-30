import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CLOUD_DIR = path.resolve(import.meta.dirname, '../../cloud')
const PG = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:5433/postgres'
export const WORLD = 'http://127.0.0.1:9100'
export const CLOUD = 'http://127.0.0.1:9200'

export const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `organizer-${name}-`))
export const drawPhotos = (dir: string, count: number, seed = 1) => execFileSync('python3', [path.join(import.meta.dirname, 'photos.py'), dir, String(count), String(seed)])

export async function startServices(): Promise<() => void> {
  if (process.env.APP_ONLY) return () => {} // checking the installed app itself, without the online half
  const env = { ...process.env, DATABASE_URL: PG, no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1' }
  const run = (args: string[]) => {
    const p = spawn('python3', args, { cwd: CLOUD_DIR, env, stdio: ['ignore', 'pipe', 'inherit'] })
    return new Promise<ChildProcess>((ok, no) => { p.stdout!.once('data', () => ok(p)); p.once('exit', () => no(new Error(`${args.join(' ')} stopped`))) })
  }
  execFileSync('python3', ['-c', `import psycopg,sys;c=psycopg.connect(sys.argv[1],autocommit=True);c.execute("drop table if exists organizer_docs, organizer_leases, organizer_log, organizer_values")`, PG])
  const world = await run(['-m', 'tests.fake_world', '9100'])
  const cloud = await run(['-m', 'tests.dev_server', '9200', '9100'])
  return () => { cloud.kill(); world.kill() }
}

/** Runs the files the app wrote for Vercel, with the keys it made, as Vercel would. */
export async function serveOnline(dir: string): Promise<ChildProcess> {
  const keys = Object.fromEntries(fs.readFileSync(path.join(dir, 'keys.env'), 'utf8').trim().split('\n').map((l) => l.split('=')))
  const db = 'import os,psycopg;c=psycopg.connect(os.environ["DATABASE_URL"],autocommit=True);c.execute("drop table if exists organizer_docs, organizer_leases, organizer_log, organizer_values");'
  const code = `${db}from http.server import ThreadingHTTPServer;from api.index import handler;s=ThreadingHTTPServer(("127.0.0.1",9300),handler);print("up",flush=True);s.serve_forever()`
  const p = spawn('python3', ['-B', '-c', code], { cwd: dir, env: { ...process.env, ...keys, DATABASE_URL: PG, BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_store_x', ORGANIZER_BLOB_API: `${WORLD}/blob`, ORGANIZER_GRAPH_HOST: WORLD, ORGANIZER_INSTAGRAM_HOST: WORLD, ORGANIZER_THREADS_HOST: WORLD }, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ok, no) => { p.stdout!.once('data', () => ok()); p.once('exit', () => no(new Error('the online half stopped'))) })
  return p
}

export async function launch(o: { data: string; captions: string; folder: string }): Promise<{ app: ElectronApplication; page: Page }> {
  const installed = process.env.ORGANIZER_APP
  const app = await _electron.launch({
    executablePath: installed || undefined,
    args: [...(installed ? [] : [path.resolve(import.meta.dirname, '..')]), '--no-sandbox', '--password-store=basic', '--no-proxy-server', '--force-device-scale-factor=2'],
    env: { ...process.env as Record<string, string>, ORGANIZER_TEST: '1', ORGANIZER_DATA: o.data, ORGANIZER_CAPTIONS: o.captions, ORGANIZER_ONLINE: `${o.data}-online`, ORGANIZER_TEST_FOLDER: o.folder },
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  app.context().setDefaultTimeout(8000)
  for (const w of app.windows()) if (w.url().includes('index.html')) return { app, page: w }
  const found = await app.waitForEvent('window', (w) => w.url().includes('index.html')).catch(() => page)
  return { app, page: found }
}

export const world = async (set?: object) => (await fetch(`${WORLD}/world`, { method: 'POST', body: set ? JSON.stringify(set) : '' })).json() as Promise<{ published: any[]; threads: any[]; blobs: string[] }>
export const cron = async () => (await fetch(`${CLOUD}/api/run`, { headers: { authorization: 'Bearer cron-secret' } })).json() as Promise<any>
export const tick = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().forEach((w) => w.emit('focus')) })

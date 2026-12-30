/** The app hears of a new version, and uses only what it can check. */
import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { launch, temp } from './helpers'

test('a new version is announced, downloaded and checked before it is used', async () => {
  test.skip(process.platform !== 'linux', 'update.mjs does a real update on Mac and Windows')
  const good = Buffer.alloc(3_000_000, 7)
  let sent = Buffer.alloc(good.length, 8)
  const name = `Postcard-9.0.0-mac-${process.arch}.dmg`
  const server = createServer((request, response) => {
    if (request.url === '/file') { response.end(sent); return }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ tag_name: 'v9.0.0', body: 'Everything is nicer.', assets: [{ name, size: good.length, digest: `sha256:${createHash('sha256').update(good).digest('hex')}`, browser_download_url: 'http://127.0.0.1:9400/file' }] }))
  })
  await new Promise<void>((ok) => server.listen(9400, '127.0.0.1', ok))
  const other = { data: temp('update'), captions: temp('update-captions'), folder: temp('update-inbox') }
  fs.writeFileSync(path.join(other.data, 'config.json'), JSON.stringify({ welcomed: true, updating: '8.0.0' }))
  process.env.ORGANIZER_UPDATES = 'http://127.0.0.1:9400/latest'
  const second = await launch(other)
  try {
    const p = second.page
    const line = p.locator('.mild', { hasText: 'Version 9.0.0 is ready.' })
    await expect(line).toContainText('Everything is nicer.')
    await p.locator('.side').getByRole('button', { name: 'Settings' }).click()
    await expect(p.getByText('Version 9.0.0 is ready', { exact: true })).toBeVisible()
    if (process.env.SHOT) { await p.getByText('Version 9.0.0 is ready', { exact: true }).scrollIntoViewIfNeeded(); await p.screenshot({ path: process.env.SHOT }) }
    await line.getByRole('button', { name: 'Update and restart' }).click()
    await expect(p.locator('.settings').getByRole('alert')).toContainText('arrived damaged')
    expect(fs.readdirSync(path.join(other.data, 'updates'))).toEqual([])
    sent = good
    await p.locator('.settings').getByRole('button', { name: 'Try again' }).click()
    await expect(p.locator('.settings').getByRole('alert')).toContainText('Mac and Windows only') // checked, and only then used
    expect(fs.readFileSync(path.join(other.data, 'updates', name)).equals(good)).toBe(true)
  } finally { delete process.env.ORGANIZER_UPDATES; await second.app.close(); server.close() }
})

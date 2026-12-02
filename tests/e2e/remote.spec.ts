import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
function silence() {
  const data = Buffer.alloc(44 + 8000 * 2 * 120)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(16000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-remote-ui-'))
  const profile = path.join(root, 'profile')
  const source = path.join(root, 'source')
  await mkdir(profile)
  for (const name of ['Waltz', 'Rumba']) {
    await mkdir(path.join(source, name), { recursive: true })
    for (const file of ['01 First.wav', '02 Second.wav'])
      await writeFile(path.join(source, name, file), silence())
  }
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 100,
      volume: 0,
      width: 1280,
      height: 860,
    }),
  )
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  const pc = await app.firstWindow()
  await expect(
    pc.getByRole('heading', { name: 'CD棚を、ここから。' }),
  ).toBeVisible()
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [folder],
    })) as typeof dialog.showOpenDialog
  }, source)
  await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
  await pc
    .getByRole('dialog', { name: '音源を取り込む', exact: true })
    .getByRole('button', { name: '取り込む', exact: true })
    .click()
  await expect(pc.locator('.album-card')).toHaveCount(2)
  await pc.evaluate(async () => {
    const data = (await window.libraryApi.initialize()).library!
    const entries = data.albums.flatMap((album) =>
      album.tracks.map((track) => ({
        id: crypto.randomUUID(),
        trackId: track.id,
      })),
    )
    await window.libraryApi.savePlaylist(null, { name: 'パーティ用', entries })
    await window.libraryApi.saveQueue(entries.slice(0, 2))
    await window.libraryApi.saveGroup(null, {
      name: '教室用',
      albumIds: data.albums.map((album) => album.id),
    })
  })
  await pc.reload()
  await expect(pc.locator('.album-card')).toHaveCount(2)
  return { root, app, pc }
}
async function showQR(pc: Page) {
  await pc.getByRole('button', { name: 'タブレット接続', exact: true }).click()
  const panel = pc.getByRole('dialog', { name: 'タブレット接続', exact: true })
  await panel
    .getByRole('button', { name: 'QRコードを表示', exact: true })
    .click()
  await expect(
    panel.getByRole('img', { name: 'タブレット接続用QRコード' }),
  ).toBeVisible()
  const url = await panel
    .locator('[data-remote-url]')
    .getAttribute('data-remote-url')
  expect(url).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/#pair=/)
  expect(
    await panel
      .locator('.remote-qr')
      .evaluate((image) => (image as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(200)
  return url!
}
async function tablet(
  app: ElectronApplication,
  url: string,
  partition = 'tablet-tests',
) {
  const next = app.waitForEvent('window')
  await app.evaluate(
    async ({ BrowserWindow }, { url, partition }) => {
      const window = new BrowserWindow({
        width: 820,
        height: 1000,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      await window.loadURL(url)
    },
    { url, partition },
  )
  return next
}
const paused = (pc: Page) =>
  pc.locator('audio').evaluate((audio) => (audio as HTMLAudioElement).paused)
const position = (pc: Page) =>
  pc
    .locator('audio')
    .evaluate((audio) => (audio as HTMLAudioElement).currentTime)

test('phone controls keep their appearance during a slow command and ignore duplicate sends', async () => {
  const { root, app, pc } = await setup()
  let release: (() => void) | undefined
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const remote = await tablet(app, await showQR(pc), 'phone-appearance')
    await remote.setViewportSize({ width: 390, height: 844 })
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    const controls = remote.getByRole('contentinfo', { name: '再生操作' })
    const faster = controls.getByRole('button', {
      name: '速度を5%上げる',
      exact: true,
    })
    const stop = controls.getByRole('button', { name: '停止', exact: true })
    const title = remote.locator('.remote-track-title').first()
    const volume = controls.getByRole('slider', { name: '音量', exact: true })
    const footerBounds = await controls.boundingBox()
    let requests = 0
    const responseGate = new Promise<void>((resolve) => {
      release = resolve
    })
    await remote.route('**/api/command', async (route) => {
      requests++
      await responseGate
      await route.continue()
    })
    await faster.click()
    await expect.poll(() => requests).toBe(1)
    await expect(stop).toBeEnabled()
    await expect(title).toBeEnabled()
    await expect(volume).toBeEnabled()
    for (const control of [faster, stop, title, volume])
      await expect(control).toHaveCSS('opacity', '1')
    expect(await controls.boundingBox()).toEqual(footerBounds)
    await stop.click()
    await faster.click()
    release!()
    await expect(pc.locator('input[aria-label="再生速度（%）"]')).toHaveValue(
      '105',
    )
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(remote.locator('.remote-shell')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    expect(requests).toBe(1)
    await faster.click()
    await expect(pc.locator('input[aria-label="再生速度（%）"]')).toHaveValue(
      '110',
    )
    await remote.screenshot({ path: 'test-results/remote-phone-stable.png' })
  } finally {
    release?.()
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('QR remote operates PC audio, locks PC clicks and shortcuts, reserves tracks, revokes old access and pairs again', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const link = await showQR(pc)
    await pc.screenshot({ path: 'test-results/remote-qr.png' })
    const remote = await tablet(app, link)
    const errors: string[] = []
    remote.on('pageerror', (error) => errors.push(error.message))
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    expect(await remote.evaluate(() => typeof window.libraryApi)).toBe(
      'undefined',
    )
    await expect(remote.locator('audio')).toHaveCount(0)
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await pc.keyboard.press('Space')
    await pc.keyboard.press('Shift+Space')
    await pc.locator('.player .play-button').dispatchEvent('click')
    await expect.poll(() => paused(pc)).toBe(false)
    const controls = remote.getByRole('contentinfo', { name: '再生操作' })
    await controls
      .getByRole('button', { name: '一時停止', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(true)
    const at = await position(pc)
    await controls.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => position(pc)).toBeGreaterThan(at)
    await controls
      .getByRole('button', { name: '速度を5%上げる', exact: true })
      .click()
    await expect(pc.locator('input[aria-label="再生速度（%）"]')).toHaveValue(
      '105',
    )
    await remote.getByRole('button', { name: 'Rumba 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect(pc.locator('.now-playing strong')).toHaveText('02 Second')
    await expect(pc.locator('.now-playing')).toContainText('Rumba')
    await remote
      .getByRole('combobox', { name: '01 Firstの再生予約', exact: true })
      .selectOption('next')
    await expect(remote.locator('.remote-reservation')).toContainText(
      '次に再生：01 First',
    )
    await remote
      .getByRole('button', { name: '予約を解除', exact: true })
      .click()
    await expect(remote.locator('.remote-reservation')).toHaveCount(0)
    await remote.setViewportSize({ width: 390, height: 844 })
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await remote.screenshot({ path: 'test-results/remote-phone.png' })
    await pc.screenshot({ path: 'test-results/remote-locked-pc.png' })
    const oldSource = await pc.locator('audio').getAttribute('src')
    const before = await position(pc)
    const unauthorized = await tablet(app, link, 'other-tablet')
    await expect(
      unauthorized.getByRole('heading', {
        name: '接続が解除されました',
        exact: true,
      }),
    ).toBeVisible()
    await pc
      .locator('.remote-lock-banner')
      .getByRole('button', { name: '接続を解除', exact: true })
      .click()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await expect(
      remote.getByRole('heading', {
        name: '接続が解除されました',
        exact: true,
      }),
    ).toBeVisible()
    await expect(pc.locator('audio')).toHaveAttribute('src', oldSource!)
    await expect.poll(() => paused(pc)).toBe(false)
    expect(await position(pc)).toBeGreaterThanOrEqual(before)
    expect(
      await remote.evaluate(
        async () =>
          (
            await fetch('/api/command', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{"type":"stop"}',
            })
          ).status,
      ),
    ).toBe(401)
    const nextLink = await showQR(pc)
    expect(nextLink).not.toBe(link)
    await remote.goto(nextLink)
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await pc
      .getByRole('dialog', { name: 'タブレット接続', exact: true })
      .getByRole('button', { name: '接続を解除してPCで操作', exact: true })
      .click()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await pc.getByRole('button', { name: '一時停止', exact: true }).focus()
    await pc.keyboard.press('Shift+Space')
    await expect.poll(() => position(pc)).toBe(0)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('remote browser reconnects after losing its stream, keeps PC playback and can play playlists and queue entries', async () => {
  const { root, app, pc } = await setup()
  try {
    const link = await showQR(pc)
    const remote = await tablet(app, link, 'reconnecting-tablet')
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await remote
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    await remote
      .getByRole('button', { name: 'パーティ用 4曲', exact: true })
      .click()
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .first()
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(pc.locator('.mode select')).toHaveValue('continuous')
    await expect(
      remote
        .getByRole('contentinfo', { name: '再生操作' })
        .getByRole('button', { name: '一時停止', exact: true }),
    ).toBeEnabled()
    const src = await pc.locator('audio').getAttribute('src')
    const client = await remote.context().newCDPSession(remote)
    await client.send('Network.enable')
    await client.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await app.evaluate(async ({ BrowserWindow }) => {
      const remote = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().startsWith('http://'),
      )!
      await remote.webContents.session.closeAllConnections()
    })
    await expect(remote.locator('.remote-network')).toContainText('再接続中')
    await expect
      .poll(
        async () =>
          (await pc.evaluate(() => window.libraryApi.getRemoteStatus()))
            .connected,
      )
      .toBe(false)
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(
      remote
        .getByRole('contentinfo', { name: '再生操作' })
        .getByRole('button', { name: '一時停止', exact: true }),
    ).toBeDisabled()
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    await remote.reload()
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await remote.getByRole('button', { name: 'キュー', exact: true }).click()
    await expect(
      remote.getByRole('button', { name: 'キュー', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(remote.locator('.remote-track')).toHaveCount(4)
    await remote
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .first()
      .click()
    await expect(pc.locator('.now-playing strong')).toHaveText('02 Second')
    await remote.setViewportSize({ width: 820, height: 1050 })
    await remote.screenshot({ path: 'test-results/remote-tablet.png' })
    await expect(remote.locator('audio')).toHaveCount(0)
    await pc
      .locator('.remote-lock-banner')
      .getByRole('button', { name: '接続を解除', exact: true })
      .click()
    await expect(
      remote.getByRole('heading', {
        name: '接続が解除されました',
        exact: true,
      }),
    ).toBeVisible()
    await expect.poll(() => paused(pc)).toBe(false)
    await client.detach()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

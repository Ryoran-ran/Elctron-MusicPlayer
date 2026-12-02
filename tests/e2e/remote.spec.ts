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
  const panel = pc.getByRole('dialog', { name: 'タブレット接続', exact: true })
  if (!(await panel.isVisible())) {
    const management = pc
      .locator('.remote-lock-banner')
      .getByRole('button', { name: '端末の管理', exact: true })
    if (await management.isVisible()) await management.click()
    else
      await pc
        .getByRole('button', { name: 'タブレット接続', exact: true })
        .click()
  }
  await panel.getByRole('tab', { name: '接続', exact: true }).click()
  if (!(await panel.locator('.remote-qr').isVisible()))
    await panel
      .getByRole('button', {
        name: /^(QRコードを表示|端末を登録するQRコードを表示)$/,
      })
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
  takeControl = true,
  deviceName = partition === 'tablet-tests' ? '先生のスマホ' : partition,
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
  const remote = await next
  await expect(
    remote.locator('.remote-registration, .remote-ownership').first(),
  ).toBeVisible()
  if (await remote.locator('.remote-registration').isVisible()) {
    await remote
      .getByRole('textbox', { name: '端末の名前', exact: true })
      .fill(deviceName)
    await remote.getByRole('button', { name: '登録する', exact: true }).click()
  }
  await expect(remote.locator('.remote-network')).toContainText('接続中')
  if (takeControl) {
    await remote.getByRole('button', { name: '操作する', exact: true }).click()
    await expect(
      remote.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeVisible()
  }
  return remote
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
    await expect(stop).not.toHaveAttribute('disabled')
    await expect(title).not.toHaveAttribute('disabled')
    await expect(volume).not.toHaveAttribute('disabled')
    for (const control of [faster, stop, title, volume])
      await expect(control).toHaveCSS('opacity', '1')
    expect(await controls.boundingBox()).toEqual(footerBounds)
    await stop.dispatchEvent('click')
    await faster.dispatchEvent('click')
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
    await pc
      .locator('.remote-lock-banner')
      .getByRole('button', { name: '接続を解除', exact: true })
      .click()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await expect(
      remote.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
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
    ).toBe(409)
    const nextLink = await showQR(pc)
    expect(nextLink).not.toBe(link)
    await remote.goto(nextLink)
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await remote.getByRole('button', { name: '操作する', exact: true }).click()
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await pc
      .getByRole('dialog', { name: 'タブレット接続', exact: true })
      .getByRole('button', { name: '操作を解除してPCで操作', exact: true })
      .click()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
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
      remote.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await expect.poll(() => paused(pc)).toBe(false)
    await client.detach()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('named devices wait for ownership, hand off from phones or PC, forget separately and reconnect from a bookmark after PC restart', async () => {
  const fixture = await setup()
  const root = fixture.root
  let app = fixture.app
  let pc = fixture.pc
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const link = await showQR(pc)
    const first = await tablet(
      app,
      link,
      'persist:teacher',
      false,
      '先生のスマホ',
    )
    await first.setViewportSize({ width: 390, height: 844 })
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await first.getByRole('button', { name: '操作する', exact: true }).click()
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await expect(
      pc.getByRole('dialog', { name: 'タブレット接続' }),
    ).toContainText('先生のスマホが操作中')
    const secondLink = await showQR(pc)
    const second = await tablet(
      app,
      secondLink,
      'persist:reception',
      false,
      '受付のタブレット',
    )
    await second.setViewportSize({ width: 390, height: 844 })
    await expect(
      second.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('先生のスマホが操作中')
    await expect(
      second.getByRole('button', { name: '操作を引き継ぐ', exact: true }),
    ).toBeEnabled()
    await expect(
      second.getByRole('button', { name: '停止', exact: true }),
    ).toBeDisabled()
    await pc.getByRole('tab', { name: '接続', exact: true }).focus()
    await pc.keyboard.press('ArrowRight')
    await expect(
      pc.getByRole('tab', { name: '登録端末（2台）', exact: true }),
    ).toBeFocused()
    await expect(
      pc.getByRole('tab', { name: '登録端末（2台）', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      pc.getByRole('region', { name: '登録済みの端末' }),
    ).toContainText('2台')
    const rename = pc.getByRole('button', {
      name: '先生のスマホの名前を変更',
      exact: true,
    })
    await rename.click()
    await pc
      .getByRole('textbox', { name: '新しい端末名', exact: true })
      .fill('変更を取り消す')
    await pc.getByRole('button', { name: 'キャンセル', exact: true }).click()
    await expect(rename).toBeVisible()
    await rename.click()
    await pc
      .getByRole('textbox', { name: '新しい端末名', exact: true })
      .fill('受付のタブレット')
    await pc.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      pc.getByRole('dialog', { name: 'タブレット接続' }).getByRole('alert'),
    ).toContainText('その端末名は登録済み')
    await expect(
      pc.getByRole('textbox', { name: '新しい端末名', exact: true }),
    ).toHaveValue('受付のタブレット')
    await pc
      .getByRole('textbox', { name: '新しい端末名', exact: true })
      .fill('先生のiPhone')
    await pc.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      first.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('この端末：先生のiPhone')
    await expect(
      second.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('先生のiPhoneが操作中')
    await expect(pc.locator('.remote-lock-banner')).toContainText(
      '先生のiPhoneが操作中',
    )
    await expect.poll(() => paused(pc)).toBe(false)
    await pc.setViewportSize({ width: 920, height: 640 })
    const close = pc
      .getByRole('dialog', { name: 'タブレット接続' })
      .getByRole('button', { name: '閉じる', exact: true })
    await expect(close).toBeInViewport()
    await pc.screenshot({
      path: 'test-results/remote-device-management-small.png',
    })
    await pc.setViewportSize({ width: 1280, height: 860 })
    await second.screenshot({ path: 'test-results/remote-waiting-phone.png' })
    await pc.screenshot({ path: 'test-results/remote-device-management.png' })
    await first.getByRole('button', { name: '操作を解除', exact: true }).click()
    await expect(
      second.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await expect.poll(() => paused(pc)).toBe(false)
    await second.getByRole('button', { name: '操作する', exact: true }).click()
    await expect(
      first.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('受付のタブレットが操作中')
    await expect(
      first.getByRole('button', { name: '停止', exact: true }),
    ).toBeDisabled()
    const forget = pc.getByRole('button', {
      name: '受付のタブレットの登録を解除',
      exact: true,
    })
    await forget.click()
    await pc
      .getByRole('dialog', { name: 'タブレット接続' })
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(
      second.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeEnabled()
    await forget.click()
    await pc
      .getByRole('button', { name: '登録を解除する', exact: true })
      .click()
    await expect(
      second.getByRole('heading', {
        name: '端末の登録が必要です',
        exact: true,
      }),
    ).toBeVisible()
    await expect(
      first.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await expect.poll(() => paused(pc)).toBe(false)
    await pc
      .getByRole('button', { name: '端末接続をオフ', exact: true })
      .click()
    await expect(
      first.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('PCの端末接続がオフです')
    await expect(
      first.getByRole('button', { name: '操作する', exact: true }),
    ).toBeDisabled()
    await showQR(pc)
    await expect(
      first.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await first.getByRole('button', { name: '操作する', exact: true }).click()
    await pc
      .getByRole('button', { name: '操作を解除してPCで操作', exact: true })
      .click()
    await expect(
      first.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await first.getByRole('button', { name: '操作する', exact: true }).click()
    await app.close()
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${path.join(root, 'profile')}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
    pc = await app.firstWindow()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const status = await pc.evaluate(() => window.libraryApi.getRemoteStatus())
    const bookmark = link.split('#')[0]
    expect(status.addresses[0].url).toBe(bookmark)
    expect(status.devices).toHaveLength(1)
    expect(status.controlled).toBe(false)
    const restored = await tablet(
      app,
      bookmark,
      'persist:teacher',
      false,
      '先生のスマホ',
    )
    await expect(
      restored.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('この端末：先生のiPhone')
    await expect(restored.locator('.remote-registration')).toHaveCount(0)
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await restored
      .getByRole('button', { name: '操作する', exact: true })
      .click()
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a phone confirms takeover, cancelling or stale confirmation keeps the owner, and switching never interrupts PC audio', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const first = await tablet(
      app,
      await showQR(pc),
      'takeover-teacher',
      true,
      '先生のスマホ',
    )
    const second = await tablet(
      app,
      await showQR(pc),
      'takeover-reception',
      false,
      '受付のタブレット',
    )
    const third = await tablet(
      app,
      await showQR(pc),
      'takeover-assistant',
      false,
      '補助のスマホ',
    )
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await second.setViewportSize({ width: 390, height: 844 })
    const original = await pc.evaluate(() =>
      window.libraryApi.getRemoteStatus(),
    )
    const source = await pc.locator('audio').getAttribute('src')
    const at = await position(pc)
    const confirm = second.getByRole('dialog', {
      name: '操作を引き継ぎますか？',
      exact: true,
    })
    await second
      .getByRole('button', { name: '操作を引き継ぐ', exact: true })
      .click()
    await expect(confirm).toContainText('先生のスマホ')
    await expect(
      confirm.getByRole('button', { name: 'キャンセル', exact: true }),
    ).toBeFocused()
    await second.screenshot({ path: 'test-results/remote-takeover-phone.png' })
    await confirm
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect(
      (await pc.evaluate(() => window.libraryApi.getRemoteStatus()))
        .controllerId,
    ).toBe(original.controllerId)
    await second
      .getByRole('button', { name: '操作を引き継ぐ', exact: true })
      .click()
    await second.keyboard.press('Escape')
    await expect(confirm).not.toBeVisible()
    await expect(
      first.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeEnabled()
    await second
      .getByRole('button', { name: '操作を引き継ぐ', exact: true })
      .click()
    await third
      .getByRole('button', { name: '操作を引き継ぐ', exact: true })
      .click()
    await third
      .getByRole('dialog', { name: '操作を引き継ぎますか？', exact: true })
      .getByRole('button', { name: '引き継ぐ', exact: true })
      .click()
    await expect(
      third.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeEnabled()
    await confirm.getByRole('button', { name: '引き継ぐ', exact: true }).click()
    await expect(second.getByRole('alert')).toContainText(
      '操作端末が変わりました',
    )
    await expect(
      second.getByRole('region', { name: '端末と操作権' }),
    ).toContainText('補助のスマホが操作中')
    await expect(
      third.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeEnabled()
    await second
      .getByRole('button', { name: '操作を引き継ぐ', exact: true })
      .click()
    await expect(confirm).toContainText('補助のスマホ')
    await confirm.getByRole('button', { name: '引き継ぐ', exact: true }).click()
    await expect(
      second.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeEnabled()
    await expect(pc.locator('.remote-lock-banner')).toContainText(
      '受付のタブレットが操作中',
    )
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await expect(
      first.getByRole('button', { name: '停止', exact: true }),
    ).toBeDisabled()
    await expect(
      third.getByRole('button', { name: '停止', exact: true }),
    ).toBeDisabled()
    await first
      .getByRole('button', { name: '停止', exact: true })
      .dispatchEvent('click')
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(pc.locator('audio')).toHaveAttribute('src', source!)
    expect(await position(pc)).toBeGreaterThan(at)
    await second
      .getByRole('button', { name: '速度を5%上げる', exact: true })
      .click()
    await expect(pc.locator('input[aria-label="再生速度（%）"]')).toHaveValue(
      '105',
    )
    await second
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await expect(
      first.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await expect.poll(() => paused(pc)).toBe(false)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

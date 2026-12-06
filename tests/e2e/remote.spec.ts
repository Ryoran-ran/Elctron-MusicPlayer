import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import sharp from 'sharp'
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
async function setup(corruptHistory = false) {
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
    path.join(source, 'Waltz', 'cover.png'),
    await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#433067"/><stop offset="1" stop-color="#bf9db5"/></linearGradient></defs><rect width="800" height="800" fill="url(#g)"/><circle cx="590" cy="310" r="250" fill="none" stroke="#e9c9aa" stroke-width="1"/><circle cx="180" cy="650" r="330" fill="none" stroke="#f0ccaa" stroke-width="1"/><text x="64" y="130" fill="#fbecd9" font-family="sans-serif" font-size="70">WALTZ</text><text x="68" y="180" fill="#ebd7db" font-family="sans-serif" font-size="20" letter-spacing="6">MIDNIGHT SESSIONS</text><path d="M330 390 Q550 400 410 650 Q280 710 310 570 Q330 450 330 390" fill="#e3bea3"/><path d="M390 330 Q470 420 530 520 Q550 590 510 650 Q440 550 370 520 Q340 470 390 330" fill="#fff0da"/></svg>',
      ),
    )
      .png()
      .toBuffer(),
  )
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
  if (corruptHistory)
    await writeFile(
      path.join(profile, 'history.sqlite'),
      'preserve corrupt history',
    )
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '', DANCE_REMOTE_CA: '' },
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
  const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
  if (!(await panel.isVisible())) {
    const management = pc
      .locator('.remote-lock-banner')
      .getByRole('button', { name: '端末の管理', exact: true })
    if (await management.isVisible()) await management.click()
    else await pc.getByRole('button', { name: '端末接続', exact: true }).click()
  }
  await panel.getByRole('tab', { name: '接続', exact: true }).click()
  if (!(await panel.locator('.remote-qr').isVisible()))
    await panel
      .getByRole('button', {
        name: /^(QRコードを表示|端末を登録するQRコードを表示)$/,
      })
      .click()
  await expect(
    panel.getByRole('img', { name: '端末接続用QRコード' }),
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
async function openPlayer(remote: Page) {
  const open = remote.getByRole('button', {
    name: '再生詳細を開く',
    exact: true,
  })
  if (await open.isVisible()) {
    await open.click()
    await expect(
      remote.getByRole('dialog', { name: '再生コントロール', exact: true }),
    ).toBeVisible()
  }
}
async function closePlayer(remote: Page) {
  const close = remote.getByRole('button', {
    name: '再生詳細を閉じる',
    exact: true,
  })
  if (await close.isVisible()) await close.click()
}
const paused = (pc: Page) =>
  pc.locator('audio').evaluate((audio) => (audio as HTMLAudioElement).paused)
const position = (pc: Page) =>
  pc
    .locator('audio')
    .evaluate((audio) => (audio as HTMLAudioElement).currentTime)

test('copied registration URL pairs a desktop browser and saved URL reconnects without interrupting PC audio', async () => {
  const { root, app, pc } = await setup()
  const previousClipboard = await app.evaluate(({ clipboard }) =>
    clipboard.readText(),
  )
  let copied = ''
  try {
    const url = await showQR(pc)
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await pc.setViewportSize({ width: 920, height: 640 })
    await panel
      .getByRole('button', { name: '初回登録用URLをコピー', exact: true })
      .click()
    await expect(panel.getByRole('status')).toHaveText('URLをコピーしました。')
    copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toBe(url)
    const remote = await tablet(
      app,
      copied,
      'desktop-browser',
      true,
      '受付のPC',
    )
    await remote.setViewportSize({ width: 1280, height: 860 })
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(pc.locator('.remote-lock-banner')).toContainText(
      '受付のPCが操作中',
    )

    // A used invitation cannot be copied again as if it were a valid link.
    expect(
      await pc.evaluate(async (url) => {
        try {
          await window.libraryApi.copyRemoteUrl(url)
          return null
        } catch (error) {
          return String(error)
        }
      }, url),
    ).toContain('接続先が変わりました')
    await panel.locator('.remote-saved-address-row button').first().click()
    await expect(panel.getByRole('status')).toHaveText('URLをコピーしました。')
    copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toBe(url.split('#')[0])
    await remote.goto(copied)
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await expect(remote.locator('.remote-ownership')).toContainText(
      '受付のPCで操作中',
    )
    await expect.poll(() => paused(pc)).toBe(false)
  } finally {
    await app.evaluate(
      async ({ clipboard }, { copied, previousClipboard }) => {
        if ((await clipboard.readText()) === copied)
          await clipboard.writeText(previousClipboard)
      },
      { copied, previousClipboard },
    )
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('usage history records actual remote playback, searches and exports, and its off switch persists without removing past entries', async () => {
  const fixture = await setup()
  const root = fixture.root
  let app = fixture.app
  let pc = fixture.pc
  try {
    await pc.evaluate(async () => {
      const state = await window.libraryApi.initialize()
      await window.libraryApi.savePreferences({
        speed: 100,
        volume: 0,
        playbackMode: 'single',
        selectOnly: true,
        startDelay: 30,
        startDelayEnabled: true,
      })
      if (!state.library) throw new Error('missing fixture')
    })
    await pc.reload()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const log = () =>
      pc.evaluate(() =>
        window.libraryApi.getHistory({ query: 'Waltz', category: 'all' }),
      )
    const remote = await tablet(
      app,
      await showQR(pc),
      'history-phone',
      true,
      '履歴用スマホ',
    )
    await remote.setViewportSize({ width: 390, height: 844 })
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '01 First Waltz', exact: true })
      .click()
    await expect
      .poll(
        async () =>
          (await log()).entries.filter((item) => item.kind === 'select').length,
      )
      .toBe(1)
    expect(
      (await log()).entries.filter((item) => item.kind === 'play'),
    ).toHaveLength(0)
    expect(await paused(pc)).toBe(true)
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(remote.locator('.remote-compact-track')).toContainText(
      '開始まであと',
    )
    expect(
      (await log()).entries.filter((item) => item.kind === 'play'),
    ).toHaveLength(0)
    await openPlayer(remote)
    await remote
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await expect
      .poll(
        async () =>
          (await log()).entries.filter((item) => item.kind === 'play').length,
      )
      .toBe(1)
    expect(
      (await log()).entries.find((item) => item.kind === 'play')?.actor.name,
    ).toBe('履歴用スマホ')
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await details.getByRole('button', { name: '一時停止', exact: true }).click()
    await details.getByRole('button', { name: '5秒進む', exact: true }).click()
    await details
      .getByRole('button', { name: '速度を5%上げる', exact: true })
      .click()
    await details.getByRole('button', { name: '再生', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await log()).entries.filter((item) => item.kind === 'resume').length,
      )
      .toBe(1)
    await details.getByRole('button', { name: '停止', exact: true }).click()
    await closePlayer(remote)
    await remote
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await pc
      .getByRole('dialog', { name: '端末接続', exact: true })
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc.getByRole('button', { name: '使用履歴', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '使用履歴', exact: true })
    await expect(
      panel.getByRole('switch', { name: '履歴を記録する', exact: true }),
    ).toBeChecked()
    await panel
      .getByRole('searchbox', { name: '履歴を検索', exact: true })
      .fill('Waltz')
    await expect(panel.locator('tbody')).toContainText('履歴用スマホ')
    await expect(panel.locator('tr[data-history-kind="play"]')).toHaveCount(1)
    const exportFile = path.join(root, 'history.csv')
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: file,
      })) as typeof dialog.showSaveDialog
    }, exportFile)
    await panel
      .getByRole('button', { name: 'CSVを書き出す', exact: true })
      .click()
    await expect(panel.getByRole('status')).toContainText('件を書き出しました')
    const text = await readFile(exportFile, 'utf8')
    expect(text.startsWith('\uFEFF')).toBe(true)
    expect(text).toContain('履歴用スマホ')
    expect(text).toContain('再生開始')
    expect(text).toContain('105')
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = (async () => ({
        canceled: true,
        filePath: '',
      })) as typeof dialog.showSaveDialog
    })
    await panel
      .getByRole('button', { name: 'CSVを書き出す', exact: true })
      .click()
    await expect(
      panel.getByRole('button', { name: 'CSVを書き出す', exact: true }),
    ).toBeEnabled()
    expect(await readFile(exportFile, 'utf8')).toBe(text)
    await panel
      .getByRole('switch', { name: '履歴を記録する', exact: true })
      .click()
    await expect(
      panel.getByRole('switch', { name: '履歴を記録する', exact: true }),
    ).not.toBeChecked()
    const before = await pc.evaluate(() =>
      window.libraryApi.getHistory({ query: '', category: 'all' }),
    )
    await panel
      .getByRole('button', { name: '使用履歴を閉じる', exact: true })
      .click()
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await pc.getByRole('button', { name: '今すぐ再生', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(false)
    await pc.getByRole('button', { name: '一時停止', exact: true }).click()
    expect(
      (
        await pc.evaluate(() =>
          window.libraryApi.getHistory({ query: '', category: 'all' }),
        )
      ).total,
    ).toBe(before.total)
    await app.close()
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${path.join(root, 'profile')}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', DANCE_REMOTE_CA: '' },
    })
    pc = await app.firstWindow()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc.getByRole('button', { name: '使用履歴', exact: true }).click()
    const restoredPanel = pc.getByRole('dialog', {
      name: '使用履歴',
      exact: true,
    })
    await expect(
      restoredPanel.getByRole('switch', {
        name: '履歴を記録する',
        exact: true,
      }),
    ).not.toBeChecked()
    expect(
      (
        await pc.evaluate(() =>
          window.libraryApi.getHistory({ query: '', category: 'all' }),
        )
      ).total,
    ).toBe(before.total)
    await pc.setViewportSize({ width: 920, height: 640 })
    await expect(
      restoredPanel.getByRole('button', { name: 'CSVを書き出す', exact: true }),
    ).toBeInViewport()
    await restoredPanel
      .getByRole('switch', { name: '履歴を記録する', exact: true })
      .click()
    await expect(
      restoredPanel.getByRole('switch', {
        name: '履歴を記録する',
        exact: true,
      }),
    ).toBeChecked()
    await pc.screenshot({ path: 'test-results/usage-history.png' })
    await restoredPanel
      .getByRole('button', { name: '使用履歴を閉じる', exact: true })
      .click()
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await pc.getByRole('button', { name: '今すぐ再生', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await log()).entries.filter((item) => item.kind === 'play').length,
      )
      .toBe(2)
    expect(
      (await log()).entries.find((item) => item.kind === 'play')?.actor.name,
    ).toBe('PC')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a corrupt usage history shows an error without blocking library operations or playback', async () => {
  const { root, app, pc } = await setup(true)
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc.getByRole('button', { name: '使用履歴', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '使用履歴', exact: true })
    await expect(panel.getByRole('alert')).toContainText('使用履歴を開けません')
    expect(await paused(pc)).toBe(false)
    await panel
      .getByRole('button', { name: '使用履歴を閉じる', exact: true })
      .click()
    await pc.getByRole('button', { name: '一時停止', exact: true }).click()
    expect(
      await readFile(path.join(root, 'profile', 'history.sqlite'), 'utf8'),
    ).toBe('preserve corrupt history')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function seedEditableQueue(pc: Page, count = 5) {
  const entries = await pc.evaluate(async (count) => {
    const data = (await window.libraryApi.initialize()).library!
    const waltz = data.albums.find((album) => album.title === 'Waltz')!
    const rumba = data.albums.find((album) => album.title === 'Rumba')!
    const tracks = [
      waltz.tracks[0],
      waltz.tracks[1],
      waltz.tracks[0],
      ...rumba.tracks,
    ]
    const entries = Array.from({ length: count }, (_, index) => ({
      id: crypto.randomUUID(),
      trackId: tracks[index % tracks.length].id,
    }))
    await window.libraryApi.saveQueue(entries)
    return entries
  }, count)
  await pc.reload()
  await expect(pc.locator('.album-card')).toHaveCount(2)
  return entries
}

test('PC and phone five-second buttons seek within the current song and preserve pause, speed and ownership', async () => {
  const { root, app, pc } = await setup()
  try {
    const controls = pc.locator('.player')
    await expect(
      controls.getByRole('button', { name: '5秒戻る', exact: true }),
    ).toBeDisabled()
    await expect(
      controls.getByRole('button', { name: '5秒進む', exact: true }),
    ).toBeDisabled()
    await expect(
      controls.getByRole('button', { name: '前の曲', exact: true }),
    ).toHaveCount(0)
    await expect(
      controls.getByRole('button', { name: '次の曲', exact: true }),
    ).toBeDisabled()
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await controls
      .getByRole('button', { name: '一時停止', exact: true })
      .click()
    const src = await pc.locator('audio').getAttribute('src')
    const setPosition = async (seconds: number) => {
      await pc.locator('audio').evaluate((element, value) => {
        ;(element as HTMLAudioElement).currentTime = value
      }, seconds)
      await expect.poll(() => position(pc)).toBeCloseTo(seconds, 1)
    }
    await setPosition(2)
    await controls.getByRole('button', { name: '5秒戻る', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(0)
    await controls.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(5)
    await controls.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(10)
    await pc
      .getByRole('spinbutton', { name: '再生速度（%）', exact: true })
      .fill('150')
    await controls.getByRole('button', { name: '5秒戻る', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(5)
    await setPosition(118)
    await controls.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(120)
    expect(await paused(pc)).toBe(true)
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    await setPosition(30)
    await controls.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(false)
    const before = await position(pc)
    await controls.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBeGreaterThanOrEqual(before + 5)
    expect(await position(pc)).toBeLessThan(before + 6)
    expect(await paused(pc)).toBe(false)
    const remote = await tablet(app, await showQR(pc), 'relative-seek')
    await remote.setViewportSize({ width: 390, height: 844 })
    await expect(
      remote.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeVisible()
    await openPlayer(remote)
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await details.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(true)
    await setPosition(17)
    await details.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(22)
    await details.getByRole('button', { name: '5秒戻る', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(17)
    await setPosition(2)
    await details.getByRole('button', { name: '5秒戻る', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(0)
    expect(await paused(pc)).toBe(true)
    await details.getByRole('button', { name: '5秒進む', exact: true }).click()
    await expect.poll(() => position(pc)).toBe(5)
    await details.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(false)
    await details.getByRole('button', { name: '5秒戻る', exact: true }).click()
    await expect.poll(() => position(pc)).toBeLessThan(2)
    expect(await paused(pc)).toBe(false)
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    await expect(
      pc.getByRole('spinbutton', { name: '再生速度（%）', exact: true }),
    ).toHaveValue('150')
    await remote.screenshot({
      path: 'test-results/five-second-buttons-phone.png',
    })
    await remote.setViewportSize({ width: 320, height: 640 })
    await openPlayer(remote)
    await expect(
      details.getByRole('button', { name: '5秒戻る', exact: true }),
    ).toBeInViewport()
    await expect(
      details.getByRole('button', { name: '5秒進む', exact: true }),
    ).toBeInViewport()
    expect(
      await details.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    await closePlayer(remote)
    await remote
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await openPlayer(remote)
    await expect(
      details.getByRole('button', { name: '5秒進む', exact: true }),
    ).toBeDisabled()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('five grouped controls preserve paused next-track navigation and prioritize reservations on PC and phones', async () => {
  const { root, app, pc } = await setup()
  try {
    const entries = await seedEditableQueue(pc)
    const library = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    const waltz = library.albums.find((album) => album.title === 'Waltz')!
    const rumba = library.albums.find((album) => album.title === 'Rumba')!
    const source = (id: number) => `dance-media://${library.token}/track/${id}`
    const controls = pc.locator('.transport-buttons')
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await controls
      .getByRole('button', { name: '一時停止', exact: true })
      .click()
    await controls.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(waltz.tracks[1].id),
    )
    expect(await paused(pc)).toBe(true)
    expect(await position(pc)).toBe(0)
    await expect(
      controls.getByRole('button', { name: '次の曲', exact: true }),
    ).toBeDisabled()
    expect(
      await controls
        .getByRole('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute('aria-label')),
        ),
    ).toEqual(['5秒戻る', '再生', '5秒進む', '停止', '次の曲'])
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await controls.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(waltz.tracks[1].id),
    )
    await expect.poll(() => paused(pc)).toBe(false)
    await pc
      .getByRole('button', { name: '再生キューを開く（5曲）', exact: true })
      .click()
    const queue = pc.getByRole('dialog', { name: '再生キュー', exact: false })
    await queue
      .getByRole('button', {
        name: '01 Firstをキューの3番目から再生',
        exact: true,
      })
      .click()
    await queue
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await controls
      .getByRole('button', { name: '一時停止', exact: true })
      .click()
    await controls.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(entries[3].trackId),
    )
    expect(await paused(pc)).toBe(true)
    await pc.screenshot({ path: 'test-results/five-controls-desktop.png' })
    const remote = await tablet(app, await showQR(pc), 'five-controls')
    await remote.setViewportSize({ width: 390, height: 844 })
    await expect(
      remote.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeVisible()
    expect(await remote.locator('.remote-compact-buttons button').count()).toBe(
      2,
    )
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await openPlayer(remote)
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await details.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(waltz.tracks[1].id),
    )
    await expect.poll(() => paused(pc)).toBe(false)
    await closePlayer(remote)
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await openPlayer(remote)
    await details.getByRole('button', { name: '一時停止', exact: true }).click()
    await closePlayer(remote)
    await remote
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await remote.getByRole('button', { name: 'Rumba 2曲', exact: true }).click()
    await remote
      .locator('.remote-track')
      .nth(1)
      .getByRole('button', { name: '02 Secondの操作', exact: true })
      .click()
    await remote.getByRole('button', { name: '次に再生', exact: true }).click()
    await openPlayer(remote)
    await details.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(rumba.tracks[1].id),
    )
    expect(await paused(pc)).toBe(true)
    expect(await position(pc)).toBe(0)
    await expect(
      details.getByRole('button', { name: 'Rumba', exact: true }),
    ).toBeVisible()
    await details.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(pc.locator('audio')).toHaveAttribute(
      'src',
      source(waltz.tracks[1].id),
    )
    expect(await paused(pc)).toBe(true)
    await expect(
      details.getByRole('button', { name: '次の曲', exact: true }),
    ).toBeDisabled()
    await remote.screenshot({ path: 'test-results/five-controls-phone.png' })
    await remote.setViewportSize({ width: 320, height: 640 })
    for (const button of await details
      .locator('.remote-transport button')
      .all())
      await expect(button).toBeInViewport()
    const forward = (await details
      .getByRole('button', { name: '5秒進む', exact: true })
      .boundingBox())!
    const stop = (await details
      .getByRole('button', { name: '停止', exact: true })
      .boundingBox())!
    expect(stop.x - forward.x - forward.width).toBeGreaterThanOrEqual(12)
    expect(
      await details.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    await remote.setViewportSize({ width: 820, height: 1050 })
    await expect(details).toHaveCount(0)
    for (const button of await remote.locator('.remote-transport button').all())
      await expect(button).toBeInViewport()
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await remote
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await pc
      .getByRole('dialog', { name: '端末接続', exact: true })
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await pc.setViewportSize({ width: 920, height: 640 })
    for (const button of await controls.getByRole('button').all())
      await expect(button).toBeInViewport()
    expect(
      await pc.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await pc.screenshot({
      path: 'test-results/five-controls-desktop-narrow.png',
    })
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('remote queue menus edit occurrences, protect the active entry, preserve playback and persist saves', async () => {
  const fixture = await setup()
  const root = fixture.root
  let app = fixture.app
  let pc = fixture.pc
  try {
    const entries = await seedEditableQueue(pc)
    const link = await showQR(pc)
    const remote = await tablet(app, link, 'persist:queue-editor')
    await remote.setViewportSize({ width: 390, height: 844 })
    await remote.getByRole('button', { name: 'キュー', exact: true }).click()
    const row = (id: string) => remote.locator(`[data-queue-entry-id="${id}"]`)
    const ids = () =>
      remote
        .locator('[data-queue-entry-id]')
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute('data-queue-entry-id')),
        )
    const act = async (id: string, label: string) => {
      await row(id)
        .getByRole('button', { name: /の操作$/ })
        .click()
      await row(id).getByRole('button', { name: label, exact: true }).click()
    }
    await row(entries[0].id)
      .getByRole('button', { name: /の操作$/ })
      .click()
    await expect(
      row(entries[0].id).getByRole('button', { name: '上へ移動', exact: true }),
    ).toBeDisabled()
    await expect(
      row(entries[0].id).getByRole('button', { name: '次に再生', exact: true }),
    ).toBeDisabled()
    await row(entries[0].id)
      .getByRole('button', { name: '下へ移動', exact: true })
      .click()
    await expect
      .poll(ids)
      .toEqual([
        entries[1].id,
        entries[0].id,
        ...entries.slice(2).map((entry) => entry.id),
      ])
    expect(await paused(pc)).toBe(true)
    await act(entries[0].id, '上へ移動')
    await expect.poll(ids).toEqual(entries.map((entry) => entry.id))
    await row(entries[2].id)
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(row(entries[2].id)).toHaveAttribute('aria-current', 'true')
    await expect(
      remote.locator('.remote-queue-list [aria-current="true"]'),
    ).toHaveCount(1)
    const src = await pc.locator('audio').getAttribute('src')
    const at = await position(pc)
    await act(entries[2].id, '上へ移動')
    await expect
      .poll(ids)
      .toEqual([
        entries[0].id,
        entries[2].id,
        entries[1].id,
        entries[3].id,
        entries[4].id,
      ])
    await act(entries[0].id, 'キューから外す')
    await expect(row(entries[0].id)).toHaveCount(0)
    await expect(row(entries[2].id)).toHaveAttribute('aria-current', 'true')
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    expect(await position(pc)).toBeGreaterThanOrEqual(at)
    expect(await paused(pc)).toBe(false)
    await act(entries[2].id, 'キューから外す')
    const confirmation = remote.getByRole('dialog', {
      name: '選択中の曲をキューから外しますか？',
      exact: true,
    })
    await expect(confirmation).toBeVisible()
    await confirmation
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect(await paused(pc)).toBe(false)
    await remote
      .getByRole('button', { name: 'キューを空にする', exact: true })
      .click()
    await remote
      .getByRole('dialog', { name: 'キューを空にしますか？', exact: true })
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(remote.locator('[data-queue-entry-id]')).toHaveCount(4)
    const reject = (command: unknown) =>
      remote.evaluate(async (command) => {
        const session = await (await fetch('/api/session')).json()
        const response = await fetch('/api/command', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Remote-Control': session.controlId,
          },
          body: JSON.stringify(command),
        })
        return response.status
      }, command)
    expect(
      await reject({
        type: 'removeQueue',
        entryId: entries[2].id,
        stopCurrent: false,
      }),
    ).toBe(409)
    expect(
      await reject({
        type: 'moveQueue',
        entryId: entries[2].id,
        direction: -1,
      }),
    ).toBe(409)
    expect(
      await reject({
        type: 'removeQueue',
        entryId: entries[0].id,
        stopCurrent: false,
      }),
    ).toBe(409)
    await act(entries[2].id, 'キューから外す')
    await confirmation
      .getByRole('button', { name: '実行する', exact: true })
      .click()
    await expect(row(entries[2].id)).toHaveCount(0)
    await expect.poll(() => paused(pc)).toBe(true)
    await row(entries[1].id)
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect(row(entries[1].id)).toHaveAttribute('aria-current', 'true')
    await act(entries[1].id, '下へ移動')
    const savedOrder = [entries[3], entries[1], entries[4]]
    await expect.poll(ids).toEqual(savedOrder.map((entry) => entry.id))
    await row(entries[3].id)
      .getByRole('button', { name: /の操作$/ })
      .click()
    const menu = (await row(entries[3].id)
      .locator('.remote-track-menu')
      .boundingBox())!
    expect(menu.x).toBeGreaterThanOrEqual(0)
    expect(menu.y).toBeGreaterThanOrEqual(0)
    expect(menu.x + menu.width).toBeLessThanOrEqual(390)
    expect(menu.y + menu.height).toBeLessThanOrEqual(844)
    await remote.screenshot({
      path: 'test-results/remote-queue-menu-phone.png',
    })
    await remote.keyboard.press('Escape')
    const watcher = await tablet(app, await showQR(pc), 'queue-watcher', false)
    await watcher.getByRole('button', { name: 'キュー', exact: true }).click()
    await expect(
      watcher.locator('.remote-track-actions summary').first(),
    ).toHaveAttribute('aria-disabled', 'true')
    await expect(
      watcher.getByRole('button', { name: 'キューを空にする', exact: true }),
    ).toBeDisabled()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('queue:save')
      ipcMain.handle('queue:save', () => {
        throw new Error('キュー保存のテスト失敗')
      })
    })
    await act(entries[3].id, '下へ移動')
    await expect(remote.getByRole('alert')).toContainText(
      'キュー保存のテスト失敗',
    )
    expect(await ids()).toEqual(savedOrder.map((entry) => entry.id))
    expect(await paused(pc)).toBe(false)
    await app.close()
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${path.join(root, 'profile')}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', DANCE_REMOTE_CA: '' },
    })
    pc = await app.firstWindow()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const restored = await tablet(
      app,
      link.split('#')[0],
      'persist:queue-editor',
    )
    await restored.setViewportSize({ width: 390, height: 844 })
    await restored.getByRole('button', { name: 'キュー', exact: true }).click()
    expect(
      (await pc.evaluate(() => window.libraryApi.initialize())).library!.queue,
    ).toEqual(savedOrder)
    await restored
      .locator(`[data-queue-entry-id="${entries[4].id}"]`)
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await restored
      .getByRole('button', { name: 'キューを空にする', exact: true })
      .click()
    await restored
      .getByRole('dialog', { name: 'キューを空にしますか？', exact: true })
      .getByRole('button', { name: '実行する', exact: true })
      .click()
    await expect(restored.locator('[data-queue-entry-id]')).toHaveCount(0)
    await expect.poll(() => paused(pc)).toBe(true)
    const data = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(data.albums.flatMap((album) => album.tracks)).toHaveLength(4)
    expect(data.playlists[0].entries).toHaveLength(4)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('phone queue touch holds drag occurrences, cancel short gestures and scroll without starting a song', async () => {
  const { root, app, pc } = await setup()
  try {
    const entries = await seedEditableQueue(pc, 24)
    const remote = await tablet(app, await showQR(pc), 'touch-queue')
    await remote.setViewportSize({ width: 390, height: 844 })
    await remote.getByRole('button', { name: 'キュー', exact: true }).click()
    const row = (id: string) => remote.locator(`[data-queue-entry-id="${id}"]`)
    const ids = () =>
      remote
        .locator('[data-queue-entry-id]')
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute('data-queue-entry-id')),
        )
    const client = await remote.context().newCDPSession(remote)
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const touch = async (
      type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
      x = 0,
      y = 0,
    ) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints:
          type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }],
      })
    const grip = (id: string) => row(id).locator('.remote-queue-grip')
    let box = (await grip(entries[0].id).boundingBox())!
    await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2)
    await touch('touchMove', box.x + box.width / 2, box.y + box.height / 2 + 30)
    await touch('touchEnd')
    expect(await ids()).toEqual(entries.map((entry) => entry.id))
    expect(await paused(pc)).toBe(true)
    await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2)
    await expect(row(entries[0].id)).toHaveAttribute(
      'data-reorder-dragging',
      'true',
    )
    await touch('touchCancel')
    await expect(remote.locator('[data-reorder-dragging]')).toHaveCount(0)
    expect(await ids()).toEqual(entries.map((entry) => entry.id))
    await row(entries[0].id)
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(row(entries[0].id)).toHaveAttribute('aria-current', 'true')
    const src = await pc.locator('audio').getAttribute('src')
    box = (await grip(entries[0].id).boundingBox())!
    await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2)
    await expect(row(entries[0].id)).toHaveAttribute(
      'data-reorder-dragging',
      'true',
    )
    const target = (await row(entries[3].id).boundingBox())!
    await touch('touchMove', target.x + 50, target.y + target.height - 8)
    await expect(row(entries[3].id)).toHaveAttribute(
      'data-reorder-edge',
      'after',
    )
    await remote.screenshot({
      path: 'test-results/remote-queue-touch-drag.png',
    })
    await touch('touchEnd')
    await expect
      .poll(ids)
      .toEqual(
        [...entries.slice(1, 4), entries[0], ...entries.slice(4)].map(
          (entry) => entry.id,
        ),
      )
    await expect(row(entries[0].id)).toHaveAttribute('aria-current', 'true')
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    expect(await paused(pc)).toBe(false)
    const mini = remote.getByRole('contentinfo', { name: '再生操作' })
    const fixedPlayer = (await mini.boundingBox())!
    const scrollTitle = (await row(entries[1].id)
      .locator('.remote-track-title')
      .boundingBox())!
    await touch(
      'touchStart',
      scrollTitle.x + 20,
      scrollTitle.y + scrollTitle.height / 2,
    )
    await touch('touchMove', scrollTitle.x + 20, scrollTitle.y - 140)
    // Pause the simulated finger before release, avoiding a kinetic fling into the next gesture.
    await remote.waitForTimeout(150)
    await touch('touchEnd')
    await expect
      .poll(() =>
        remote
          .locator('.remote-shell')
          .evaluate((element) => element.scrollTop),
      )
      .toBeGreaterThan(0)
    const scrolledPlayer = (await mini.boundingBox())!
    expect(scrolledPlayer.y).toBeCloseTo(fixedPlayer.y, 0)
    expect(scrolledPlayer.height).toBeCloseTo(fixedPlayer.height, 0)
    expect(await remote.evaluate(() => scrollY)).toBe(0)
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    await remote
      .locator('.remote-shell')
      .evaluate((element) => element.scrollTo(0, 0))
    await expect
      .poll(() =>
        remote
          .locator('.remote-shell')
          .evaluate((element) => element.scrollTop),
      )
      .toBe(0)
    await expect(grip(entries[1].id)).toBeEnabled()
    box = (await grip(entries[1].id).boundingBox())!
    await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2)
    await expect(row(entries[1].id)).toHaveAttribute(
      'data-reorder-dragging',
      'true',
    )
    await touch('touchMove', box.x + box.width / 2, 834)
    await expect
      .poll(() =>
        remote
          .locator('.remote-shell')
          .evaluate((element) => element.scrollTop),
      )
      .toBeGreaterThan(160)
    await touch('touchMove', box.x + box.width / 2, 710)
    await expect(remote.locator('[data-reorder-edge]')).toHaveCount(1)
    await touch('touchEnd')
    await expect
      .poll(async () => (await ids()).indexOf(entries[1].id))
      .toBeGreaterThan(4)
    await remote.setViewportSize({ width: 320, height: 640 })
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await remote
      .locator('.remote-shell')
      .evaluate((element) => element.scrollTo(0, 0))
    await expect
      .poll(() =>
        remote
          .locator('.remote-shell')
          .evaluate((element) => element.scrollTop),
      )
      .toBe(0)
    const beforeRelease = await ids()
    const firstId = beforeRelease[0]!
    await expect(grip(firstId)).toBeEnabled()
    box = (await grip(firstId).boundingBox())!
    await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2)
    await expect(row(firstId)).toHaveAttribute('data-reorder-dragging', 'true')
    await pc.evaluate(() => window.libraryApi.disconnectRemote())
    await expect(remote.locator('[data-reorder-dragging]')).toHaveCount(0)
    await touch('touchEnd')
    expect(await ids()).toEqual(beforeRelease)
    expect(await paused(pc)).toBe(false)
    await client.detach()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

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
    await openPlayer(remote)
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
      .getByRole('button', { name: '01 Firstの操作', exact: true })
      .click()
    await remote.getByRole('button', { name: '次に再生', exact: true }).click()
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
      .getByRole('dialog', { name: '端末接続', exact: true })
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
    await expect(
      remote.getByRole('button', { name: 'ページを再読み込み', exact: true }),
    ).toBeEnabled()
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
    const identity = () =>
      remote.evaluate(async () => {
        const session = await (await fetch('/api/session')).json()
        return { device: session.device.id, controlId: session.controlId }
      })
    const beforeReload = await identity()
    const at = await position(pc)
    await remote.setViewportSize({ width: 320, height: 640 })
    const refresh = remote.getByRole('button', {
      name: 'ページを再読み込み',
      exact: true,
    })
    await expect(refresh).toBeInViewport()
    await expect(
      remote.getByRole('button', { name: '再生設定', exact: true }),
    ).toBeInViewport()
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await Promise.all([remote.waitForEvent('load'), refresh.click()])
    await expect(remote.locator('.remote-network')).toContainText('接続中')
    await expect(
      remote.getByRole('button', { name: '操作を解除', exact: true }),
    ).toBeVisible()
    expect(await identity()).toEqual(beforeReload)
    await expect(pc.locator('.app')).toHaveAttribute('inert', '')
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)
    expect(await paused(pc)).toBe(false)
    expect(await position(pc)).toBeGreaterThanOrEqual(at)
    await expect
      .poll(() =>
        remote
          .locator('.remote-header h1 img')
          .evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0)
    const logoUrl = await remote
      .locator('.remote-header h1 img')
      .getAttribute('src')
    const logoResponse = await remote.request.get(
      new URL(logoUrl!, remote.url()).href,
    )
    expect(logoResponse.headers()['content-type']).toBe('image/svg+xml')
    for (const icon of await remote
      .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
      .all()) {
      const href = await icon.getAttribute('href')
      const response = await remote.request.get(
        new URL(href!, remote.url()).href,
      )
      expect(response.status()).toBe(200)
      expect(response.headers()['content-type']).toBe('image/png')
    }
    expect(
      await app.evaluate(
        ({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(),
        path.resolve('out/renderer/assets/app-icon-512.png'),
      ),
    ).toEqual({ width: 512, height: 512 })
    await remote.screenshot({ path: 'test-results/remote-refresh-phone.png' })
    await remote.setViewportSize({ width: 820, height: 1050 })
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
    await expect(pc.getByRole('dialog', { name: '端末接続' })).toContainText(
      '先生のスマホが操作中',
    )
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
      pc.getByRole('dialog', { name: '端末接続' }).getByRole('alert'),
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
      .getByRole('dialog', { name: '端末接続' })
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
      .getByRole('dialog', { name: '端末接続' })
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
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', DANCE_REMOTE_CA: '' },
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
    await openPlayer(second)
    await second
      .getByRole('button', { name: '速度を5%上げる', exact: true })
      .click()
    await expect(pc.locator('input[aria-label="再生速度（%）"]')).toHaveValue(
      '105',
    )
    await closePlayer(second)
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

test('remote artwork, mobile and tablet layouts and playback settings share the PC player and survive restart', async () => {
  const fixture = await setup()
  const root = fixture.root
  let app = fixture.app
  let pc = fixture.pc
  try {
    const link = await showQR(pc)
    const remote = await tablet(
      app,
      link,
      'persist:remote-ui',
      true,
      'レッスン用タブレット',
    )
    const errors: string[] = []
    remote.on('pageerror', (error) => errors.push(error.message))
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await remote.setViewportSize({ width: 390, height: 844 })
    const cover = remote
      .getByRole('button', { name: 'Waltz 2曲', exact: true })
      .getByRole('img')
    await expect
      .poll(() =>
        cover.evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBe(512)
    await expect(
      remote
        .getByRole('button', { name: 'Rumba 2曲', exact: true })
        .locator('.remote-cover-placeholder'),
    ).toBeVisible()
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await remote.screenshot({ path: 'test-results/remote-library-phone.png' })
    await remote
      .getByRole('searchbox', { name: '曲・アルバムを検索' })
      .fill('no match')
    await expect(remote.locator('.remote-message')).toContainText(
      '一致するアルバムがありません',
    )
    await remote
      .getByRole('button', { name: '検索をクリア', exact: true })
      .click()
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await remote.getByRole('button', { name: '再生設定', exact: true }).click()
    const settings = remote.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await settings
      .getByRole('switch', { name: '曲名のクリックは選択だけ', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: '再生開始までの待ち時間（秒）' })
      .fill('7')
    await settings
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await remote.getByRole('button', { name: '再生設定', exact: true }).click()
    await expect(
      settings.getByRole('switch', {
        name: '曲名のクリックは選択だけ',
        exact: true,
      }),
    ).not.toBeChecked()
    await expect(
      settings.getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
      }),
    ).toHaveValue('0')
    await settings
      .getByRole('switch', { name: '曲名のクリックは選択だけ', exact: true })
      .check()
    await settings
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: '再生開始までの待ち時間（秒）' })
      .fill('2')
    await settings
      .getByRole('switch', { name: '曲間タイマー', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: '曲間の待ち時間（秒）' })
      .fill('3')
    await settings
      .getByRole('switch', { name: '指定時間でフェードアウト', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: 'フェードアウトまでの再生時間（秒）' })
      .fill('15')
    await settings
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await expect(
      settings.getByRole('button', { name: '保存する', exact: true }),
    ).toBeInViewport()
    await remote.screenshot({ path: 'test-results/remote-settings-phone.png' })
    await settings
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await expect(settings).not.toBeVisible()
    await expect
      .poll(
        async () =>
          (
            await remote.evaluate(async () =>
              (await fetch('/api/state')).json(),
            )
          ).settings,
      )
      .toEqual({
        mode: 'repeat-track',
        selectOnly: true,
        startDelay: 2,
        trackGap: 3,
        startDelayEnabled: true,
        trackGapEnabled: true,
        fadeOutEnabled: true,
        fadeOutAfter: 15,
      })
    await expect(pc.locator('.mode select')).toHaveValue('repeat-track')
    await expect.poll(() => paused(pc)).toBe(false)
    await remote
      .getByRole('button', { name: '02 Second Waltz', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(true)
    await expect(pc.locator('.now-playing strong')).toHaveText('02 Second')
    await openPlayer(remote)
    await remote
      .getByRole('contentinfo', { name: '再生操作' })
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect(pc.locator('.now-playing')).toContainText('再生開始待ち')
    await expect(
      remote.getByRole('button', { name: '今すぐ再生', exact: true }),
    ).toBeVisible()
    await remote
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await closePlayer(remote)
    await remote.getByRole('button', { name: 'キュー', exact: true }).click()
    await remote.locator('.remote-track-title').first().click()
    await expect.poll(() => paused(pc)).toBe(true)
    await remote
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    const playlistTile = remote.getByRole('button', {
      name: 'パーティ用 4曲',
      exact: true,
    })
    await expect(playlistTile.locator('.remote-cover')).toHaveCount(4)
    for (const tile of await playlistTile.locator('.remote-cover').all()) {
      const bounds = await tile.boundingBox()
      expect(Math.abs(bounds!.width - bounds!.height)).toBeLessThan(1)
    }
    await playlistTile.click()
    await remote.locator('.remote-track-title').first().click()
    await expect.poll(() => paused(pc)).toBe(true)
    await remote.setViewportSize({ width: 1024, height: 900 })
    await remote.getByRole('button', { name: 'アルバム', exact: true }).click()
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    const sidebar = await remote.locator('.remote-listening').boundingBox()
    const catalogue = await remote.locator('.remote-library').boundingBox()
    expect(sidebar!.x).toBeGreaterThan(catalogue!.x + catalogue!.width)
    await remote.screenshot({ path: 'test-results/remote-library-tablet.png' })
    for (const width of [320, 600, 820]) {
      await remote.setViewportSize({ width, height: 844 })
      expect(
        await remote.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
    }
    await remote.setViewportSize({ width: 1024, height: 640 })
    await expect(
      remote
        .getByRole('contentinfo', { name: '再生操作' })
        .getByRole('slider', { name: '音量', exact: true }),
    ).toBeInViewport()
    await remote.setViewportSize({ width: 1024, height: 900 })

    await remote.getByRole('button', { name: '再生設定', exact: true }).click()
    await remote.screenshot({ path: 'test-results/remote-settings-tablet.png' })
    await settings
      .getByRole('button', { name: '再生設定を閉じる', exact: true })
      .click()

    const imageBefore = await remote
      .getByRole('button', { name: 'Waltz 2曲', exact: true })
      .getByRole('img')
      .getAttribute('src')
    const replacement = await sharp({
      create: { width: 600, height: 600, channels: 3, background: '#426f68' },
    })
      .png()
      .toBuffer()
    await pc.evaluate(
      async (bytes) => {
        const data = (await window.libraryApi.initialize()).library!
        const album = data.albums.find((item) => item.title === 'Waltz')!
        await window.libraryApi.importCover(
          album.id,
          Uint8Array.from(bytes).buffer,
        )
      },
      [...replacement],
    )
    const updatedArt = remote
      .getByRole('button', { name: 'Waltz 2曲', exact: true })
      .getByRole('img')
    await expect(updatedArt).not.toHaveAttribute('src', imageBefore!)
    await expect
      .poll(() =>
        updatedArt.evaluate(
          (image) => (image as HTMLImageElement).naturalWidth,
        ),
      )
      .toBe(512)
    const watcher = await tablet(
      app,
      await showQR(pc),
      'ui-watcher',
      false,
      '見学端末',
    )
    await expect(
      watcher.getByRole('button', { name: '再生設定', exact: true }),
    ).toBeDisabled()
    await expect(watcher.locator('.remote-albums img')).toHaveCount(1)
    await remote
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await expect(
      remote.getByRole('button', { name: '操作する', exact: true }),
    ).toBeEnabled()
    await remote.getByRole('button', { name: '操作する', exact: true }).click()
    await remote.getByRole('button', { name: '再生設定', exact: true }).click()
    await pc
      .getByRole('button', { name: '操作を解除してPCで操作', exact: true })
      .click()
    await expect(settings).not.toBeVisible()
    await expect(pc.locator('.app')).not.toHaveAttribute('inert', '')
    await pc
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await pc
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    const pcSettings = pc.getByRole('dialog', { name: '再生設定', exact: true })
    await expect(
      pcSettings.getByRole('switch', { name: '開始タイマー', exact: true }),
    ).toBeChecked()
    await expect(
      pcSettings.getByRole('spinbutton', { name: '曲間の待ち時間（秒）' }),
    ).toHaveValue('3')
    await pcSettings
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await app.close()
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${path.join(root, 'profile')}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', DANCE_REMOTE_CA: '' },
    })
    pc = await app.firstWindow()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const restored = await tablet(
      app,
      link.split('#')[0],
      'persist:remote-ui',
      true,
      'レッスン用タブレット',
    )
    await restored
      .getByRole('button', { name: '再生設定', exact: true })
      .click()
    const restoredSettings = restored.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(
      restoredSettings.getByRole('spinbutton', {
        name: 'フェードアウトまでの再生時間（秒）',
      }),
    ).toHaveValue('15')
    await expect(
      restoredSettings.getByRole('switch', {
        name: '曲名のクリックは選択だけ',
        exact: true,
      }),
    ).toBeChecked()
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('phone fade countdown follows PC playback, freezes on pause and clears on completion or off', async () => {
  const { root, app, pc } = await setup()
  try {
    const remote = await tablet(app, await showQR(pc), 'fade-countdown-phone')
    await remote.setViewportSize({ width: 390, height: 844 })
    const settings = remote.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    const openSettings = () =>
      remote
        .locator('.remote-header')
        .getByRole('button', {
          name: '再生設定',
          exact: true,
        })
        .click()
    await openSettings()
    await settings
      .getByRole('switch', {
        name: '指定時間でフェードアウト',
        exact: true,
      })
      .check()
    await settings
      .getByRole('spinbutton', {
        name: 'フェードアウトまでの再生時間（秒）',
      })
      .fill('10')
    await settings
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await expect(settings).not.toBeVisible()
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await remote
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    const mini = remote.getByRole('contentinfo', { name: '再生操作' })
    const text = mini.locator('.remote-compact-track small')
    const state = () =>
      remote.evaluate(async () => (await fetch('/api/state')).json())
    await expect(text).toContainText('フェードまで')
    await expect
      .poll(async () => (await state()).fadeRemaining)
      .toBeLessThan(10)
    const beforePause = (await mini.boundingBox())!
    await mini.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect(text).toContainText('一時停止')
    const frozen = (await state()).fadeRemaining
    expect(frozen).toBeGreaterThan(0)
    await remote.waitForTimeout(1200)
    expect((await state()).fadeRemaining).toBe(frozen)
    expect((await mini.boundingBox())!.y).toBeCloseTo(beforePause.y, 0)
    await remote.screenshot({
      path: 'test-results/remote-fade-countdown-phone.png',
    })
    // Seeking changes media position, while the PC's actual-playback clock stays frozen.
    await openPlayer(remote)
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await expect(details.locator('.remote-play-status')).toContainText(
      'フェードまで',
    )
    const seek = details.getByRole('slider', { name: '再生位置', exact: true })
    await seek.focus()
    await seek.press('Home')
    await expect.poll(() => position(pc)).toBe(0)
    expect((await state()).fadeRemaining).toBe(frozen)
    await closePlayer(remote)
    await mini.getByRole('button', { name: '再生', exact: true }).click()
    await expect(text).toContainText('フェード中', { timeout: 20000 })
    await mini.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect(text).toContainText('一時停止')
    const fading = await state()
    expect(fading.fading).toBe(true)
    expect(fading.fadeRemaining).toBeGreaterThan(0)
    expect(fading.fadeRemaining).toBeLessThanOrEqual(3)
    await remote.waitForTimeout(1200)
    expect((await state()).fadeRemaining).toBe(fading.fadeRemaining)
    await remote.setViewportSize({ width: 320, height: 640 })
    expect((await mini.boundingBox())!.height).toBeCloseTo(
      beforePause.height,
      0,
    )
    await remote.screenshot({
      path: 'test-results/remote-fade-active-phone-small.png',
    })
    await mini.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(true)
    await expect.poll(async () => (await state()).fadeRemaining).toBeNull()
    await expect(text).toHaveText('Waltz')
    await expect.poll(() => position(pc)).toBe(0)
    await mini.getByRole('button', { name: '再生', exact: true }).click()
    await expect(text).toContainText('フェードまで')
    await openSettings()
    await settings
      .getByRole('switch', {
        name: '指定時間でフェードアウト',
        exact: true,
      })
      .uncheck()
    await settings
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await expect(settings).not.toBeVisible()
    await expect(text).toHaveText('Waltz')
    await expect.poll(async () => (await state()).fadeRemaining).toBeNull()
    expect(await paused(pc)).toBe(false)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('phone mini player expands without changing playback and tablet volume has a wide separate row', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const remote = await tablet(
      app,
      await showQR(pc),
      'mini-player',
      true,
      'ミニプレーヤー用スマホ',
    )
    await remote.setViewportSize({ width: 390, height: 844 })
    const mini = remote.getByRole('contentinfo', { name: '再生操作' })
    await expect(
      mini.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeVisible()
    expect((await mini.boundingBox())!.height).toBeLessThan(100)
    const progress = mini.getByRole('progressbar', {
      name: '再生位置',
      exact: true,
    })
    await expect(progress).toBeVisible()
    await expect(mini.getByRole('slider')).toHaveCount(0)
    const progressBox = (await progress.boundingBox())!
    const infoBox = (await mini.locator('.remote-compact-bar').boundingBox())!
    expect(progressBox.y + progressBox.height).toBeLessThan(infoBox.y)
    await expect(
      remote.getByRole('slider', { name: '音量', exact: true }),
    ).toHaveCount(0)
    await expect(
      mini.getByRole('img', { name: 'Waltz のジャケット', exact: true }),
    ).toBeVisible()
    await remote.screenshot({
      path: 'test-results/remote-mini-player-phone.png',
    })
    await mini.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(true)
    await pc.locator('audio').evaluate((audio) => {
      ;(audio as HTMLAudioElement).currentTime = 30
    })
    await expect(progress).toHaveAttribute('aria-valuenow', '25')
    await expect(progress).toHaveAttribute('aria-valuetext', '0:30 / 2:00')
    await expect(mini.locator('.remote-compact-timeline')).toHaveText(
      '0:302:00',
    )
    const pausedPosition = await position(pc)
    await remote.mouse.click(
      progressBox.x + progressBox.width * 0.8,
      progressBox.y + progressBox.height / 2,
    )
    expect(await position(pc)).toBe(pausedPosition)
    expect(await paused(pc)).toBe(true)
    await expect(
      remote.getByRole('dialog', { name: '再生コントロール', exact: true }),
    ).not.toBeVisible()
    await remote.screenshot({
      path: 'test-results/remote-mini-player-progress-phone.png',
    })
    await mini.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(false)
    const source = await pc.locator('audio').getAttribute('src')
    const at = await position(pc)
    await openPlayer(remote)
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await expect(
      details.getByRole('slider', { name: '音量', exact: true }),
    ).toBeVisible()
    const speed = await details.locator('.remote-speed').boundingBox()
    const volume = await details.locator('.remote-volume').boundingBox()
    expect(volume!.y).toBeGreaterThanOrEqual(speed!.y + speed!.height)
    expect(
      (await details
        .getByRole('slider', { name: '音量', exact: true })
        .boundingBox())!.width,
    ).toBeGreaterThan(170)
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(pc.locator('audio')).toHaveAttribute('src', source!)
    expect(await position(pc)).toBeGreaterThanOrEqual(at)
    const resetSpeed = details.getByRole('button', {
      name: '速度を100%に戻す',
      exact: true,
    })
    await expect(resetSpeed).toBeDisabled()
    await details
      .getByRole('button', { name: '速度を5%上げる', exact: true })
      .click()
    await expect
      .poll(() =>
        pc
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(1.05)
    await expect(resetSpeed).toBeEnabled()
    await resetSpeed.click()
    await expect(details.locator('.remote-speed strong')).toHaveText('100%')
    await expect
      .poll(() =>
        pc
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(1)
    await expect(pc.locator('audio')).toHaveAttribute('src', source!)
    expect(await paused(pc)).toBe(false)
    await remote.screenshot({
      path: 'test-results/remote-expanded-player-phone.png',
    })
    await details.getByRole('button', { name: '再生設定', exact: true }).click()
    const settings = remote.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(settings).toBeVisible()
    await settings
      .getByRole('button', { name: '再生設定を閉じる', exact: true })
      .click()
    await expect(details).toBeVisible()
    await remote.keyboard.press('Escape')
    await expect(details).not.toBeVisible()
    await expect(
      remote.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeFocused()
    await expect.poll(() => paused(pc)).toBe(false)
    await mini.getByRole('button', { name: '停止', exact: true }).click()
    await expect.poll(() => paused(pc)).toBe(true)
    await expect.poll(() => position(pc)).toBe(0)
    await openPlayer(remote)
    await remote.setViewportSize({ width: 820, height: 1050 })
    await expect(details).toHaveCount(0)
    const controls = remote.getByRole('contentinfo', { name: '再生操作' })
    await expect(
      controls.getByRole('slider', { name: '音量', exact: true }),
    ).toBeVisible()
    for (const size of [
      { width: 820, height: 1050 },
      { width: 1024, height: 900 },
      { width: 1024, height: 640 },
    ]) {
      await remote.setViewportSize(size)
      const speedRow = await controls.locator('.remote-speed').boundingBox()
      const volumeRow = await controls.locator('.remote-volume').boundingBox()
      expect(volumeRow!.y).toBeGreaterThanOrEqual(
        speedRow!.y + speedRow!.height,
      )
      expect(
        (await controls
          .getByRole('slider', { name: '音量', exact: true })
          .boundingBox())!.width,
      ).toBeGreaterThan(170)
      expect(
        await remote.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
    }
    await remote.setViewportSize({ width: 1024, height: 900 })
    await remote.screenshot({
      path: 'test-results/remote-wide-volume-tablet.png',
    })
    await remote.setViewportSize({ width: 320, height: 640 })
    await expect(
      remote.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeVisible()
    expect(
      (await remote
        .getByRole('contentinfo', { name: '再生操作' })
        .boundingBox())!.height,
    ).toBeLessThan(100)
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await openPlayer(remote)
    await expect(
      details.getByRole('button', { name: '速度を100%に戻す', exact: true }),
    ).toBeInViewport()
    expect(
      await details.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('remote groups open their albums on phones and portrait tablets keep the player beside the library', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.evaluate(async () => {
      const data = (await window.libraryApi.initialize()).library!
      for (const [name, title] of [
        ['スタンダード', 'Waltz'],
        ['ラテン', 'Rumba'],
        ['準備中', ''],
      ])
        await window.libraryApi.saveGroup(null, {
          name,
          albumIds: data.albums
            .filter((album) => album.title === title)
            .map((album) => album.id),
        })
    })
    await pc.reload()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const remote = await tablet(app, await showQR(pc), 'remote-groups')
    const errors: string[] = []
    remote.on('pageerror', (error) => errors.push(error.message))
    await remote.setViewportSize({ width: 390, height: 844 })
    await remote.getByRole('button', { name: 'グループ', exact: true }).click()
    await expect(remote.locator('.remote-groups > button')).toHaveCount(4)
    await remote.screenshot({ path: 'test-results/remote-groups-phone.png' })
    const search = remote.getByRole('searchbox')
    await search.fill('見つからない')
    await expect(
      remote.getByText('一致するグループがありません。'),
    ).toBeVisible()
    await search.fill('スタンダード')
    await expect(remote.locator('.remote-groups > button')).toHaveCount(1)
    await remote
      .getByRole('button', { name: 'スタンダード 1枚', exact: true })
      .click()
    await expect(
      remote.getByRole('heading', { name: 'スタンダード', exact: true }),
    ).toBeVisible()
    await expect(search).toHaveValue('')
    await expect(remote.locator('.remote-albums > button')).toHaveCount(1)
    await expect(
      remote.getByRole('button', { name: 'Rumba 2曲', exact: true }),
    ).toHaveCount(0)
    await search.fill('Rumba')
    await expect(remote.locator('.remote-albums > button')).toHaveCount(0)
    await remote
      .getByRole('button', { name: '検索をクリア', exact: true })
      .click()
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    await expect(remote.locator('.remote-track')).toHaveCount(2)
    expect(await paused(pc)).toBe(true)
    await remote
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    const source = await pc.locator('audio').getAttribute('src')
    await remote
      .getByRole('button', { name: 'グループに戻る', exact: true })
      .click()
    await expect(
      remote.getByRole('heading', { name: 'スタンダード', exact: true }),
    ).toBeVisible()
    await remote
      .getByRole('button', { name: 'グループ一覧', exact: true })
      .click()
    await remote
      .getByRole('button', { name: '準備中 0枚', exact: true })
      .click()
    await expect(
      remote.getByText('このグループにはアルバムがありません。'),
    ).toBeVisible()
    await remote
      .getByRole('button', { name: 'グループ一覧', exact: true })
      .click()
    for (const size of [
      { width: 700, height: 900 },
      { width: 744, height: 1133 },
      { width: 768, height: 1024 },
      { width: 820, height: 1180 },
      { width: 834, height: 1194 },
      { width: 1024, height: 1366 },
      { width: 820, height: 700 },
    ]) {
      await remote.setViewportSize(size)
      const catalogue = (await remote.locator('.remote-library').boundingBox())!
      const sidebar = (await remote.locator('.remote-listening').boundingBox())!
      expect(sidebar.x).toBeGreaterThanOrEqual(catalogue.x + catalogue.width)
      const volume = (await remote
        .getByRole('slider', { name: '音量', exact: true })
        .boundingBox())!
      expect(volume.width).toBeGreaterThan(170)
      expect(volume.y + volume.height).toBeLessThan(size.height)
      expect(volume.x).toBeGreaterThanOrEqual(sidebar.x)
      for (const button of await remote.locator('.remote-tabs button').all()) {
        const box = (await button.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(
          catalogue.x + catalogue.width,
        )
      }
      expect(
        await remote.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
    }
    await remote.setViewportSize({ width: 768, height: 1024 })
    await remote.screenshot({
      path: 'test-results/remote-groups-tablet-portrait.png',
    })
    await remote
      .getByRole('button', { name: 'ラテン 1枚', exact: true })
      .click()
    await remote.getByRole('button', { name: 'Rumba 2曲', exact: true }).click()
    await expect(remote.locator('.remote-track')).toHaveCount(2)
    await expect(pc.locator('audio')).toHaveAttribute('src', source!)
    expect(await paused(pc)).toBe(false)
    const volumeControl = remote.getByRole('slider', {
      name: '音量',
      exact: true,
    })
    const volumeBounds = (await volumeControl.boundingBox())!
    await volumeControl.click({
      position: { x: volumeBounds.width * 0.35, y: volumeBounds.height / 2 },
    })
    await expect
      .poll(() =>
        pc
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).volume),
      )
      .toBeCloseTo(0.35, 1)
    await expect
      .poll(async () => Number(await volumeControl.inputValue()))
      .toBeCloseTo(0.35, 1)
    await remote.screenshot({
      path: 'test-results/remote-group-tracks-tablet-portrait.png',
    })
    await remote.setViewportSize({ width: 320, height: 640 })
    await expect(
      remote.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeVisible()
    await remote.getByRole('button', { name: 'グループ', exact: true }).click()
    await expect(remote.locator('.remote-groups > button')).toHaveCount(4)
    expect(
      await remote.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    const watcher = await tablet(app, await showQR(pc), 'group-watcher', false)
    await watcher.setViewportSize({ width: 768, height: 1024 })
    await watcher.getByRole('button', { name: 'グループ', exact: true }).click()
    await watcher
      .getByRole('button', { name: '教室用 2枚', exact: true })
      .click()
    await expect(watcher.locator('.remote-albums > button')).toHaveCount(2)
    await watcher
      .getByRole('button', { name: 'Waltz 2曲', exact: true })
      .click()
    await expect(
      watcher.getByRole('button', { name: '01 Firstを再生', exact: true }),
    ).toBeDisabled()
    expect(await paused(pc)).toBe(false)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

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
import { openNativePlayerInfo } from '../helpers/player-info'
import { PORTABLE, server, stopServer } from '../helpers/portable-server'
import { portableLaunchUrl, readPortableLaunch } from '../../shared/portable'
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
      portableQrOnly: true,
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
let host: Awaited<ReturnType<typeof server>>
test.beforeAll(async () => {
  host = await server()
})
test.afterAll(async () => {
  await stopServer(host)
})

const connectPanel = (pc: Page) =>
  pc.getByRole('dialog', { name: '端末接続', exact: true })
const portableNetwork = (page: Page) => page.locator('#portable-network-status')
const permission = (pc: Page) =>
  connectPanel(pc).getByRole('checkbox', {
    name: /スマホでの再生・音源保存を許可/,
  })
const showQrButton = (pc: Page) =>
  connectPanel(pc).getByRole('button', {
    name: /^(QRコードを表示|端末を登録するQRコードを表示)$/,
  })
async function showQR(pc: Page) {
  const panel = connectPanel(pc)
  if (!(await panel.isVisible()))
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
  if (await showQrButton(pc).isVisible()) await showQrButton(pc).click()
  if (!(await permission(pc).isChecked())) await permission(pc).check()
  const qr = panel.getByRole('img', { name: 'PC・スマホ再生用QRコード' })
  await expect(qr).toBeVisible()
  return (await panel
    .locator('[data-portable-url]')
    .getAttribute('data-portable-url'))!
}
function localPcUrl(url: string) {
  const connection = new URL(readPortableLaunch(new URL(url).hash)!)
  connection.hostname = '127.0.0.1'
  return connection
}
function localPortableUrl(url: string) {
  const localLaunch = portableLaunchUrl(localPcUrl(url).href)
  return PORTABLE + new URL(localLaunch).hash
}
async function openOwnership(page: Page) {
  const opener = page.getByRole('button', { name: 'PCの操作権を開く' })
  await expect(opener).toBeVisible()
  await opener.click()
  return page.getByRole('dialog', {
    name: /^(PCの操作権|操作を解除しますか？|操作を引き継ぎますか？)$/,
  })
}
async function tablet(
  app: ElectronApplication,
  url: string,
  partition = 'portable-phone',
  takeControl = true,
  deviceName = '先生のスマホ',
) {
  const next = app.waitForEvent('window')
  await app.evaluate(
    async ({ BrowserWindow, session }, { url, partition }) => {
      session
        .fromPartition(partition)
        .setPermissionRequestHandler((_contents, permission, callback) =>
          callback(
            [
              'local-network-access',
              'local-network',
              'loopback-network',
            ].includes(permission),
          ),
        )
      const window = new BrowserWindow({
        width: 430,
        height: 844,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      await window.loadURL(url)
    },
    { url: localPortableUrl(url), partition },
  )
  const remote = await next
  const connection = remote.getByRole('dialog', {
    name: 'PC接続・登録',
    exact: true,
  })
  await expect(connection).toBeVisible()
  if (localPcUrl(url).hash) {
    await connection.getByLabel('端末名', { exact: true }).fill(deviceName)
    await connection
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
  }
  await expect(portableNetwork(remote)).toContainText('PC接続中')
  if (await connection.isVisible())
    await connection.getByRole('button', { name: 'ライブラリに戻る' }).click()
  if (takeControl) {
    const ownership = await openOwnership(remote)
    await ownership
      .getByRole('button', { name: '操作する', exact: true })
      .click()
    await expect(ownership).toHaveCount(0)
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

test('the PC offers only Portable registration and sends legacy bookmarks to Portable', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.setViewportSize({ width: 920, height: 640 })
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    await showQrButton(pc).click()
    const panel = connectPanel(pc)
    await expect(panel.locator('.remote-qr')).toHaveCount(0)
    await expect(
      panel.getByRole('button', { name: '初回登録用URLをコピー' }),
    ).toHaveCount(0)
    const url = await showQR(pc)
    await expect(panel.locator('.remote-qr')).toBeInViewport({ ratio: 1 })
    await expect(
      panel.getByRole('button', { name: '従来のリモコン', exact: true }),
    ).toHaveCount(0)
    await expect(
      panel.getByRole('checkbox', { name: 'QRコードをPortable版に統一' }),
    ).toHaveCount(0)
    const base = localPcUrl(url).origin
    const redirect = await fetch(base + '/remote.html', { redirect: 'manual' })
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe(portableLaunchUrl(base + '/'))
    await permission(pc).uncheck()
    await expect(panel.locator('.remote-qr')).toHaveCount(0)
    await expect(
      panel.getByRole('button', { name: '初回登録用URLをコピー' }),
    ).toHaveCount(0)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('desktop reload restores track information and both desktop and Portable restore library navigation', async () => {
  const { root, app, pc } = await setup()
  try {
    await pc.getByRole('button', { name: 'Waltz' }).click()
    await expect(pc.locator('.album-detail')).toBeVisible()
    const info = await openNativePlayerInfo(pc)
    await pc.reload()
    await expect(
      pc.getByRole('heading', { name: 'Waltz', exact: true }),
    ).toBeVisible()
    await expect(info).toBeVisible()
    expect(await paused(pc)).toBe(true)
    await info.getByRole('button', { name: '再生詳細を閉じる' }).click()
    await pc.reload()
    await expect(
      pc.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(info).toHaveCount(0)

    const remote = await tablet(app, await showQR(pc))
    await remote.getByRole('button', { name: 'グループ', exact: true }).click()
    await remote
      .getByRole('button', { name: '教室用 2枚', exact: true })
      .click()
    await remote.getByRole('button', { name: 'Waltz 2曲', exact: true }).click()
    const search = remote.getByRole('searchbox', { name: '曲・アルバムを検索' })
    await search.fill('First')
    await remote.reload()
    await expect(
      remote.getByRole('button', { name: 'グループに戻る' }),
    ).toBeVisible()
    await expect(search).toHaveValue('First')
    await expect(
      remote.getByRole('button', { name: '01 First Waltz', exact: true }),
    ).toBeVisible()
    await expect(
      remote.getByRole('button', { name: '02 Second Waltz', exact: true }),
    ).toHaveCount(0)
    expect(await paused(pc)).toBe(true)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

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
      .locator('.remote-track-title')
      .getByText('01 First', { exact: true })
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
    expect(copied).toBe(
      portableLaunchUrl(
        new URL(readPortableLaunch(new URL(url).hash)!).origin + '/',
      ),
    )
    await remote.goto(localPortableUrl(copied))
    await expect(portableNetwork(remote)).toContainText('PC接続中')
    await remote
      .getByRole('dialog', { name: 'PC接続・登録', exact: true })
      .getByRole('button', { name: 'ライブラリに戻る' })
      .click()
    await expect(
      remote.getByRole('button', { name: 'PCの操作権を開く' }),
    ).toHaveAccessibleDescription(/この端末で操作中/)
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
        speed: 245,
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
      .locator('.remote-track-title')
      .getByText('01 First', { exact: true })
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
      .getByRole('contentinfo', { name: '再生操作' })
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect(
      remote.getByRole('button', { name: '今すぐ再生', exact: true }),
    ).toBeVisible()
    expect(
      (await log()).entries.filter((item) => item.kind === 'play'),
    ).toHaveLength(0)
    await openPlayer(remote)
    await remote
      .getByRole('dialog', { name: '再生コントロール', exact: true })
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
    await details.getByRole('slider', { name: '再生位置' }).press('ArrowRight')
    const faster = details.getByRole('button', {
      name: '速度を5%上げる',
      exact: true,
    })
    await expect(details.locator('.remote-speed strong')).toHaveText('245%')
    await faster.click()
    await expect(details.locator('.remote-speed strong')).toHaveText('250%')
    await expect(faster).toBeDisabled()
    await expect(pc.locator('audio')).toHaveJSProperty('playbackRate', 2.5)
    await details
      .getByRole('button', { name: '再生速度 250%を変更' })
      .dblclick()
    const speedDialog = remote.getByRole('dialog', { name: '再生速度を入力' })
    await speedDialog.getByRole('textbox').fill('125')
    await expect(pc.locator('audio')).toHaveJSProperty('playbackRate', 2.5)
    await speedDialog.getByRole('button', { name: '125%で確定' }).click()
    await expect(pc.locator('audio')).toHaveJSProperty('playbackRate', 1.25)
    await details.getByRole('button', { name: '再生', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await log()).entries.filter((item) => item.kind === 'resume').length,
      )
      .toBe(1)
    await details.getByRole('button', { name: '停止', exact: true }).click()
    await closePlayer(remote)
    await (
      await openOwnership(remote)
    )
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await pc
      .getByRole('dialog', { name: '端末接続', exact: true })
      .getByRole('button', { name: '接続画面を閉じる', exact: true })
      .click()
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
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
    expect(text).toContain('250')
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
    await pc
      .getByRole('dialog', { name: 'ライブラリ管理', exact: true })
      .getByRole('button', { name: '設定を閉じる', exact: true })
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
    await pc
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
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
    await pc
      .getByRole('dialog', { name: 'ライブラリ管理', exact: true })
      .getByRole('button', { name: '設定を閉じる', exact: true })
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
    await pc
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
    await pc.getByRole('button', { name: '使用履歴', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '使用履歴', exact: true })
    await expect(panel.getByRole('alert')).toContainText('使用履歴を開けません')
    expect(await paused(pc)).toBe(false)
    await panel
      .getByRole('button', { name: '使用履歴を閉じる', exact: true })
      .click()
    await pc
      .getByRole('dialog', { name: 'ライブラリ管理', exact: true })
      .getByRole('button', { name: '設定を閉じる', exact: true })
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

test('PC and phone seek sliders preserve the current song, pause, and ownership', async () => {
  const { root, app, pc } = await setup()
  try {
    const info = await openNativePlayerInfo(pc)
    const pcSeek = info.getByRole('slider', { name: 'パネルの再生位置' })
    await expect(pcSeek).toBeDisabled()
    await expect(pc.getByRole('button', { name: /^5秒[戻進]/ })).toHaveCount(0)
    await pc.getByRole('button', { name: 'Waltz', exact: true }).click()
    await pc
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await pc.getByRole('button', { name: '一時停止', exact: true }).click()
    const src = await pc.locator('audio').getAttribute('src')
    await pcSeek.press('End')
    await expect.poll(() => position(pc)).toBe(120)
    await pcSeek.press('Home')
    await expect.poll(() => position(pc)).toBe(0)
    expect(await paused(pc)).toBe(true)

    const remote = await tablet(app, await showQR(pc), 'seek-slider')
    await remote.setViewportSize({ width: 320, height: 640 })
    await openPlayer(remote)
    const details = remote.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    const phoneSeek = details.getByRole('slider', { name: '再生位置' })
    await expect(phoneSeek).toBeInViewport()
    await expect(
      remote.getByRole('button', { name: /^5秒[戻進]/ }),
    ).toHaveCount(0)
    await phoneSeek.press('End')
    await expect.poll(() => position(pc)).toBe(120)
    await phoneSeek.press('Home')
    await expect.poll(() => position(pc)).toBe(0)
    expect(await paused(pc)).toBe(true)
    await expect(pc.locator('audio')).toHaveAttribute('src', src!)

    await closePlayer(remote)
    await (
      await openOwnership(remote)
    )
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await openPlayer(remote)
    await expect(phoneSeek).toBeDisabled()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('PC device management renames and revokes a Portable controller', async () => {
  const { root, app, pc } = await setup()
  try {
    const phone = await tablet(app, await showQR(pc))
    const panel = connectPanel(pc)
    await panel.getByRole('tab', { name: '登録端末（1台）' }).click()
    await panel
      .getByRole('button', { name: '先生のスマホの名前を変更' })
      .click()
    await panel
      .getByRole('textbox', { name: '新しい端末名' })
      .fill('先生のiPhone')
    await panel.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(pc.locator('.remote-lock-banner')).toContainText(
      '先生のiPhoneが操作中',
    )
    const ownership = await openOwnership(phone)
    await expect(ownership).toHaveAccessibleName('操作を解除しますか？')

    await panel
      .getByRole('button', { name: '先生のiPhoneの登録を解除' })
      .click()
    await panel
      .getByRole('button', { name: '登録を解除する', exact: true })
      .click()
    await expect(
      panel.getByRole('tab', { name: '登録端末（0台）' }),
    ).toBeVisible()
    await expect(portableNetwork(phone)).toContainText('PC未接続')
    await expect(pc.locator('.remote-lock-banner')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

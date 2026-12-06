import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import sharp from 'sharp'
const require = createRequire(import.meta.url)
const PORTABLE = 'http://localhost:4174/'
function silence() {
  const data = Buffer.alloc(44 + 8000 * 2 * 30)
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
async function server() {
  // Reuse only this workspace's static build; never stop a user-started server.
  const existing = await fetch(`${PORTABLE}sw.js`)
    .then((response) => (response.ok ? response.text() : null))
    .catch(() => null)
  if (
    existing !== null &&
    existing === (await readFile('out/portable/sw.js', 'utf8'))
  )
    return null
  const child = spawn(process.execPath, ['portable/scripts/serve.mjs'], {
    env: {
      ...process.env,
      PORTABLE_BASE: '/',
      PORTABLE_PORT: '4174',
      PORTABLE_HOST: '127.0.0.1',
      DANCE_PWA_CERT: '',
      DANCE_PWA_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>
      reject(new Error(`PWA test server exited: ${code}`)),
    )
    child.stdout!.on('data', (data) => {
      if (String(data).includes('Portable PWA:')) resolve()
    })
  })
  return child
}
async function stopServer(child: ChildProcess | null) {
  if (!child || child.exitCode !== null) return
  const ended = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  )
  child.kill()
  await ended
}
async function launch(profile: string) {
  return electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
}
async function portable(
  app: ElectronApplication,
  offline = false,
  url = PORTABLE,
) {
  await app.firstWindow()
  const next = app.waitForEvent('window')
  await app.evaluate(
    async ({ BrowserWindow, session }, { url, offline }) => {
      const partition = 'persist:portable-proof'
      session.fromPartition(partition).enableNetworkEmulation({ offline })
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
        height: 932,
        webPreferences: {
          partition,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: true,
        },
      })
      await window.loadURL(url)
    },
    { url, offline },
  )
  const page = await next
  page.on('dialog', (dialog) => void dialog.accept())
  if (!new URL(url).hash)
    await expect(
      page.getByRole('heading', { name: 'アルバム', exact: true }),
    ).toBeVisible()
  await expect(
    page.getByRole('status').filter({ hasText: 'オフライン利用可能' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '端末で再生', exact: true }),
  ).toBeEnabled()
  return page
}
async function storage(page: Page) {
  const toggle = page.getByRole('button', { name: '保存管理', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click()
}
async function openPlayer(page: Page) {
  const open = page.getByRole('button', { name: '再生詳細を開く', exact: true })
  if (await open.isVisible()) await open.click()
  return page.getByRole('dialog', { name: '再生コントロール', exact: true })
}
async function closePlayer(page: Page) {
  const close = page.getByRole('button', {
    name: '再生詳細を閉じる',
    exact: true,
  })
  if (await close.isVisible()) await close.click()
}
async function checkResponsiveLayout(page: Page, target: string) {
  for (const width of [320, 820]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true)
    await expect
      .poll(() =>
        page.locator('.remote-header').evaluate((header) =>
          [...header.children].every((child) => {
            const bounds = child.getBoundingClientRect()
            return bounds.left >= 0 && bounds.right <= innerWidth
          }),
        ),
      )
      .toBe(true)
    await page.screenshot({
      path: `.test-data/portable-${target}-${width}.png`,
    })
  }
  await page.setViewportSize({ width: 430, height: 932 })
}
const paused = (page: Page) =>
  page.locator('audio').evaluate((audio) => (audio as HTMLAudioElement).paused)
async function counts(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ tracks: number; media: number }>((resolve, reject) => {
        const req = indexedDB.open('dance-portable', 1)
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const tx = req.result.transaction(['tracks', 'media'])
          const tracks = tx.objectStore('tracks').count()
          const media = tx.objectStore('media').count()
          tx.oncomplete = () => {
            req.result.close()
            resolve({ tracks: tracks.result, media: media.result })
          }
        }
      }),
  )
}

test('portable shell and saved audio restart without network access, deduplicate files and never autoplay', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-offline-'))
  const profile = path.join(root, 'profile')
  let host: ChildProcess | null = await server()
  let app = await launch(profile)
  try {
    let page = await portable(app)
    await expect(
      page.getByRole('button', { name: 'アプリの更新を適用', exact: true }),
    ).not.toBeVisible()
    await storage(page)
    const file = {
      name: 'Lesson.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    }
    await page.locator('input[type=file]').setInputFiles(file)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await expect(
      page.getByRole('region', { name: '保存管理', exact: true }),
    ).toContainText(/1\s*曲を保存済み/)
    await page.locator('input[type=file]').setInputFiles(file)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Lesson 端末から取り込み', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '速度を5%上げる' })
      .click()
    await expect(await openPlayer(page)).toContainText('105%')
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '一時停止', exact: true })
      .click()
    await closePlayer(page)
    await page.locator('input[type=file]').setInputFiles({
      name: 'invalid.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from('not audio'),
    })
    await expect(page.getByRole('alert')).toContainText('MP3・M4A・WAV')
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.evaluate(() =>
      Object.defineProperty(navigator.storage, 'estimate', {
        configurable: true,
        value: async () => ({ usage: 1, quota: 1 }),
      }),
    )
    const extra = silence()
    extra[100] = 1
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'Full.wav', mimeType: 'audio/wav', buffer: extra })
    await expect(page.getByRole('alert')).toContainText('保存容量が不足')
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.evaluate(() =>
      Reflect.deleteProperty(navigator.storage, 'estimate'),
    )
    await checkResponsiveLayout(page, 'local')
    await page.screenshot({
      path: '.test-data/portable-local.png',
      fullPage: true,
    })
    await stopServer(host)
    host = null
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    await storage(page)
    await expect(
      page.getByRole('region', { name: '保存管理', exact: true }),
    ).toContainText(/1\s*曲を保存済み/)
    expect(await paused(page)).toBe(true)
    await app.close()
    app = await launch(profile)
    page = await portable(app, true)
    await storage(page)
    await expect(
      page.getByRole('region', { name: '保存管理', exact: true }),
    ).toContainText(/1\s*曲を保存済み/)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Lesson 端末から取り込み', exact: true })
      .click()
    await expect(await openPlayer(page)).toContainText('105%')
    expect(await paused(page)).toBe(true)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '停止', exact: true })
      .click()
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(0)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('one PWA controls PC audio, downloads and verifies a track, switches safely and preserves local audio on a corrupt transfer', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-bridge-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await pc.evaluate(() =>
      window.libraryApi.savePreferences({
        selectOnly: true,
        volume: 0,
        speed: 100,
        playbackMode: 'single',
      }),
    )
    await pc.reload()
    const source = path.join(root, 'Lesson')
    await mkdir(source, { recursive: true })
    await writeFile(path.join(source, '01 Demo.wav'), silence())
    await writeFile(
      path.join(source, 'cover.png'),
      await sharp({
        create: { width: 128, height: 128, channels: 3, background: '#6d5bd0' },
      })
        .png()
        .toBuffer(),
    )
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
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
    await expect(pc.locator('.album-card')).toHaveCount(1)
    await pc.evaluate(async () => {
      const data = (await window.libraryApi.initialize()).library!
      const entries = [1, 2].map(() => ({
        id: crypto.randomUUID(),
        trackId: data.albums[0].tracks[0].id,
      }))
      await window.libraryApi.saveGroup(null, {
        name: '教室用',
        albumIds: [data.albums[0].id],
      })
      await window.libraryApi.savePlaylist(null, {
        name: 'レッスン用',
        entries,
      })
      await window.libraryApi.saveQueue(entries)
    })
    await pc.reload()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await panel
      .getByRole('button', { name: 'QRコードを表示', exact: true })
      .click()
    await panel
      .getByRole('checkbox', { name: /スマホでの再生・音源保存を許可/ })
      .check()
    const original = await panel
      .locator('[data-remote-url]')
      .getAttribute('data-remote-url')
    const link = new URL(original!)
    link.hostname = '127.0.0.1'
    await expect(
      panel.getByRole('img', { name: 'PC・スマホ再生用QRコード', exact: true }),
    ).toBeVisible()
    for (const width of [920, 1280]) {
      await pc.setViewportSize({ width, height: width === 920 ? 640 : 860 })
      const layout = await panel.evaluate((element) => {
        const dialog = element.getBoundingClientRect()
        const footer = element
          .querySelector('.editor-actions')!
          .getBoundingClientRect()
        const qr = element.querySelector('.remote-qr')!.getBoundingClientRect()
        const content = element
          .querySelector('#remote-connect-panel')!
          .getBoundingClientRect()
        return {
          overflow: element.scrollWidth > element.clientWidth,
          footerInside:
            footer.bottom <= dialog.bottom && footer.top >= dialog.top,
          qrInside: qr.top >= content.top && qr.bottom <= content.bottom,
        }
      })
      expect(layout).toEqual({
        overflow: false,
        footerInside: true,
        qrInside: true,
      })
      await pc.screenshot({
        path: `.test-data/portable-connection-${width}.png`,
      })
    }
    const launchUrl = new URL(
      (await panel
        .locator('[data-portable-url]')
        .getAttribute('data-portable-url'))!,
    )
    expect(launchUrl.origin + launchUrl.pathname).toBe(
      'https://ryoran-ran.github.io/Elctron-MusicPlayer/',
    )
    const params = new URLSearchParams(launchUrl.hash.slice(1))
    params.set('pc', link.href)
    await panel
      .getByRole('button', { name: '初回登録用URLをコピー', exact: true })
      .click()
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
      launchUrl.href,
    )
    // Test the generated QR payload in the isolated local PWA, without publishing.
    const page = await portable(app, false, `${PORTABLE}#${params}`)
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      link.href,
    )
    expect(new URL(page.url()).hash).toBe('')
    expect(await paused(pc)).toBe(true)
    expect(await paused(page)).toBe(true)
    await expect(
      page.getByRole('button', { name: 'PCで再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(page.locator('.remote-network')).toContainText('接続中')
    await page.getByRole('button', { name: '操作する', exact: true }).click()
    await page.getByRole('button', { name: 'グループ', exact: true }).click()
    await page.getByRole('button', { name: '教室用 1枚', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Lesson 1曲', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'レッスン用 2曲', exact: true })
      .click()
    await expect(page.locator('.remote-track')).toHaveCount(2)
    await page.getByRole('button', { name: 'キュー', exact: true }).click()
    const firstEntry = await page
      .locator('.remote-track')
      .first()
      .getAttribute('data-queue-entry-id')
    await page
      .getByRole('button', { name: '01 Demoの操作', exact: true })
      .first()
      .click()
    await page.getByRole('button', { name: '下へ移動', exact: true }).click()
    await expect(page.locator('.remote-track').first()).not.toHaveAttribute(
      'data-queue-entry-id',
      firstEntry!,
    )
    await page.getByRole('button', { name: '再生設定', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '再生設定', exact: true })
    await settings
      .getByRole('spinbutton', { name: 'フェードアウトまでの再生時間（秒）' })
      .fill('180')
    await settings
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await expect
      .poll(() =>
        pc.evaluate(
          async () =>
            (await window.libraryApi.initialize()).preferences.fadeOutAfter,
        ),
      )
      .toBe(180)
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    const card = page.getByRole('button', { name: 'Lesson 1曲', exact: true })
    await expect(card.locator('img')).toHaveAttribute('src', /^blob:/)
    await card.click()
    await page
      .getByRole('button', { name: '01 Demo Lesson', exact: true })
      .click()
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    await expect(pc.locator('.remote-lock-banner')).toContainText(
      '持ち出し端末が操作中',
    )
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '速度を5%下げる', exact: true })
      .click()
    await expect
      .poll(() =>
        pc
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(0.95)
    await closePlayer(page)
    const operations = () =>
      pc.evaluate(
        async () =>
          (
            await window.libraryApi.getHistory({ query: '', category: 'all' })
          ).entries.filter((entry) =>
            ['play', 'pause', 'resume'].includes(entry.kind),
          ).length,
      )
    const beforeDisconnect = await operations()
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(page.locator('.remote-network')).toContainText('再接続')
    expect(await paused(pc)).toBe(false)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.locator('.remote-network')).toContainText('接続中', {
      timeout: 15000,
    })
    expect(await operations()).toBe(beforeDisconnect)
    expect(await paused(pc)).toBe(false)
    await closePlayer(page)
    await page.getByRole('button', { name: '01 Demoを端末へ保存' }).click()
    await expect(
      page.getByText('「01 Demo」を端末に保存しました。', { exact: true }),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    const switcher = page.getByRole('dialog', { name: '再生先の切り替え' })
    await switcher
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect(await paused(pc)).toBe(false)
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await switcher
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(true)
    await expect(pc.locator('.remote-lock-banner')).not.toBeVisible()
    await storage(page)
    await page.locator('input[type=file]').setInputFiles({
      name: 'Duplicate.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
    await page.getByRole('button', { name: 'Duplicateを端末から削除' }).click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await expect(
      page.getByRole('button', { name: '01 Demo Lesson', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Demo Lesson', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).defaultPlaybackRate),
    ).toBe(1)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await switcher
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect(page.locator('.remote-network')).toContainText('接続中')
    expect(await paused(page)).toBe(true)
    expect(await paused(pc)).toBe(true)
    await expect(
      page.getByRole('button', { name: '01 Demo Lesson', exact: true }),
    ).toBeVisible()
    await page.route('**/api/portable/audio/*?v=*', async (route) => {
      const data = silence()
      data[data.length - 1] = 255
      await route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        body: data,
        headers: { 'access-control-allow-origin': 'http://localhost:4174' },
      })
    })
    await page.getByRole('button', { name: '01 Demoを端末へ保存' }).click()
    await expect(page.getByRole('alert')).toContainText('音源の検証に失敗')
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.unroute('**/api/portable/audio/*?v=*')
    let finishTransfer!: () => void
    let transferRequested!: () => void
    const requested = new Promise<void>((resolve) => {
      transferRequested = resolve
    })
    const held = new Promise<void>((resolve) => {
      finishTransfer = resolve
    })
    await page.route('**/api/portable/audio/*?v=*', async (route) => {
      transferRequested()
      await held
      await route
        .fulfill({
          status: 200,
          contentType: 'audio/wav',
          body: silence(),
          headers: { 'access-control-allow-origin': 'http://localhost:4174' },
        })
        .catch(() => {})
    })
    await page.getByRole('button', { name: '01 Demoを端末へ保存' }).click()
    await requested
    await page.getByRole('button', { name: 'ダウンロードを中止' }).click()
    await expect(
      page.getByText(
        'ダウンロードを中止しました。完了前の音源は保存しません。',
      ),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    finishTransfer()
    await page.unroute('**/api/portable/audio/*?v=*')
    await checkResponsiveLayout(page, 'remote')
    await page.screenshot({
      path: '.test-data/portable-remote.png',
      fullPage: true,
    })
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('playback modes share the album view and download while connected, without sending local playback to the PC', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-destination-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await pc.evaluate(() =>
      window.libraryApi.savePreferences({
        selectOnly: true,
        volume: 0,
        speed: 100,
        playbackMode: 'single',
      }),
    )
    await pc.reload()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    const source = path.join(root, 'Shared')
    await mkdir(source)
    await writeFile(path.join(source, 'PC Song.wav'), silence())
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
    await expect(pc.locator('.album-card')).toHaveCount(1)
    const actualId = await pc.evaluate(
      async () =>
        (await window.libraryApi.initialize()).library!.albums[0].tracks[0].id,
    )
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await panel
      .getByRole('button', { name: 'QRコードを表示', exact: true })
      .click()
    await panel
      .getByRole('checkbox', { name: /スマホでの再生・音源保存を許可/ })
      .check()
    const link = new URL(
      (await panel
        .locator('[data-remote-url]')
        .getAttribute('data-remote-url'))!,
    )
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await storage(page)
    const data = silence()
    data[100] = 1
    // A pre-existing local ID must not accidentally address the same numeric PC ID.
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'Local.wav', mimeType: 'audio/wav', buffer: data })
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.getByRole('button', { name: '保存管理', exact: true }).click()
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(page.locator('.portable-toolbar-meta')).toContainText(
      'PC接続中',
    )
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Shared 1曲', exact: true }).click()
    const select = page.getByRole('button', {
      name: 'PC Song Shared',
      exact: true,
    })
    const save = page.getByRole('button', {
      name: 'PC Songを端末へ保存',
      exact: true,
    })
    await expect(select).toBeDisabled()
    await expect(save).toBeEnabled()
    const commands: { type: string; trackId?: number }[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/command')
        commands.push(request.postDataJSON())
    })
    await save.click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await expect(select).toBeEnabled()
    await select.click()
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    expect(await paused(pc)).toBe(true)
    expect(commands).toEqual([])
    await closePlayer(page)
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await page
      .getByRole('dialog', { name: '再生先の切り替え' })
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    // Keep the same album open; only the destination changes.
    await expect(select).toBeVisible()
    await expect(save).toBeEnabled()
    await page.getByRole('button', { name: '操作する', exact: true }).click()
    await select.click()
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(false)
    expect(await paused(page)).toBe(true)
    expect(commands.some((command) => command.trackId === actualId)).toBe(true)
    await closePlayer(page)
    await save.click()
    await expect(
      page.getByText('「PC Song」を端末に保存しました。', { exact: true }),
    ).toBeVisible()
    await expect(save).toBeEnabled()
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await page
      .getByRole('dialog', { name: '再生先の切り替え' })
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect(select).toBeVisible()
    await select.click()
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生', exact: true })
      .click()
    await closePlayer(page)
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(page.locator('.portable-toolbar-meta')).toContainText(
      'PC未接続',
    )
    await expect(save).toBeDisabled()
    expect(await paused(page)).toBe(false)
    expect(await paused(pc)).toBe(true)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(save).toBeEnabled()
    expect(await paused(page)).toBe(false)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '停止', exact: true })
      .click()
    await closePlayer(page)
    await page.reload()
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.portable-toolbar-meta')).toContainText(
      'PC接続中',
    )
    expect(await paused(page)).toBe(true)
    await page.getByRole('button', { name: 'Shared 1曲', exact: true }).click()
    await expect(save).toBeEnabled()
    await checkResponsiveLayout(page, 'shared')
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

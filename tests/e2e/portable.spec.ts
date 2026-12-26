import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
  type Request,
} from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rename,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import sharp from 'sharp'
import QRCode from 'qrcode'
import {
  BlobWriter,
  Uint8ArrayReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import { withPortableAlbum } from '../../electron/main/services/portable-album-transfer'
import { portableLaunchUrl, readPortableLaunch } from '../../shared/portable'
import { X509Certificate, createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createTestCA } from '../helpers/certificate'
import { expectFixedEditorFooter } from '../helpers/editor-footer'
import { PORTABLE, server, stopServer } from '../helpers/portable-server'
const require = createRequire(import.meta.url)

function pcInvitation(portableUrl: string) {
  return new URL(readPortableLaunch(new URL(portableUrl).hash)!)
}

test('PC exports a public CA, cancels without saving, offers native sharing on Mac and recovers from missing certificates', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-share-ui-'))
  let app: ElectronApplication | undefined
  try {
    const { cert, key } = await createTestCA(root, 'Dance Music share test')
    const ca = new X509Certificate(await readFile(cert))
    app = await launch(path.join(root, 'profile'), {
      DANCE_REMOTE_CA: cert,
      DANCE_REMOTE_CERT: cert,
      DANCE_REMOTE_KEY: key,
    })
    const pc = await app.firstWindow()
    await pc.setViewportSize({ width: 920, height: 640 })
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await panel.locator('summary', { hasText: '端末接続用の証明書' }).click()
    await expect(panel.locator('.remote-certificate')).toContainText(
      ca.fingerprint256,
    )
    const save = panel.getByRole('button', {
      name: '証明書を保存…',
      exact: true,
    })
    const file = path.join(root, 'exported.cer')
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
    })
    await save.click()
    await expect(save).toBeEnabled()
    await expect(
      panel.locator('.remote-certificate [role="status"]'),
    ).toHaveCount(0)
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, file)
    await save.click()
    await expect(
      panel.locator('.remote-certificate [role="status"]'),
    ).toContainText('証明書を保存しました')
    expect(await readFile(file)).toEqual(ca.raw)
    const share = panel.getByRole('button', {
      name: 'Macの共有メニュー…',
      exact: true,
    })
    if (process.platform === 'darwin') {
      // Exercise ShareMenu creation without sending to anyone.
      await app.evaluate(({ ShareMenu }) => {
        Reflect.set(globalThis, 'certificateShareCalls', 0)
        ShareMenu.prototype.popup = function (options) {
          Reflect.set(
            globalThis,
            'certificateShareCalls',
            Reflect.get(globalThis, 'certificateShareCalls') + 1,
          )
          options?.callback?.()
        }
      })
      for (const expectedCalls of [1, 2]) {
        await share.click()
        await expect
          .poll(() =>
            app!.evaluate(() =>
              Reflect.get(globalThis, 'certificateShareCalls'),
            ),
          )
          .toBe(expectedCalls)
        await expect(share).toBeEnabled()
      }
      const profile = await app.evaluate(({ app }) => app.getPath('userData'))
      expect(
        await readFile(
          path.join(
            profile,
            'remote-public-certificates',
            ca.fingerprint256.replace(/:/g, ''),
            'Dance-Music-Local-CA.cer',
          ),
        ),
      ).toEqual(ca.raw)
    } else {
      await expect(share).toHaveCount(0)
    }
    await save.scrollIntoViewIfNeeded()
    const layout = await panel.evaluate((element) => {
      const dialog = element.getBoundingClientRect()
      const footer = element
        .querySelector('.editor-actions')!
        .getBoundingClientRect()
      const button = element
        .querySelector('.remote-certificate button')!
        .getBoundingClientRect()
      const content = element
        .querySelector('#remote-connect-panel')!
        .getBoundingClientRect()
      return {
        overflow: element.scrollWidth > element.clientWidth,
        footerInside:
          footer.top >= dialog.top && footer.bottom <= dialog.bottom,
        shareInside:
          button.top >= content.top && button.bottom <= content.bottom,
      }
    })
    expect(layout).toEqual({
      overflow: false,
      footerInside: true,
      shareInside: true,
    })
    await pc.screenshot({ path: '.test-data/remote-certificate-share.png' })
    await rm(cert)
    await save.click()
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(save).toBeEnabled()
    await panel.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(panel).not.toBeVisible()
  } finally {
    await app?.close()
    await rm(root, { recursive: true, force: true })
  }
})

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
async function launch(
  profile: string,
  environment: Record<string, string> = {},
) {
  return electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      DANCE_REMOTE_CA: '',
      DANCE_REMOTE_CERT: '',
      DANCE_REMOTE_KEY: '',
      ...environment,
    },
  })
}
async function portable(
  app: ElectronApplication,
  offline = false,
  url = PORTABLE,
  partition = 'persist:portable-proof',
) {
  await app.firstWindow()
  const next = app.waitForEvent('window')
  await app.evaluate(
    async ({ BrowserWindow, session }, { url, offline, partition }) => {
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
    { url, offline, partition },
  )
  const page = await next
  page.on('dialog', (dialog) => void dialog.accept())
  if (new URL(url).hash) {
    await expect(connectionScreen(page)).toBeVisible()
  } else {
    await expect(
      page.getByRole('heading', { name: 'アルバム', exact: true }),
    ).toBeVisible()
    const drawer = await menu(page)
    await expect(
      drawer.getByRole('status').filter({ hasText: 'オフライン利用可能' }),
    ).toBeVisible()
    await closeMenu(page)
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toBeEnabled()
  }
  return page
}
async function menu(page: Page) {
  const drawer = page.getByRole('dialog', { name: 'メニュー', exact: true })
  if (!(await drawer.isVisible())) {
    await closeMenu(page)
    await page
      .locator('.remote-header')
      .getByRole('button', { name: /^(メニューを開く|接続・管理)$/ })
      .click()
  }
  return drawer
}
async function closeMenu(page: Page) {
  const close = page.getByRole('button', {
    name: /^(メニューを閉じる|ライブラリに戻る)$/,
  })
  if (await close.isVisible()) await close.click()
}
const connectionScreen = (page: Page) =>
  page.getByRole('dialog', { name: 'PC接続・登録', exact: true })
const networkStatus = (page: Page) => page.locator('#portable-network-status')
async function connectionPage(page: Page) {
  const screen = connectionScreen(page)
  if (!(await screen.isVisible()))
    await (
      await menu(page)
    )
      .getByRole('button', { name: 'PC接続・登録', exact: true })
      .click()
  return screen
}
async function importMusic(page: Page) {
  const screen = page.getByRole('dialog', {
    name: '音源を取り込む',
    exact: true,
  })
  if (!(await screen.isVisible()))
    await (
      await menu(page)
    )
      .getByRole('button', { name: '音源を取り込む', exact: true })
      .click()
  return screen
}
const audioInput = (screen: Locator) =>
  screen.locator('input[type=file][accept^=".mp3,.m4a,.wav"]')
async function importAudioFiles(
  page: Page,
  files: Parameters<Locator['setInputFiles']>[0],
) {
  const screen = await importMusic(page)
  const picker = screen.getByRole('button', {
    name: '音源・ZIPを選ぶ',
    exact: true,
  })
  await expect(picker).toBeEnabled()
  await audioInput(screen).setInputFiles(files)
  await screen.getByRole('button', { name: '取り込む', exact: true }).click()
  await expect(picker).toBeEnabled()
}
async function claim(page: Page) {
  await menu(page)
  await page.getByRole('button', { name: '操作する', exact: true }).click()
  await closeMenu(page)
}
async function storage(page: Page) {
  const screen = page.getByRole('dialog', { name: '保存管理', exact: true })
  if (!(await screen.isVisible()))
    await (
      await menu(page)
    )
      .getByRole('button', { name: '保存管理', exact: true })
      .click()
  return screen
}
async function trackMenu(page: Page, title: string) {
  const button = page
    .getByRole('button', { name: `${title}の操作`, exact: true })
    .first()
  const details = button.locator('..')
  if ((await details.getAttribute('open')) === null) await button.click()
  return details.locator('.remote-track-menu')
}
const deleteConfirmation = (page: Page) =>
  page.getByRole('dialog', { name: '端末から削除しますか？', exact: true })
async function confirmSavedDeletion(page: Page, accept = true) {
  await deleteConfirmation(page)
    .getByRole('button', {
      name: accept ? '削除する' : 'キャンセル',
      exact: true,
    })
    .click()
}
async function downloadTrack(page: Page, title: string) {
  await (
    await trackMenu(page, title)
  )
    .getByRole('button', { name: `${title}を端末へ保存`, exact: true })
    .click()
}
async function albumMenu(page: Page, title: string) {
  const button = page.getByRole('button', {
    name: `${title}のアルバム操作`,
    exact: true,
  })
  const details = button.locator('..')
  if ((await details.getAttribute('open')) === null) await button.click()
  return details.locator('.remote-track-menu')
}
async function otherAlbumMenu(page: Page, title: string) {
  const menu = await albumMenu(page, title)
  await menu.getByRole('button', { name: 'その他の操作', exact: true }).click()
  return menu
}
async function downloadAlbum(page: Page, title: string) {
  await (
    await albumMenu(page, title)
  )
    .getByRole('button', { name: `${title}を端末へまとめて保存`, exact: true })
    .click()
}
async function exportSavedZip(
  app: ElectronApplication,
  menu: Locator,
  file: string,
) {
  await expect(menu.getByRole('button', { name: 'CSVを書き出す' })).toHaveCount(
    0,
  )
  await app.evaluate(({ session }, file) => {
    session
      .fromPartition('persist:portable-proof')
      .once('will-download', (_event, item) => item.setSavePath(file))
  }, file)
  await menu.getByRole('button', { name: /ZIP.*書き出す/ }).click()
  await expect
    .poll(async () => (await readFile(file).catch(() => null))?.length ?? 0)
    .toBeGreaterThan(0)
  return withPortableAlbum(
    file,
    new AbortController().signal,
    (manifest) => manifest,
  )
}
function trackTitle(page: Page, title: string) {
  return page.locator('.remote-track-title').filter({
    has: page.getByText(title, { exact: true }),
  })
}
async function expectAlbumSearchPosition(page: Page) {
  const library = page.locator('.remote-library')
  const [heading, search, firstTrack] = await Promise.all([
    library.locator('.remote-album-heading').boundingBox(),
    library.locator('.remote-search').boundingBox(),
    library.locator('.remote-track').first().boundingBox(),
  ])
  expect(search!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height)
  expect(search!.y + search!.height).toBeLessThanOrEqual(firstTrack!.y)
}
async function selectAndStart(page: Page, title: string) {
  await trackTitle(page, title).click()
  await page
    .locator('.remote-player')
    .getByRole('button', { name: '再生', exact: true })
    .click()
}
async function openPlayer(page: Page) {
  const dialog = page.getByRole('dialog', {
    name: '再生コントロール',
    exact: true,
  })
  if (!(await dialog.isVisible())) {
    // Resizing updates React's compact player on the next render.
    const open = page.getByRole('button', {
      name: '再生詳細を開く',
      exact: true,
    })
    await expect(open).toBeVisible()
    await open.click()
  }
  return dialog
}
async function closePlayer(page: Page) {
  const close = page.getByRole('button', {
    name: '再生詳細を閉じる',
    exact: true,
  })
  if (await close.isVisible()) await close.click()
}
async function checkResponsiveLayout(page: Page, target: string) {
  for (const width of [320, 820, 1440]) {
    await page.setViewportSize({ width, height: 1000 })
    if (width >= 1100)
      await expect(page.locator('.remote-shell')).toHaveClass(
        /portable-desktop/,
      )
    else
      await expect(page.locator('.remote-shell')).not.toHaveClass(
        /portable-desktop/,
      )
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

test('desktop settings open a separate built Portable preview, reuse sizes and preserve isolated storage without stopping playback', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-preview-'))
  const app = await launch(path.join(root, 'profile'))
  const occupied = createHttpServer()
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await expect(
      pc
        .locator('.sidebar-bottom')
        .getByRole('button', { name: 'バックアップ', exact: true }),
    ).toHaveCount(0)
    await expect(
      pc
        .locator('.sidebar-bottom')
        .getByRole('button', { name: '使用履歴', exact: true }),
    ).toHaveCount(0)
    const album = path.join(root, 'PC Album')
    await mkdir(album)
    await writeFile(path.join(album, 'PC Song.wav'), silence())
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      })
    }, album)
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    const initial = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    await pc.setViewportSize({ width: 920, height: 640 })
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    const settings = pc.getByRole('dialog', { name: '設定', exact: true })
    const displayEntry = settings.getByRole('button', {
      name: '表示設定',
      exact: true,
    })
    const libraryEntry = settings.getByRole('button', {
      name: 'ライブラリ管理',
      exact: true,
    })
    const previewEntry = settings.getByRole('button', {
      name: 'Portable版のテスト画面',
      exact: true,
    })
    await expect(settings.getByRole('switch')).toHaveCount(0)
    await expect(
      settings.getByRole('button', { name: 'テスト画面を開く', exact: true }),
    ).toHaveCount(0)
    await pc.screenshot({ path: '.test-data/desktop-settings.png' })
    await displayEntry.click()
    const display = pc.getByRole('dialog', { name: '表示設定', exact: true })
    await expect(
      display.getByRole('heading', { name: '表示設定', exact: true }),
    ).toBeFocused()
    await expect(
      display.getByRole('switch', { name: 'タグを優先', exact: true }),
    ).toBeInViewport({ ratio: 1 })
    await pc.keyboard.press('Escape')
    await expect(displayEntry).toBeFocused()
    await libraryEntry.click()
    const management = pc.getByRole('dialog', {
      name: 'ライブラリ管理',
      exact: true,
    })
    await expect(
      management.getByRole('button', { name: 'バックアップ', exact: true }),
    ).toBeEnabled()
    await expect(
      management.getByRole('button', { name: '使用履歴', exact: true }),
    ).toBeEnabled()
    await expect(
      management.getByRole('switch', {
        name: 'その他のタグ候補を表示',
        exact: true,
      }),
    ).toBeInViewport({ ratio: 1 })
    await management.getByRole('button', { name: '設定一覧に戻る' }).click()
    await expect(libraryEntry).toBeFocused()
    await previewEntry.click()
    const testScreen = pc.getByRole('dialog', {
      name: 'Portable版のテスト画面',
      exact: true,
    })
    const open = testScreen.getByRole('button', {
      name: 'テスト画面を開く',
      exact: true,
    })
    await open.scrollIntoViewIfNeeded()
    await expect(open).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() =>
        testScreen
          .locator('.settings-body')
          .evaluate((body) => body.scrollWidth <= body.clientWidth),
      )
      .toBe(true)
    const profilePath = await app.evaluate(({ app }) => app.getPath('userData'))
    const port =
      49152 +
      (createHash('sha256').update(profilePath).digest().readUInt16BE(0) %
        16384)
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject)
      occupied.listen(port, '127.0.0.1', resolve)
    })
    await open.click()
    await expect(testScreen.getByRole('alert')).toContainText(
      '待ち受けを開始できません',
    )
    await expect(open).toBeEnabled()
    expect(app.windows()).toHaveLength(1)
    await new Promise<void>((resolve) => occupied.close(() => resolve()))
    const [preview] = await Promise.all([
      app.waitForEvent('window'),
      open.click(),
    ])
    preview.on('dialog', (dialog) => void dialog.accept())
    await expect(
      preview.getByRole('heading', { name: 'アルバム', exact: true }),
    ).toBeVisible()
    const previewOrigin = new URL(preview.url()).origin
    expect(new URL(previewOrigin).hostname).toBe('127.0.0.1')
    expect(
      await preview.evaluate(() => ({
        api: typeof window.libraryApi,
        node: typeof Reflect.get(window, 'require'),
      })),
    ).toEqual({ api: 'undefined', node: 'undefined' })
    await expect.poll(() => preview.evaluate(() => innerWidth)).toBe(430)
    await expect(app.windows()).toHaveLength(2)
    expect(
      await preview.evaluate(async () => (await fetch('/package.json')).status),
    ).toBe(404)
    await expect.poll(() => counts(preview)).toEqual({ tracks: 6, media: 6 })
    await expect(preview.locator('.remote-albums img')).toHaveCount(2)
    await expect(
      preview.locator('.remote-albums .remote-audio-source'),
    ).toHaveText(['サンプル音源', 'サンプル音源'])
    expect(await paused(preview)).toBe(true)
    await expect(
      preview.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toBeEnabled()
    await preview.screenshot({
      path: '.test-data/portable-preview-samples.png',
    })
    await app.evaluate(({ BrowserWindow }, url) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL() === url)
        ?.webContents.setAudioMuted(true)
    }, preview.url())
    await preview
      .getByRole('button', { name: 'サンプル・スタンダード 3曲', exact: true })
      .click()
    const song = trackTitle(preview, '01 ワルツ')
    const row = song.locator('..')
    const duration = row.locator('.remote-duration')
    const bpm = row.locator('.track-bpm')
    const setTrackDisplay = async (name: 'タグを優先' | '曲名を優先') => {
      await (
        await menu(preview)
      )
        .getByRole('button', { name: '表示設定', exact: true })
        .click()
      const display = preview.getByRole('dialog', {
        name: '表示設定',
        exact: true,
      })
      const choice = display.getByRole('button', { name, exact: true })
      await choice.click()
      await expect(choice).toHaveAttribute('aria-pressed', 'true')
      await display.getByRole('button', { name: 'ライブラリに戻る' }).click()
    }
    await expect(song.locator('strong')).toHaveText('01 ワルツ')
    await expect(duration).not.toBeVisible()
    await expect(bpm).toHaveCount(0)
    await expect(song.locator('.remote-track-time')).toBeVisible()
    await setTrackDisplay('タグを優先')
    await expect(
      preview.getByRole('heading', { name: 'サンプル・スタンダード' }),
    ).toBeVisible()
    await expect(
      preview
        .getByRole('navigation', { name: '音楽一覧' })
        .getByRole('button', { name: 'タグ', exact: true }),
    ).toHaveCount(0)
    await expect(song.locator('strong')).toHaveText('ワルツ')
    const originalTitle = song.locator('.track-tag-name')
    const tagCount = song.locator('.track-tag-summary')
    await expect(originalTitle).toHaveText('01 ワルツ')
    await expect(song.locator('.track-other-tag')).toHaveCount(0)
    await expect(tagCount).toHaveText('タグ1件')
    const taggedRowHeight = (await row.boundingBox())!.height
    const trackLabel = song.locator('.remote-track-label')
    await trackLabel.evaluate((label) =>
      label.style.setProperty('max-width', '130px'),
    )
    const [titleBounds, countBounds] = await Promise.all([
      originalTitle.boundingBox(),
      tagCount.boundingBox(),
    ])
    expect(titleBounds!.x + titleBounds!.width).toBeLessThan(countBounds!.x)
    expect(titleBounds!.y + titleBounds!.height / 2).toBeCloseTo(
      countBounds!.y + countBounds!.height / 2,
      0,
    )
    expect((await row.boundingBox())!.height).toBeCloseTo(taggedRowHeight, 0)
    await trackLabel.evaluate((label) =>
      label.style.removeProperty('max-width'),
    )
    await expect(duration).toBeVisible()
    await expect(duration).toHaveText('0:30')
    await expect(duration).toHaveCSS('font-size', '16px')
    await expect(bpm).toHaveText('90 BPM')
    await expect(song.locator('.remote-duration')).toBeVisible()
    await expect(song.locator('.track-bpm')).toBeVisible()
    await expect(song).toHaveAccessibleDescription(/90 BPM.*0:30/)
    await (
      await menu(preview)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    const tempoSettings = preview.getByRole('dialog', {
      name: '表示設定',
      exact: true,
    })
    const mpm = tempoSettings.getByRole('radio', { name: 'MPM 小節/分' })
    await mpm.click()
    await expect(mpm).toBeChecked()
    await tempoSettings
      .getByRole('button', { name: 'ライブラリに戻る' })
      .click()
    await expect(bpm).toHaveText('30 MPM')
    for (const width of [320, 800, 430]) {
      await app.evaluate(
        ({ BrowserWindow }, { url, width }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.webContents.getURL() === url,
          )!
          window.setContentSize(width, window.getContentSize()[1])
        },
        { url: preview.url(), width },
      )
      await expect.poll(() => preview.evaluate(() => innerWidth)).toBe(width)
      const [tempoBox, timeBox, buttonBox, menuBox] = await Promise.all([
        bpm.boundingBox(),
        duration.boundingBox(),
        song.boundingBox(),
        row.locator('.remote-track-actions summary').boundingBox(),
      ])
      expect(tempoBox!.x + tempoBox!.width).toBeLessThan(timeBox!.x)
      expect(timeBox!.x + timeBox!.width).toBeLessThanOrEqual(
        buttonBox!.x + buttonBox!.width,
      )
      expect(buttonBox!.x + buttonBox!.width).toBeLessThan(menuBox!.x)
    }
    expect((await bpm.boundingBox())!.x).toBeLessThan(
      (await duration.boundingBox())!.x,
    )
    const sourceIcon = row.locator('.remote-track-source')
    expect((await duration.boundingBox())!.x).toBeLessThan(
      (await sourceIcon.boundingBox())!.x,
    )
    await preview.screenshot({
      path: '.test-data/portable-tag-priority-compact.png',
    })
    await (
      await trackMenu(preview, '01 ワルツ')
    )
      .getByRole('button', { name: 'その他のタグ', exact: true })
      .click()
    const trackTags = preview.getByRole('dialog', {
      name: 'その他のタグ',
      exact: true,
    })
    await expect(trackTags.getByRole('listitem')).toHaveText('サンプル')
    await trackTags
      .getByRole('button', { name: 'その他のタグを閉じる' })
      .click()
    // Selection and search still use the original song.
    await preview
      .getByRole('button', {
        name: '曲名・種目・テンポで絞り込む',
        exact: true,
      })
      .click()
    const albumSearch = preview.getByRole('dialog', {
      name: 'アルバム内を絞り込む',
    })
    await albumSearch.getByRole('searchbox').fill('01 ワルツ')
    await albumSearch.getByRole('button', { name: '適用', exact: true }).click()
    await expect(preview.locator('.remote-track')).toHaveCount(1)
    const setPreviewOffline = (offline: boolean) =>
      app.evaluate(
        ({ BrowserWindow }, { url, offline }) => {
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL() === url)!
            .webContents.session.enableNetworkEmulation({ offline })
        },
        { url: preview.url(), offline },
      )
    await setPreviewOffline(true)
    await preview.reload()
    await expect(song.locator('strong')).toHaveText('ワルツ')
    await expect(bpm).toHaveText('30 MPM')
    await expect(preview.locator('.remote-track')).toHaveCount(1)
    expect(await paused(preview)).toBe(true)
    await song.locator('.track-bpm').click()
    await expect.poll(() => paused(preview)).toBe(false)
    await expect
      .poll(() =>
        preview
          .locator('audio')
          .evaluate((a) => (a as HTMLAudioElement).duration),
      )
      .toBe(30)
    const miniTrack = preview.getByRole('button', {
      name: '再生詳細を開く',
      exact: true,
    })
    await expect(miniTrack.locator('strong')).toHaveText('ワルツ')
    await expect(miniTrack.locator('small')).toHaveText('01 ワルツ')
    await expect(miniTrack.locator('.playback-next')).toHaveCount(0)
    const playerDetails = await openPlayer(preview)
    await expect(
      playerDetails.getByRole('heading', { name: 'ワルツ', exact: true }),
    ).toBeVisible()
    await expect(
      playerDetails.locator('.remote-player-detail-original-title'),
    ).toHaveText('01 ワルツ')
    await expect(playerDetails.locator('.track-bpm')).toHaveText('30 MPM')
    await expect(
      playerDetails.locator(
        '.remote-player-detail-tags .track-other-tag:visible',
      ),
    ).toHaveText('サンプル')
    const playerControls = playerDetails.locator(
      '.remote-player-detail-controls',
    )
    const controlsTop = (await playerControls.boundingBox())!.y
    await closePlayer(preview)
    await setTrackDisplay('曲名を優先')
    await expect(song.locator('strong')).toHaveText('01 ワルツ')
    await expect(duration).not.toBeVisible()
    await expect(bpm).toHaveCount(0)
    await expect(miniTrack.locator('strong')).toHaveText('01 ワルツ')
    await expect(miniTrack.locator('small')).toHaveText(
      'サンプル・スタンダード',
    )
    await openPlayer(preview)
    await expect(
      playerDetails.getByRole('heading', { name: '01 ワルツ', exact: true }),
    ).toBeVisible()
    await expect(
      playerDetails.locator(
        '.remote-player-detail-tags .track-other-tag:visible',
      ),
    ).toHaveText(['ワルツ', 'サンプル'])
    expect((await playerControls.boundingBox())!.y).toBeCloseTo(controlsTop, 0)
    const playbackTempo = playerDetails.locator('.track-bpm')
    await expect(playbackTempo).toHaveText('30 MPM')
    const slower = playerDetails.getByRole('button', { name: '速度を5%下げる' })
    await slower.click()
    await expect(playbackTempo).toHaveText('30 → 28.5 MPM')
    await slower.click()
    await expect(playbackTempo).toHaveText('30 → 27 MPM')
    const adjustedTempo = playbackTempo.locator('.track-bpm-adjusted')
    await preview.emulateMedia({ colorScheme: 'light' })
    await expect(adjustedTempo).toHaveCSS('color', 'rgb(29, 78, 216)')
    await preview.emulateMedia({ colorScheme: 'dark' })
    await expect(adjustedTempo).toHaveCSS('color', 'rgb(155, 188, 255)')
    await preview.emulateMedia({ colorScheme: null })
    await playerDetails
      .getByRole('button', { name: '速度を100%に戻す' })
      .click()
    await expect(playbackTempo).toHaveText('30 MPM')
    await expect(adjustedTempo).toHaveCount(0)
    expect(await paused(preview)).toBe(false)
    await setPreviewOffline(false)
    await closePlayer(preview)
    await (
      await trackMenu(preview, '01 ワルツ')
    )
      .getByRole('button', { name: '01 ワルツを端末内から削除', exact: true })
      .click()
    await confirmSavedDeletion(preview)
    await expect.poll(() => counts(preview)).toEqual({ tracks: 5, media: 5 })
    await preview.getByRole('button', { name: 'アルバム', exact: true }).click()
    await importMusic(preview)
    const data = silence()
    data[100] = 7
    await importAudioFiles(preview, {
      name: 'Preview.wav',
      mimeType: 'audio/wav',
      buffer: data,
    })
    await expect.poll(() => counts(preview)).toEqual({ tracks: 6, media: 6 })
    await closeMenu(preview)
    await preview
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await setTrackDisplay('タグを優先')
    await expect(trackTitle(preview, 'Preview').locator('strong')).toHaveText(
      'Preview',
    )
    const untaggedRow = trackTitle(preview, 'Preview').locator('..')
    await expect(untaggedRow).not.toHaveClass(/portable-track-tag-priority/)
    await expect(untaggedRow.locator('.track-tag-summary')).toHaveCount(0)
    await expect(untaggedRow.locator('.remote-duration')).toBeVisible()
    expect((await untaggedRow.boundingBox())!.height).toBeCloseTo(
      taggedRowHeight,
      0,
    )
    await preview
      .getByRole('button', { name: 'Preview 端末から取り込み', exact: true })
      .click()
    await expect.poll(() => paused(preview)).toBe(false)
    await expect(miniTrack.locator('strong')).toHaveText('Preview')
    await expect(miniTrack.locator('small, .playback-next')).toHaveCount(0)
    const audio = await preview
      .locator('audio')
      .evaluate((a) => (a as HTMLAudioElement).currentSrc)
    for (const [size, width] of [
      ['tablet', 820],
      ['desktop', 1280],
    ] as const) {
      await pc.bringToFront()
      await testScreen
        .getByRole('combobox', { name: 'テスト画面の表示サイズ' })
        .selectOption(size)
      await open.click()
      await expect.poll(() => preview.evaluate(() => innerWidth)).toBe(width)
      expect(app.windows()).toHaveLength(2)
      expect(await paused(preview)).toBe(false)
      expect(
        await preview
          .locator('audio')
          .evaluate((a) => (a as HTMLAudioElement).currentSrc),
      ).toBe(audio)
    }
    const desktopBar = preview.getByRole('contentinfo', { name: '再生操作' })
    expect((await desktopBar.boundingBox())!.height).toBeLessThan(90)
    await desktopBar.getByRole('button', { name: '再生詳細を開く' }).click()
    const trackInfo = preview.getByRole('dialog', { name: '曲の情報' })
    await expect(
      trackInfo.getByRole('heading', { name: 'Preview' }),
    ).toBeVisible()
    expect(await paused(preview)).toBe(false)
    await closePlayer(preview)
    expect(await paused(pc)).toBe(true)
    const pcData = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(pcData.albums).toEqual(initial.albums)
    await pc.bringToFront()
    await testScreen
      .getByRole('button', { name: '設定を閉じる', exact: true })
      .click()
    await expect(
      pc.getByRole('button', { name: '設定', exact: true }),
    ).toBeFocused()
    // Register through the ordinary PWA API, without granting control or IPC.
    const status = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return window.libraryApi.setPortableRemoteEnabled(true)
    })
    const connection = pcInvitation(status.portableConnections[0].url)
    connection.hostname = '127.0.0.1'
    await closePlayer(preview)
    await connectionPage(preview)
    await preview.getByLabel('初回登録用URL・接続用URL').fill(connection.href)
    await preview.getByLabel('端末名', { exact: true }).fill('テスト画面')
    await preview
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(preview)).toContainText('PC接続中')
    await closeMenu(preview)
    await preview.getByRole('button', { name: 'CD棚', exact: true }).click()
    await preview
      .getByRole('button', { name: 'PC Album 1曲', exact: true })
      .click()
    await downloadTrack(preview, 'PC Song')
    await expect.poll(() => counts(preview)).toEqual({ tracks: 7, media: 7 })
    const selectedPreviewTrack = trackTitle(preview, 'PC Song')
    await selectedPreviewTrack.click()
    await expect.poll(() => paused(preview)).toBe(false)
    const previewMenu = await menu(preview)
    await Promise.all([
      preview.waitForEvent('load', { timeout: 5000 }),
      previewMenu.getByRole('button', { name: 'ページを再読み込み' }).click(),
    ])
    await expect(
      preview.getByRole('heading', { name: 'PC Album', exact: true }),
    ).toBeVisible()
    await expect(selectedPreviewTrack.locator('..')).toHaveClass(/\bactive\b/)
    await expect.poll(() => counts(preview)).toEqual({ tracks: 7, media: 7 })
    expect(await paused(preview)).toBe(true)
    await expect
      .poll(() =>
        preview.evaluate(() => navigator.serviceWorker.controller?.state),
      )
      .toBe('activated')
    // Serve a fresh worker revision in this test window's isolated session.
    const updatedWorker = (
      await readFile('out/portable/sw.js', 'utf8')
    ).replace(/^(const CACHE = .+);$/m, '$1 + "-preview-update";')
    const updateNotice = preview.locator('.portable-update-notice')
    await expect(updateNotice).toHaveCount(0)
    await app.evaluate(
      ({ session }, { workerURL, script }) => {
        const browser = session.fromPartition('persist:portable-preview')
        browser.protocol.handle('http', (request) => {
          if (request.url === workerURL)
            return new Response(script, {
              headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
            })
          return browser.fetch(request, { bypassCustomProtocolHandlers: true })
        })
      },
      {
        workerURL: new URL('/sw.js', previewOrigin).href,
        script: updatedWorker,
      },
    )
    await preview.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    const update = updateNotice.getByRole('button', {
      name: 'アプリを更新',
      exact: true,
    })
    await expect(update).toBeVisible()
    await selectedPreviewTrack.click()
    await expect.poll(() => paused(preview)).toBe(false)
    await update.click()
    await expect(
      preview
        .getByRole('alert')
        .filter({ hasText: '再生を停止してからアプリを更新してください。' }),
    ).toBeVisible()
    expect(await paused(preview)).toBe(false)
    await preview
      .getByRole('contentinfo', { name: '再生操作' })
      .getByRole('button', { name: '停止', exact: true })
      .click()
    await expect.poll(() => paused(preview)).toBe(true)
    await Promise.all([
      preview.waitForEvent('load', { timeout: 5000 }),
      update.click(),
    ])
    await expect(
      preview.getByRole('heading', { name: 'PC Album', exact: true }),
    ).toBeVisible()
    await expect(selectedPreviewTrack.locator('..')).toHaveClass(/\bactive\b/)
    expect(await paused(preview)).toBe(true)
    await expect.poll(() => counts(preview)).toEqual({ tracks: 7, media: 7 })
    await expect(updateNotice).toHaveCount(0)
    expect(await preview.evaluate(() => caches.keys())).toEqual([
      expect.stringMatching(/-preview-update$/),
    ])
    await app.evaluate(({ session }) => {
      session
        .fromPartition('persist:portable-preview')
        .protocol.unhandle('http')
    })
    const closed = preview.waitForEvent('close')
    await app.evaluate(
      ({ BrowserWindow }, url) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL() === url)
          ?.close(),
      preview.url(),
    )
    await closed
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await previewEntry.click()
    const [reopened] = await Promise.all([
      app.waitForEvent('window'),
      open.click(),
    ])
    await expect(
      reopened.getByRole('heading', { name: 'アルバム', exact: true }),
    ).toBeVisible()
    await expect.poll(() => counts(reopened)).toEqual({ tracks: 7, media: 7 })
    expect(await paused(reopened)).toBe(true)
    await expect(networkStatus(reopened)).toContainText('PC接続中')
    // Seeding is atomic, preserves existing files and can retry after failure.
    await reopened.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('dance-portable', 1)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('settings', 'readwrite')
            tx.objectStore('settings').delete('previewSamplesV1')
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onabort = () => {
              db.close()
              reject(tx.error)
            }
          }
        }),
    )
    await reopened.addInitScript(() => {
      if (localStorage.getItem('fail-sample-save') !== '1') return
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        const request = put.call(this, value, key)
        if (this.name === 'settings' && value.key === 'previewSamplesV1')
          queueMicrotask(() => this.transaction.abort())
        return request
      }
    })
    await reopened.evaluate(() => localStorage.setItem('fail-sample-save', '1'))
    await reopened.reload()
    await expect(
      reopened
        .getByRole('alert')
        .filter({ hasText: 'サンプル音源を追加できませんでした' }),
    ).toBeVisible()
    await expect.poll(() => counts(reopened)).toEqual({ tracks: 7, media: 7 })
    await reopened.evaluate(() => localStorage.removeItem('fail-sample-save'))
    await reopened.reload()
    await expect.poll(() => counts(reopened)).toEqual({ tracks: 8, media: 8 })
    expect(await paused(reopened)).toBe(true)
    // Closing the primary window also closes its preview and releases its server.
    const previewClosed = reopened.waitForEvent('close')
    await pc.close()
    await previewClosed
    await expect
      .poll(async () =>
        fetch(previewOrigin).then(
          () => 'open',
          () => 'closed',
        ),
      )
      .toBe('closed')
  } finally {
    if (occupied.listening)
      await new Promise<void>((resolve) => occupied.close(() => resolve()))
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable reconnects after a PC app restart without QR registration and respects a saved permission off choice', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-pc-restart-'))
  const host = await server()
  const profile = path.join(root, 'profile')
  let app = await launch(profile)
  let clientApp: ElectronApplication | undefined
  try {
    let pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    const status = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return window.libraryApi.setPortableRemoteEnabled(true)
    })
    const connection = pcInvitation(status.portableConnections[0].url)
    connection.hostname = '127.0.0.1'
    // Keep the Portable browser alive independently, like a real phone, while
    // only the PC server app exits and restarts. No PC preload is exposed.
    const browserMain = path.join(root, 'portable-browser.cjs')
    await writeFile(
      browserMain,
      `const { app, BrowserWindow } = require('electron');
let anchor;
app.whenReady().then(() => {
  anchor = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  anchor.loadURL('about:blank');
});
app.on('window-all-closed', () => app.quit());`,
    )
    clientApp = await electron.launch({
      executablePath: require('electron'),
      args: [
        browserMain,
        `--user-data-dir=${path.join(root, 'browser-profile')}`,
      ],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
    const page = await portable(clientApp)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(connection.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await claim(page)
    await expect
      .poll(
        async () =>
          (await pc.evaluate(() => window.libraryApi.getRemoteStatus()))
            .controlled,
      )
      .toBe(true)
    const registered = (
      await pc.evaluate(() => window.libraryApi.getRemoteStatus())
    ).devices[0].id
    await app.close()
    await expect(networkStatus(page)).toContainText('PC未接続')
    app = await launch(profile)
    pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    const restarted = await pc.evaluate(() =>
      window.libraryApi.getRemoteStatus(),
    )
    expect(restarted.portableEnabled).toBe(true)
    expect(restarted.controlled).toBe(false)
    expect(restarted.portableConnections).toEqual([])
    expect(restarted.devices.map((device) => device.id)).toEqual([registered])
    await expect(networkStatus(page)).toContainText('PC接続中')
    await pc.evaluate(() => window.libraryApi.setPortableRemoteEnabled(false))
    await app.close()
    app = await launch(profile)
    pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    expect(
      (await pc.evaluate(() => window.libraryApi.getRemoteStatus()))
        .portableEnabled,
    ).toBe(false)
    await expect(networkStatus(page)).toContainText('PC未接続')
    // Re-enabling the saved permission suffices; no new QR or device is needed.
    await pc.evaluate(() => window.libraryApi.setPortableRemoteEnabled(true))
    await expect(networkStatus(page)).toContainText('PC接続中')
    expect(
      (
        await pc.evaluate(() => window.libraryApi.getRemoteStatus())
      ).devices.map((device) => device.id),
    ).toEqual([registered])
  } finally {
    await clientApp?.close()
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('connection settings persist and the disconnect banner stays visible across retries with one toast per outage', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-connection-settings-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    const status = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return window.libraryApi.setPortableRemoteEnabled(true)
    })
    const connection = pcInvitation(status.portableConnections[0].url)
    connection.hostname = '127.0.0.1'
    const page = await portable(app)
    const settings = () => connectionPage(page)
    const url = page.getByLabel('初回登録用URL・接続用URL')
    const initialURL = page.getByLabel('保存した初回登録用URL', { exact: true })
    const name = page.getByLabel('端末名', { exact: true })
    const wrapper = portableLaunchUrl(connection.href)
    await settings()
    await url.fill(wrapper)
    await name.fill('接続設定テスト')
    await page.reload()
    await settings()
    await expect(url).toHaveValue(wrapper)
    await expect(name).toHaveValue('接続設定テスト')
    expect(
      (await pc.evaluate(() => window.libraryApi.getRemoteStatus())).devices,
    ).toHaveLength(0)
    await url.fill('')
    await page.reload()
    await settings()
    await expect(url).toHaveValue(wrapper)
    page.removeAllListeners('dialog')
    const prompt = page.waitForEvent('dialog')
    const clear = page
      .getByRole('button', { name: '保存した入力URLを消去', exact: true })
      .click()
    await (await prompt).dismiss()
    await clear
    await expect(url).toHaveValue(wrapper)
    page.on('dialog', (dialog) => void dialog.accept())
    await page
      .getByRole('button', { name: '保存した入力URLを消去', exact: true })
      .click()
    await page.reload()
    await settings()
    await expect(url).toHaveValue('')
    await url.fill(wrapper)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(url).toHaveValue(connection.origin)
    await expect(initialURL).toHaveValue(wrapper)
    let registrations = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/portable/connect')
        registrations++
    })
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
    await page.reload()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await settings()
    await expect(url).toHaveValue(connection.origin)
    await expect(initialURL).toHaveValue(wrapper)
    // Reusing a consumed QR must reconnect with the saved credential, without
    // consuming another invitation or creating another registered device.
    await url.fill(wrapper)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
    await expect(url).toHaveValue(connection.origin)
    await expect(initialURL).toHaveValue(wrapper)
    expect(registrations).toBe(0)
    expect(
      (await pc.evaluate(() => window.libraryApi.getRemoteStatus())).devices,
    ).toHaveLength(1)
    // Recover the selected PC from its stored connection URL when older saved
    // settings lack the selection key; the registered credential stays intact.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('dance-portable', 1)
          req.onerror = () => reject(req.error)
          req.onsuccess = () => {
            const tx = req.result.transaction('settings', 'readwrite')
            tx.objectStore('settings').delete('pc')
            tx.oncomplete = () => {
              req.result.close()
              resolve()
            }
            tx.onabort = () => reject(tx.error)
          }
        }),
    )
    await page.reload()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await settings()
    await expect(url).toHaveValue(connection.origin)
    await expect(initialURL).toHaveValue(wrapper)
    expect(registrations).toBe(0)
    await page.evaluate(() =>
      localStorage.removeItem('dance-portable-connection-v1'),
    )
    await page.reload()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await settings()
    await expect(url).toHaveValue(connection.origin)
    // A PC-side revoked registration can still be replaced using a fresh QR.
    const fresh = pcInvitation(
      await pc.evaluate(async () => {
        const status = await window.libraryApi.getRemoteStatus()
        await window.libraryApi.forgetRemoteDevice(status.devices[0].id)
        return (await window.libraryApi.startRemote()).portableConnections[0]
          .url
      }),
    )
    fresh.hostname = '127.0.0.1'
    const freshWrapper = portableLaunchUrl(fresh.href)
    await url.fill(freshWrapper)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
    await expect(initialURL).toHaveValue(freshWrapper)
    expect(registrations).toBe(1)
    await closeMenu(page)
    const pcMode = page.getByRole('button', { name: 'PCで再生', exact: true })
    await pcMode.click()
    await expect(pcMode).toHaveAttribute('aria-pressed', 'true')
    await expect(pcMode).toBeEnabled()
    const network = page.getByRole('button', { name: 'PCの操作権を開く' })
    await expect(network).toHaveAccessibleDescription(/PCの操作権が必要です/)
    const libraryURL = page.url()
    const ownership = page.getByRole('dialog', {
      name: 'PCの操作権',
      exact: true,
    })
    await network.click()
    await expect(ownership).toBeVisible()
    await expect(connectionScreen(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(ownership).toHaveCount(0)
    await expect(network).toBeFocused()
    await network.click()
    await ownership
      .getByRole('button', { name: '操作する', exact: true })
      .click()
    await expect(ownership).toHaveCount(0)
    await expect(network).toHaveAccessibleDescription(/この端末で操作中/)
    expect(page.url()).toBe(libraryURL)

    const invitation = pcInvitation(
      await pc.evaluate(
        async () =>
          (await window.libraryApi.startRemote()).portableConnections[0].url,
      ),
    )
    invitation.hostname = '127.0.0.1'
    const second = await portable(
      app,
      false,
      `${PORTABLE}${new URL(portableLaunchUrl(invitation.href)).hash}`,
      'persist:portable-ownership-popup',
    )
    await second.getByLabel('端末名', { exact: true }).fill('別の操作端末')
    await second
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(second)).toContainText('PC接続中')
    await closeMenu(second)
    await second.setViewportSize({ width: 1280, height: 800 })
    await second.getByRole('button', { name: 'PCで再生', exact: true }).click()
    const secondLock = second.getByRole('button', { name: 'PCの操作権を開く' })
    const takeover = second.getByRole('dialog', {
      name: '操作を引き継ぎますか？',
    })
    await secondLock.click()
    const firstOwner = (
      await pc.evaluate(() => window.libraryApi.getRemoteStatus())
    ).controllerName
    expect(firstOwner).toBeTruthy()
    await expect(takeover).toContainText(firstOwner!)
    await expect(connectionScreen(second)).toHaveCount(0)
    await takeover
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(network).toHaveAccessibleDescription(/この端末で操作中/)
    await secondLock.click()
    await takeover
      .getByRole('button', { name: '引き継ぐ', exact: true })
      .click()
    await expect(takeover).toHaveCount(0)
    await expect(network).toHaveAccessibleDescription(/別の操作端末が操作中/)
    await secondLock.click()
    const release = second.getByRole('dialog', { name: '操作を解除しますか？' })
    await release
      .getByRole('button', { name: '操作を解除', exact: true })
      .click()
    await expect(release).toHaveCount(0)
    await expect(network).toHaveAccessibleDescription(/PCの操作権が必要です/)
    await second.close()
    await pc.evaluate(async () => {
      const { devices } = await window.libraryApi.getRemoteStatus()
      const secondDevice = devices.find(({ name }) => name === '別の操作端末')!
      await window.libraryApi.forgetRemoteDevice(secondDevice.id)
    })
    let retries = 0
    let streamOnly = false
    const block = async () =>
      page.route('**/api/**', (route) => {
        if (
          streamOnly &&
          new URL(route.request().url()).pathname !== '/api/events'
        )
          return route.continue()
        retries++
        return route.abort('internetdisconnected')
      })
    await block()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    const notices = page
      .locator('.toast')
      .filter({ hasText: /PCとの通信が切れました|PCへ接続できませんでした/ })
    await expect(notices).toHaveCount(1)
    await notices.getByRole('button').click()
    await expect(notices).toHaveCount(0)
    const drawer = await menu(page)
    const connectionRegion = drawer.getByRole('region', {
      name: '接続と端末情報',
    })
    const banner = connectionRegion.locator('.remote-error')
    await expect(banner).toBeVisible()
    const originalBanner = await banner.elementHandle()
    const originalMessage = await banner.textContent()
    await expect
      .poll(() => retries, { timeout: 12000 })
      .toBeGreaterThanOrEqual(6)
    expect(await originalBanner.evaluate((node) => node.isConnected)).toBe(true)
    await expect(banner).toHaveText(originalMessage!)
    await expect(notices).toHaveCount(0)
    await expect(networkStatus(page)).toContainText('PC未接続')
    await expect(
      connectionRegion.getByRole('button', {
        name: 'PCへ再接続',
        exact: true,
      }),
    ).toBeEnabled()
    await expect(
      page.locator('.remote-network svg.lucide-wifi-off'),
    ).toBeVisible()
    await expect(page.locator('.remote-network .portable-spin')).toHaveCount(0)
    // A successful HTTP snapshot with a broken event stream is still offline.
    streamOnly = true
    const beforeStreamRetry = retries
    await expect.poll(() => retries).toBeGreaterThan(beforeStreamRetry)
    await expect(connectionRegion.getByRole('status')).toHaveText('PC未接続')
    expect(await originalBanner.evaluate((node) => node.isConnected)).toBe(true)
    await expect(banner).toHaveText(originalMessage!)
    await expect(notices).toHaveCount(0)
    await closeMenu(page)
    await expect(pcMode).toBeDisabled()
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Offline Lesson.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await importAudioFiles(page, {
      name: 'invalid.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from('invalid'),
    })
    await expect(
      page.getByRole('alert').filter({ hasText: 'MP3・M4A・WAV' }),
    ).toBeVisible()
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await trackTitle(page, 'Offline Lesson').click()
    await expect.poll(() => paused(page)).toBe(false)
    await page.unroute('**/api/**')
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(pcMode).toBeEnabled()
    await expect(pcMode).toHaveAttribute('aria-pressed', 'false')
    expect(await paused(page)).toBe(false)
    const recoveredMenu = await menu(page)
    await expect(
      recoveredMenu.getByRole('region', { name: '接続と端末情報' }),
    ).not.toContainText(originalMessage!)
    await closeMenu(page)
    await pcMode.click()
    const switcher = page.getByRole('dialog', { name: '再生先の切り替え' })
    const stopAndSwitch = switcher.getByRole('button', {
      name: '停止して切り替え',
      exact: true,
    })
    const keepPlayingAndSwitch = switcher.getByRole('button', {
      name: '再生を続けて切り替え',
      exact: true,
    })
    await expect(stopAndSwitch).toBeEnabled()
    streamOnly = false
    await block()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(networkStatus(page)).toContainText('PC未接続')
    await expect(stopAndSwitch).toBeDisabled()
    await expect(keepPlayingAndSwitch).toBeDisabled()
    expect(await paused(page)).toBe(false)
    await expect(notices).toHaveCount(0)
    await page.unroute('**/api/**')
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(stopAndSwitch).toBeEnabled()
    await switcher.getByRole('button', { name: 'キャンセル' }).click()
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '停止', exact: true })
      .click()
    await closePlayer(page)
    await pcMode.click()
    await expect(pcMode).toBeEnabled()
    await block()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(notices).toHaveCount(1)
    await notices.getByRole('button').click()
    const before = retries
    await expect.poll(() => retries, { timeout: 7000 }).toBeGreaterThan(before)
    await expect(notices).toHaveCount(0)
    await page.reload()
    await expect(notices).toHaveCount(1)
    await settings()
    await expect(url).toHaveValue(connection.origin)
    const startupRegion = connectionScreen(page).getByRole('region', {
      name: '接続状態',
      exact: true,
    })
    const startupBanner = await startupRegion
      .locator('.remote-error')
      .elementHandle()
    const beforeStartupRetry = retries
    await expect
      .poll(() => retries, { timeout: 10000 })
      .toBeGreaterThanOrEqual(beforeStartupRetry + 6)
    expect(await startupBanner.evaluate((node) => node.isConnected)).toBe(true)
    await expect(startupRegion.getByRole('status')).toHaveText('PC未接続')
    // Forgetting the saved PC also clears its protected URL after an empty edit.
    await url.fill('')
    const forget = page.getByRole('button', {
      name: '接続設定テストの接続情報を消去',
      exact: true,
    })
    await forget.click()
    await expect(forget).not.toBeVisible()
    await page.reload()
    await settings()
    await expect(url).toHaveValue('')
    expect(
      (await pc.evaluate(() => window.libraryApi.getRemoteStatus())).devices,
    ).toHaveLength(1)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable checks for updates when reopened and shows an update action at the top in both layouts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-update-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.addInitScript(() => {
      const registration = new EventTarget()
      const installing = new EventTarget()
      let published = false
      let checks = 0
      const worker = {
        postMessage: (message: string) =>
          document.body.setAttribute('data-update-message', message),
      }
      Object.assign(registration, {
        installing: null,
        waiting: null,
        update: async () => {
          document.body.dataset.updateChecks = String(++checks)
          if (!published) return
          Object.assign(registration, { installing })
          registration.dispatchEvent(new Event('updatefound'))
          Object.assign(registration, { installing: null, waiting: worker })
          installing.dispatchEvent(new Event('statechange'))
        },
      })
      Object.defineProperty(navigator, 'serviceWorker', {
        value: Object.assign(new EventTarget(), {
          controller: {},
          register: async () => registration,
          ready: Promise.resolve(registration),
        }),
      })
      window.addEventListener('test-publish-update', () => {
        published = true
      })
    })
    await page.reload()
    const notice = page.locator('.remote-topbar .portable-update-notice')
    const update = notice.getByRole('button', {
      name: 'アプリを更新',
      exact: true,
    })
    const shell = page.locator('.portable-shell')
    const topbar = page.locator('.remote-topbar')
    const toolbar = page.getByRole('navigation', {
      name: '再生先',
      exact: true,
    })
    await expect(page.locator('body')).toHaveAttribute(
      'data-update-checks',
      /\d+/,
    )
    await expect(notice).toHaveCount(0)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('test-publish-update'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.setViewportSize({ width: 320, height: 568 })
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(notice.getByRole('status')).toContainText(
      'アプリの更新があります',
    )
    await expect(notice.getByRole('status')).toContainText(
      '更新アイコンをタップして更新してください。',
    )
    await expect(update.locator('svg')).toBeVisible()
    await expect(update).toHaveText('')
    await expect(update).toBeInViewport({ ratio: 1 })
    const appMenu = (await menu(page)).getByRole('region', {
      name: 'アプリ管理',
    })
    await expect(appMenu.getByRole('button')).toHaveText([
      '再生の診断',
      'ページを再読み込み',
    ])
    await closeMenu(page)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({ path: test.info().outputPath('update-notice.png') })

    await importAudioFiles(
      page,
      Array.from({ length: 10 }, (_, index) => {
        const buffer = silence()
        buffer[100] = index
        return { name: `Track ${index + 1}.wav`, mimeType: 'audio/wav', buffer }
      }),
    )
    await closeMenu(page)
    await page
      .getByRole('button', {
        name: '通知を閉じる：10曲を端末に取り込みました。',
      })
      .click()
    await expect(page.getByText('10曲を端末に取り込みました。')).toHaveCount(0)
    await page
      .getByRole('button', { name: '端末から取り込み 10曲', exact: true })
      .click()
    await expect(
      topbar.getByRole('button', { name: 'アルバム一覧' }),
    ).toBeVisible()
    const topbarBounds = (await topbar.boundingBox())!
    expect((await toolbar.boundingBox())!.y).toBeGreaterThanOrEqual(
      topbarBounds.y + topbarBounds.height - 1,
    )
    const tabs = await page
      .getByRole('navigation', { name: '音楽一覧', exact: true })
      .boundingBox()
    const scroll = tabs!.y + tabs!.height - topbarBounds.y - topbarBounds.height
    await shell.evaluate(
      (element, offset) => element.scrollTo({ top: offset }),
      Math.ceil(scroll),
    )
    await expect
      .poll(() => shell.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0)
    expect((await toolbar.boundingBox())!.y).toBeLessThan(
      topbarBounds.y + topbarBounds.height,
    )
    await expect(update).toBeInViewport({ ratio: 1 })
    await expect(topbar).toHaveCSS('background-color', 'rgb(247, 248, 252)')
    await page.screenshot({
      path: test.info().outputPath('update-notice-scrolled.png'),
    })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(topbar).toHaveCSS('background-color', 'rgb(23, 21, 32)')
    await page.emulateMedia({ colorScheme: 'light' })

    await page.setViewportSize({ width: 1440, height: 700 })
    await expect(page.locator('.portable-desktop')).toBeVisible()
    await expect(notice.getByRole('status')).toContainText(
      '右のアイコンを押して更新してください。',
    )
    await expect(update).toBeInViewport({ ratio: 1 })
    expect(
      await notice.evaluate((element) => element.getBoundingClientRect().width),
    ).toBeLessThan(400)
    await page.evaluate(() => window.scrollTo({ top: 0 }))
    const track = page.locator('.remote-track').nth(1)
    const noticeBounds = (await notice.boundingBox())!
    const trackBounds = (await track.boundingBox())!
    const noticeCenter = noticeBounds.y + noticeBounds.height / 2
    const trackCenter = trackBounds.y + trackBounds.height / 2
    await page.evaluate(
      (offset) => window.scrollTo({ top: offset }),
      Math.round(trackCenter - noticeCenter),
    )
    const scrolledTrack = (await track.boundingBox())!
    expect(scrolledTrack.y).toBeLessThan(noticeCenter)
    expect(scrolledTrack.y + scrolledTrack.height).toBeGreaterThan(noticeCenter)
    const leftOfNotice = scrolledTrack.x + 16
    expect(leftOfNotice).toBeLessThan(noticeBounds.x)
    expect(
      await topbar.evaluate(
        (element, { x, y }) =>
          element.contains(document.elementFromPoint(x, y)),
        { x: leftOfNotice, y: noticeCenter },
      ),
    ).toBe(true)
    await expect(topbar).toHaveCSS('background-color', 'rgb(247, 248, 252)')
    const desktopTopbar = (await topbar.boundingBox())!
    const desktopHeader = (await topbar.locator('header').boundingBox())!
    expect(desktopTopbar.x).toBeCloseTo(desktopHeader.x, 0)
    expect(desktopTopbar.width).toBeCloseTo(desktopHeader.width, 0)
    await page.screenshot({
      path: test.info().outputPath('desktop-update-notice-scrolled.png'),
    })
    await expect(page.locator('body')).not.toHaveAttribute(
      'data-update-message',
      'APPLY_UPDATE',
    )
    await update.click()
    await expect(page.locator('body')).toHaveAttribute(
      'data-update-message',
      'APPLY_UPDATE',
    )
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('one Portable update skips a waiting build and keeps saved audio and legacy settings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-latest-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  const partition = 'persist:portable-latest'
  try {
    const [html, script] = await Promise.all([
      readFile('out/portable/index.html', 'utf8'),
      readFile('out/portable/sw.js', 'utf8'),
    ])
    await app.evaluate(
      ({ session }, { html, script, partition }) => {
        const browser = session.fromPartition(partition)
        const release = { current: '0.0.22', activated: [] as string[] }
        Reflect.set(globalThis, 'portableTestRelease', release)
        browser.protocol.handle('http', (request) => {
          const pathname = new URL(request.url).pathname
          const version = release.current
          if (pathname === '/sw.js') {
            const worker = script.replace(
              /^const CACHE = .+;$/m,
              `const CACHE = PREFIX + '${version}';`,
            )
            return new Response(
              `${worker}\nself.addEventListener('activate', event => event.waitUntil(fetch('/activated/${version}')));`,
              { headers: { 'Content-Type': 'text/javascript' } },
            )
          }
          if (pathname.startsWith('/activated/')) {
            release.activated.push(pathname.split('/').pop()!)
            return new Response(null, { status: 204 })
          }
          if (pathname === '/' || pathname === '/index.html')
            return new Response(
              html.replace('<html', `<html data-test-release="${version}"`),
              { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
            )
          return browser.fetch(request, { bypassCustomProtocolHandlers: true })
        })
      },
      { html, script, partition },
    )
    const publish = (version: string) =>
      app.evaluate((_electron, version) => {
        Reflect.get(globalThis, 'portableTestRelease').current = version
      }, version)
    const page = await portable(app, false, PORTABLE, partition)
    const shell = page.locator('html')
    await expect(shell).toHaveAttribute('data-test-release', '0.0.22')
    await expect
      .poll(() =>
        page.evaluate(() => navigator.serviceWorker.controller?.state),
      )
      .toBe('activated')
    await importAudioFiles(page, {
      name: 'Kept.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await closeMenu(page)
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('dance-portable')
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('settings', 'readwrite')
            tx.onabort = () => reject(tx.error)
            const settings = tx.objectStore('settings')
            settings.delete('localPlayback')
            settings.put({ key: 'speed', value: 115 })
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
          }
        }),
    )
    await publish('0.1.0')
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    const update = page.locator('.portable-update-notice').getByRole('button', {
      name: 'アプリを更新',
    })
    await expect(update).toBeVisible()
    await publish('0.1.1')
    await update.click()
    await expect(shell).toHaveAttribute('data-test-release', '0.1.1')
    expect(
      await app.evaluate(
        () => Reflect.get(globalThis, 'portableTestRelease').activated,
      ),
    ).toEqual(['0.0.22', '0.1.1'])
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.getByRole('button', { name: '端末から取り込み 1曲' }).click()
    await trackTitle(page, 'Kept').click()
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page.evaluate(() => document.querySelector('audio')?.playbackRate),
    ).toBe(1.15)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable album cards keep Japanese title order after saving and reloading offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-album-order-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    const folders = []
    const longTitle = 'アルバム10 ダンス教室のためのスタンダード練習曲集'
    const titles = ['ひまわり', 'バラ', longTitle, 'アルバム2']
    for (const [index, title] of titles.entries()) {
      const folder = path.join(root, title)
      await mkdir(folder)
      await writeFile(path.join(folder, `Track ${index + 1}.wav`), silence())
      if (index === 2)
        await sharp({
          create: {
            width: 96,
            height: 768,
            channels: 3,
            background: '#6d5bd0',
          },
        })
          .png()
          .toFile(path.join(folder, 'cover.png'))
      folders.push(folder)
    }
    await app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths,
      })) as typeof dialog.showOpenDialog
    }, folders)
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(titles.length)
    const registration = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      const status = await window.libraryApi.setPortableRemoteEnabled(true)
      return status.portableConnections[0].url
    })
    const link = pcInvitation(registration)
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)

    const albumTitles = page.locator('.remote-albums .remote-card-text strong')
    const expected = ['アルバム2', longTitle, 'バラ', 'ひまわり']
    await page.route('**/api/session', (route) => route.abort())
    await page.reload()
    await expect(networkStatus(page)).toContainText('PC未接続')
    let coverAttempts = 0
    await page.route('**/api/cover/**', (route) => {
      coverAttempts++
      return coverAttempts === 1 ? route.abort() : route.continue()
    })
    await page.unroute('**/api/session')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(albumTitles).toHaveText(expected)
    await page.setViewportSize({ width: 390, height: 844 })
    const artwork = page.locator('.remote-album-cards img')
    const coverWidth = () =>
      artwork.evaluate((img: HTMLImageElement) => img.naturalWidth)
    await expect(artwork).toBeVisible()
    await expect.poll(coverWidth).toBeGreaterThan(0)
    expect(coverAttempts).toBeGreaterThan(1)
    await page.unroute('**/api/cover/**')
    const cardSizes = await page
      .locator('.remote-album-cards > button')
      .evaluateAll((cards) =>
        cards.map((card) => {
          const bounds = card.getBoundingClientRect()
          const cover = card
            .querySelector('.remote-cover')!
            .getBoundingClientRect()
          const content = card
            .querySelector('.remote-card-text')!
            .getBoundingClientRect()
          return {
            top: bounds.top,
            width: cover.width,
            height: cover.height,
            spaceBelowText: bounds.bottom - content.bottom,
          }
        }),
      )
    expect(cardSizes[1].top).toBe(cardSizes[0].top)
    expect(cardSizes[2].top).toBeGreaterThan(cardSizes[1].top)
    expect(cardSizes[3].top).toBe(cardSizes[2].top)
    for (const { width, height, spaceBelowText } of cardSizes) {
      expect(width).toBeGreaterThan(150)
      expect(height).toBeCloseTo(width, 1)
      expect(spaceBelowText).toBeLessThanOrEqual(2)
    }
    const grid = page.locator('.remote-album-cards')
    const columns = () =>
      grid.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(' ').length,
      )
    for (const [width, height, expectedColumns] of [
      [320, 568, 2],
      [390, 844, 2],
      [430, 932, 2],
      [768, 1024, 4],
      [1024, 768, 5],
      [1180, 820, 6],
      [1366, 768, 6],
      [1920, 1080, 9],
    ]) {
      await page.setViewportSize({ width, height })
      await expect.poll(columns).toBe(expectedColumns)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width)
    }
    await page.setViewportSize({ width: 1024, height: 768 })
    const sidebar = page.locator('.portable-sidebar')
    await expect(sidebar).toHaveCSS('width', '64px')
    await page.getByRole('button', { name: 'サイドバーを広げる' }).click()
    await expect(sidebar).toHaveCSS('width', '230px')
    await expect.poll(columns).toBe(4)
    await page.getByRole('button', { name: 'サイドバーを折りたたむ' }).click()
    await expect.poll(columns).toBe(5)
    await page.getByRole('button', { name: '再生詳細を開く' }).click()
    await expect.poll(columns).toBe(3)
    await closePlayer(page)
    await expect.poll(columns).toBe(5)

    await page.setViewportSize({ width: 320, height: 568 })
    const footer = page.locator('.remote-player')
    const lastCard = grid.getByRole('button').last()
    await expect(footer).toHaveClass(/remote-compact-player/)
    await expect
      .poll(() =>
        footer.evaluate((player) => {
          const shell = player.closest('.remote-shell')!
          return (
            parseFloat(getComputedStyle(shell).paddingBottom) >=
            player.getBoundingClientRect().height
          )
        }),
      )
      .toBe(true)
    await grid.evaluate((element) => {
      const shell = element.closest('.remote-shell')!
      shell.scrollTop = shell.scrollHeight
      window.scrollTo(0, document.documentElement.scrollHeight)
    })
    expect(
      await lastCard.evaluate((card) => card.getBoundingClientRect().bottom),
    ).toBeLessThan((await footer.boundingBox())!.y)
    await expect(footer).toBeInViewport({ ratio: 1 })
    expect((await footer.boundingBox())!.height).toBeLessThan(90)
    await expect(albumTitles.nth(1)).toHaveCSS('-webkit-line-clamp', '2')
    expect(
      await grid
        .locator('.remote-album-save-status')
        .evaluateAll((statuses) =>
          statuses.every((status) => status.scrollWidth <= status.clientWidth),
        ),
    ).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    for (const [index, title] of titles.entries()) {
      await page
        .getByRole('button', { name: `${title} 1曲`, exact: true })
        .click()
      await downloadTrack(page, `Track ${index + 1}`)
      await expect.poll(async () => (await counts(page)).tracks).toBe(index + 1)
      await page
        .getByRole('button', { name: 'アルバム一覧', exact: true })
        .click()
    }
    await expect(albumTitles).toHaveText(expected)
    await page.route('**/api/**', (route) =>
      route.abort('internetdisconnected'),
    )
    await page.reload()
    await expect(networkStatus(page)).toContainText('PC未接続')
    await expect(albumTitles).toHaveText(expected)
    let cachedCoverRequests = 0
    await page.route('**/api/cover/**', (route) => {
      cachedCoverRequests++
      return route.abort()
    })
    await page.unroute('**/api/**')
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(albumTitles).toHaveText(expected)
    await expect(artwork).toBeVisible()
    await expect.poll(coverWidth).toBeGreaterThan(0)
    expect(cachedCoverRequests).toBe(0)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable lets the same file picker save several songs to either destination', async () => {
  const root = await mkdtemp(
    path.join(tmpdir(), 'dance-portable-file-destination-'),
  )
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 390, height: 760 })
    const importer = await importMusic(page)
    const pickFiles = importer.getByRole('button', { name: '音源・ZIPを選ぶ' })
    const destination = importer.getByRole('combobox', {
      name: '保存先',
      exact: true,
    })
    const submit = importer.getByRole('button', {
      name: '取り込む',
      exact: true,
    })
    await expect(pickFiles).toBeVisible()
    await expect(
      importer.getByRole('button', { name: 'フォルダごと取り込む' }),
    ).toBeVisible()
    await expect(destination).toHaveCount(0)
    const files = ['01 Waltz', '02 Tango'].map((title, index) => {
      const buffer = silence()
      buffer[100] = index + 1
      return { name: `${title}.wav`, mimeType: 'audio/wav', buffer }
    })
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pickFiles.click(),
    ])
    expect(chooser.isMultiple()).toBe(true)
    await chooser.setFiles(files)
    await expect(importer.getByText('2曲を選択中')).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
    await expect(destination).toHaveValue('inbox')
    await submit.click()
    await expect(destination).toHaveCount(0)
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })

    await audioInput(importer).setInputFiles(files)
    await destination.selectOption({ label: '新しいアルバム' })
    await expect(importer.getByLabel('アルバム名')).toHaveValue('01 Waltz')
    await importer.getByLabel('アルバム名').fill('レッスン用')
    await submit.click()
    await expect(destination).toHaveCount(0)
    await expect.poll(() => counts(page)).toEqual({ tracks: 4, media: 2 })
    await closeMenu(page)
    await expect(
      page.getByRole('button', { name: '端末から取り込み 2曲', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'レッスン用 2曲', exact: true }),
    ).toBeVisible()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('the empty Portable preview isolates first-run testing from saved preview songs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-empty-preview-'))
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc
      .getByRole('button', { name: 'Portable版のテスト画面', exact: true })
      .click()
    const settings = pc.getByRole('dialog', {
      name: 'Portable版のテスト画面',
      exact: true,
    })
    const openPreview = async (name: string) => {
      await pc.bringToFront()
      const [preview] = await Promise.all([
        app.waitForEvent('window'),
        settings.getByRole('button', { name, exact: true }).click(),
      ])
      return preview
    }
    const standard = await openPreview('テスト画面を開く')
    const sampleAlbum = standard.getByRole('button', {
      name: 'サンプル・スタンダード 3曲',
      exact: true,
    })
    await expect(sampleAlbum).toBeVisible()
    const empty = await openPreview('空のテスト画面を開く')
    const start = (page: Page) =>
      page
        .getByRole('main')
        .getByRole('button', { name: '音源を取り込む', exact: true })
    await expect(start(empty)).toBeInViewport()
    await expect(empty.locator('.remote-albums > button')).toHaveCount(0)
    await empty.reload()
    await expect(start(empty)).toBeVisible()
    await empty.screenshot({
      path: test.info().outputPath('empty-library.png'),
    })

    await start(empty).click()
    await importAudioFiles(empty, {
      name: 'First.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await empty
      .getByRole('button', { name: 'ライブラリに戻る', exact: true })
      .click()
    const importedAlbum = { name: '端末から取り込み 1曲', exact: true }
    await expect(empty.getByRole('button', importedAlbum)).toBeVisible()
    await empty.reload()
    await expect(empty.getByRole('button', importedAlbum)).toBeVisible()
    await expect(standard.getByRole('button', importedAlbum)).toHaveCount(0)
    await expect(sampleAlbum).toBeVisible()

    await empty.close()
    const reopened = await openPreview('空のテスト画面を開く')
    await expect(start(reopened)).toBeVisible()
    await expect(reopened.getByRole('button', importedAlbum)).toHaveCount(0)
    await expect(sampleAlbum).toBeVisible()
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a phone can import its first song directly from the empty album shelf', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-empty-shelf-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 390, height: 844 })
    const library = page.getByRole('main')
    const start = library.getByRole('button', {
      name: '音源を取り込む',
      exact: true,
    })
    await expect(library.getByText('まだ曲がありません。')).toBeVisible()
    await expect(start).toBeInViewport()
    await start.click()
    const importer = page.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    await expect(
      importer.getByRole('button', { name: '音源・ZIPを選ぶ' }),
    ).toBeEnabled()
    const back = importer.getByRole('button', { name: 'ライブラリに戻る' })
    await back.click()
    await expect(start).toBeFocused()

    await start.click()
    await importAudioFiles(page, {
      name: 'First.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await back.click()
    await expect(
      library.getByRole('button', {
        name: '端末から取り込み 1曲',
        exact: true,
      }),
    ).toBeVisible()
    await expect(start).toHaveCount(0)
    await library
      .getByRole('searchbox', { name: '曲・アルバムを検索' })
      .fill('一致しない語句')
    await expect(
      library.getByText('一致するアルバムがありません。', { exact: false }),
    ).toBeVisible()
    await expect(start).toHaveCount(0)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable previews a ZIP as one album and plays its saved songs offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-audio-zip-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 390, height: 844 })
    const importer = await importMusic(page)
    const input = audioInput(importer)
    await input.setInputFiles({
      name: '壊れた.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('invalid archive'),
    })
    await expect(importer.getByRole('alert')).toContainText(
      'ZIPを読み込めませんでした',
    )
    await expect(
      importer.getByRole('button', { name: '取り込む', exact: true }),
    ).toHaveCount(0)

    const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
    const second = silence()
    second[200] = 1
    await zip.add('別フォルダ/02 タンゴ.wav', new Uint8ArrayReader(second), {
      level: 0,
    })
    await zip.add('音源/01 ワルツ.wav', new Uint8ArrayReader(silence()))
    await zip.add('__MACOSX/._01 ワルツ.wav', new Uint8ArrayReader(silence()))
    await zip.add('案内.txt', new Uint8ArrayReader(Buffer.from('案内')))
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      importer.getByRole('button', { name: '音源・ZIPを選ぶ' }).click(),
    ])
    await chooser.setFiles({
      name: 'レッスン.ZIP',
      mimeType: 'application/zip',
      buffer: Buffer.from(await (await zip.close()).arrayBuffer()),
    })
    const albumName = importer.getByRole('textbox', { name: 'アルバム名' })
    await expect(albumName).toHaveValue('レッスン')
    await expect(importer.getByText('2曲を選択中')).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
    await albumName.fill('クラスの音源')
    await importer
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await importer.getByRole('button', { name: 'ライブラリに戻る' }).click()
    const album = page.getByRole('button', {
      name: 'クラスの音源 2曲',
      exact: true,
    })
    await expect(album).toBeVisible()
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    await album.click()
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      '01 ワルツ',
      '02 タンゴ',
    ])
    await trackTitle(page, '01 ワルツ').click()
    await expect.poll(() => paused(page)).toBe(false)
    await (
      await trackMenu(page, '02 タンゴ')
    )
      .getByRole('button', { name: '曲を削除', exact: true })
      .click()
    await page
      .getByRole('dialog', { name: '曲を削除しますか？' })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(trackTitle(page, '02 タンゴ')).toHaveCount(0)
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })

    const removeAlbum = async (accept: boolean) => {
      const menu = await otherAlbumMenu(page, 'クラスの音源')
      await menu
        .getByRole('button', { name: 'アルバムを削除', exact: true })
        .click()
      await expect(deleteConfirmation(page)).toContainText(
        '削除済みの曲を含む2曲',
      )
      await confirmSavedDeletion(page, accept)
    }
    await removeAlbum(false)
    await expect(trackTitle(page, '01 ワルツ')).toBeVisible()
    expect(await paused(page)).toBe(false)
    await removeAlbum(true)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
    await expect.poll(() => paused(page)).toBe(true)
    await page.reload()
    await expect(page.getByText('まだ曲がありません。')).toBeVisible()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable groups album exports and transfers a device album to the PC without overwriting edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-album-csv-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 390, height: 844 })
    const second = silence()
    second[200] = 1
    await importAudioFiles(page, [
      { name: 'First.wav', mimeType: 'audio/wav', buffer: silence() },
      { name: 'Second.wav', mimeType: 'audio/wav', buffer: second },
    ])
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 2曲', exact: true })
      .click()
    const menu = await albumMenu(page, '端末から取り込み')
    const more = menu.getByRole('button', { name: 'その他の操作', exact: true })
    const back = menu.getByRole('button', { name: '戻る', exact: true })
    await expect(menu.getByRole('button')).toHaveText([
      'アルバム情報を編集',
      'まとめて編集',
      '曲を追加',
      'PCへ送る',
      '曲を並べ替え',
      'その他の操作',
    ])
    await page.screenshot({ path: test.info().outputPath('album-menu.png') })
    await more.press('Enter')
    await expect(back).toBeFocused()
    await expect(menu.getByRole('button')).toHaveText([
      '戻る',
      'PC取り込み用ZIPを書き出す',
      '画像を登録',
      'CSVから一括更新',
      'アルバムを削除',
    ])
    await back.press('Enter')
    await expect(more).toBeFocused()
    await more.click()
    await page.keyboard.press('Escape')
    await expect(menu).not.toBeVisible()
    await albumMenu(page, '端末から取り込み')
    await expect(more).toBeVisible()

    // Existing CSV files from before export was removed can still be read.
    const key = createHash('sha256').update(silence()).digest('hex')
    const changed = [
      '曲ID,曲名,アーティスト,曲順,BPM,ダンス種目,その他のタグ,メモ',
      `曲-file:${key},練習曲,,0,132,ジルバ,デモ,`,
    ].join('\r\n')
    await (
      await otherAlbumMenu(page, '端末から取り込み')
    )
      .getByRole('button', { name: 'CSVから一括更新' })
      .click()
    const editor = page.getByRole('dialog', { name: 'CSVから一括更新' })
    await editor.getByLabel('CSVファイル').setInputFiles({
      name: 'album.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(changed),
    })
    await expect(editor.getByRole('status')).toHaveText('1曲を更新')
    await expect(trackTitle(page, '練習曲')).toHaveCount(0)
    await editor.getByRole('button', { name: '一括更新する' }).click()
    await expect(editor).toHaveCount(0)
    await expect(trackTitle(page, '練習曲')).toBeVisible()
    await page.reload()
    await expect(trackTitle(page, '練習曲')).toBeVisible()
    await (
      await trackMenu(page, '練習曲')
    )
      .getByRole('button', { name: '曲の情報を編集' })
      .click()
    const trackEditor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await expect(
      trackEditor.getByRole('spinbutton', { name: 'BPM' }),
    ).toHaveValue('132')
    await expect(
      trackEditor.getByRole('button', { name: 'ジルバ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await trackEditor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    const title = '端末から取り込み'
    await (
      await otherAlbumMenu(page, title)
    )
      .getByRole('button', { name: '画像を登録' })
      .click()
    const cover = await sharp({
      create: { width: 32, height: 48, channels: 3, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    await page.getByLabel('画像ファイルを選択').setInputFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: cover,
    })
    await expect(page.locator('.remote-album-heading img')).toBeVisible()

    const zip = path.join(root, 'album-Portable.zip')
    await expect
      .poll(() =>
        page.evaluate(() => navigator.serviceWorker.controller?.state),
      )
      .toBe('activated')
    await app.evaluate(({ session }, file) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      browser.once('will-download', (_event, item) => item.setSavePath(file))
    }, zip)
    await (
      await otherAlbumMenu(page, title)
    )
      .getByRole('button', { name: 'PC取り込み用ZIPを書き出す' })
      .click()
    await expect
      .poll(
        async () => (await readFile(zip).catch(() => Buffer.alloc(0))).length,
      )
      .toBeGreaterThan(900_000)
    const pc = await app.firstWindow()
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      })
    }, zip)
    const pcPicker = pc.getByRole('button', { name: '音源を追加', exact: true })
    const confirmation = pc.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    const confirmImport = () =>
      confirmation
        .getByRole('button', { name: '取り込む', exact: true })
        .click()
    const pcLibrary = () =>
      pc.evaluate(async () => (await window.libraryApi.initialize()).library!)
    await pcPicker.click()
    await expect(confirmation.getByLabel('アルバム名')).toHaveValue(title)
    await confirmImport()
    await expect.poll(async () => (await pcLibrary()).albums.length).toBe(1)
    const saved = (await pcLibrary()).albums[0]
    expect(saved.tracks.map(({ title }) => title)).toEqual(['Second', '練習曲'])
    expect(saved.tracks[1]).toMatchObject({
      bpm: 132,
      tags: expect.arrayContaining(['ジルバ', 'デモ']),
    })
    expect(saved.coverPath).toBeTruthy()
    await pc.evaluate(async (id) => {
      const album = (await window.libraryApi.initialize()).library!.albums[0]
      const track = album.tracks.find((track) => track.id === id)!
      await window.libraryApi.updateTrack(id, {
        title: 'PCで編集した曲',
        artist: track.artist,
        memo: track.memo,
        trackNumber: track.trackNumber,
        tags: track.tags,
        bpm: track.bpm,
      })
    }, saved.tracks[1].id)
    await pcPicker.click()
    await expect(confirmation.getByText(`${title}（2曲が一致）`)).toBeVisible()
    await confirmImport()
    await expect(
      pc.getByText(
        '0曲をアプリに保存しました。2曲は取り込み済みのためスキップしました。',
      ),
    ).toBeVisible()
    expect(
      (await pcLibrary()).albums.map((album) =>
        album.tracks.map((track) => track.title),
      ),
    ).toEqual([['Second', 'PCで編集した曲']])
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable unifies a newly transferred album with the paired PC after approval', async () => {
  await verifyAlbumHandoff(false)
})

test('Portable unifies an album transferred before album linking was available', async () => {
  await verifyAlbumHandoff(true)
})

test('two Portable devices restore deleted PC tracks in request order and reconcile a PC reimport', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-recovery-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    const source = path.join(root, 'Recovery album')
    await mkdir(source)
    const audio = silence()
    const otherAudio = Buffer.from(audio)
    otherAudio[44] = 1
    await writeFile(path.join(source, '01 First.wav'), audio)
    await writeFile(path.join(source, '02 Second.wav'), otherAudio)
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await app.evaluate(
      ({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const { detail, title } = args.at(-1) as {
            detail: string
            title: string
          }
          if (title !== 'Portable版から曲を復旧')
            return { response: 0, checkboxChecked: false }
          Reflect.set(globalThis, 'recoveryPrompt', detail)
          return new Promise((resolve) =>
            Reflect.set(
              globalThis,
              'finishRecoveryPrompt',
              (response: number) =>
                resolve({ response, checkboxChecked: false }),
            ),
          )
        }) as typeof dialog.showMessageBox
      },
      [source],
    )
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    const snapshot = () =>
      pc.evaluate(async () => (await window.libraryApi.initialize()).library!)
    const original = (await snapshot()).albums[0]

    async function register(name: string) {
      const status = await pc.evaluate(async () => {
        await window.libraryApi.startRemote()
        return window.libraryApi.setPortableRemoteEnabled(true)
      })
      const invitation = pcInvitation(status.portableConnections[0].url)
      invitation.hostname = '127.0.0.1'
      const device = await portable(app, false, PORTABLE, `persist:${name}`)
      await connectionPage(device)
      await device.getByLabel('初回登録用URL・接続用URL').fill(invitation.href)
      await device.getByLabel('端末名', { exact: true }).fill(name)
      await device
        .getByRole('button', { name: 'PCへ接続・登録', exact: true })
        .click()
      await expect(networkStatus(device)).toContainText('PC接続中')
      await closeMenu(device)
      await device
        .getByRole('button', { name: 'Recovery album 2曲', exact: true })
        .click()
      await device.evaluate(() => {
        window.confirm = () => true
      })
      await downloadAlbum(device, 'Recovery album')
      await expect.poll(() => counts(device)).toEqual({ tracks: 2, media: 2 })
      return device
    }
    const iphone = await register('iPhone-Recovery')
    const ipad = await register('iPad-Recovery')

    const trackRecoveryLabel = 'この曲をPCへ復旧…'
    const albumRecoveryLabel = '保存済みの曲をPCへ復旧…'
    const expectRecoveryHidden = async (device: Page) => {
      await expect(
        (await trackMenu(device, original.tracks[0].title)).getByRole(
          'button',
          {
            name: trackRecoveryLabel,
            exact: true,
          },
        ),
      ).toHaveCount(0)
      await device.keyboard.press('Escape')
      await expect(
        (await albumMenu(device, 'Recovery album')).getByRole('button', {
          name: albumRecoveryLabel,
          exact: true,
        }),
      ).toHaveCount(0)
      await device.keyboard.press('Escape')
    }
    await expectRecoveryHidden(iphone)

    const managedAudio = path.join(
      (await snapshot()).root,
      original.tracks[0].filePath,
    )
    const heldAudio = path.join(root, 'held.wav')
    const rescan = async (missing: boolean) => {
      const updated = iphone.waitForResponse(async (response) => {
        if (
          new URL(response.url()).pathname !== '/api/library' ||
          !response.ok()
        )
          return false
        const library = (await response.json()) as {
          albums: { tracks: { id: number; missing: boolean }[] }[]
        }
        return library.albums
          .flatMap((album) => album.tracks)
          .some(
            (track) =>
              track.id === original.tracks[0].id && track.missing === missing,
          )
      })
      await pc.getByRole('button', { name: '再読み込み', exact: true }).click()
      await updated
    }
    await rename(managedAudio, heldAudio)
    await rescan(true)
    await expectRecoveryHidden(iphone)
    await rename(heldAudio, managedAudio)
    await rescan(false)

    await pc.locator('.album-card').click()
    await pc
      .getByRole('button', { name: 'Recovery albumのアルバム操作' })
      .click()
    await pc
      .getByRole('menuitem', { name: 'アルバムを削除', exact: true })
      .click()
    await pc
      .getByRole('button', { name: '完全に削除する', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(0)

    const openRecovery = async (device: Page, track: string) => {
      await (
        await trackMenu(device, track)
      )
        .getByRole('button', { name: trackRecoveryLabel, exact: true })
        .click()
    }
    const request = async (device: Page, track: string) => {
      await openRecovery(device, track)
      await device
        .getByRole('button', { name: '復旧を依頼する', exact: true })
        .click()
    }
    const waitForPrompt = (name: string) =>
      expect
        .poll(() =>
          app.evaluate(() => Reflect.get(globalThis, 'recoveryPrompt')),
        )
        .toContain(name)
    const choose = (response: number) =>
      app.evaluate((_electron, response) => {
        Reflect.set(globalThis, 'recoveryPrompt', '')
        Reflect.get(globalThis, 'finishRecoveryPrompt')(response)
      }, response)

    await openRecovery(iphone, original.tracks[0].title)
    await iphone.route('**/api/**', (route) =>
      route.abort('internetdisconnected'),
    )
    await iphone.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(networkStatus(iphone)).toContainText('PC未接続')
    const recoveryDialog = iphone.getByRole('dialog', {
      name: '保存済みの曲をPCへ復旧',
    })
    await expect(
      recoveryDialog.getByRole('button', {
        name: '復旧を依頼する',
        exact: true,
      }),
    ).toBeDisabled()
    await recoveryDialog
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expectRecoveryHidden(iphone)
    await iphone.unroute('**/api/**')
    await iphone.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(iphone)).toContainText('PC接続中')

    await request(iphone, original.tracks[0].title)
    await waitForPrompt('iPhone-Recovery')
    await request(ipad, original.tracks[0].title)
    await expect(ipad.getByText(/先に受け付けた端末から復旧/)).toBeVisible()
    await choose(1)
    await expect(
      iphone.getByText('PCでの受け取りが中止されました。', { exact: true }),
    ).toBeVisible()
    await expect(pc.locator('.album-card')).toHaveCount(0)

    await request(ipad, original.tracks[0].title)
    await waitForPrompt('iPad-Recovery')
    await choose(0)
    await expect(
      ipad.getByText('1曲をPCに復旧しました。', { exact: true }),
    ).toBeVisible()
    const restored = (await snapshot()).albums[0]
    expect(restored.id).toBe(original.id)
    expect(restored.tracks.map(({ id }) => id)).toEqual([original.tracks[0].id])
    expect(
      await readFile(
        path.join((await snapshot()).root, restored.tracks[0].filePath),
      ),
    ).toEqual(audio)
    await expect(
      (await trackMenu(iphone, original.tracks[0].title)).getByRole('button', {
        name: trackRecoveryLabel,
        exact: true,
      }),
    ).toHaveCount(0)
    await iphone.keyboard.press('Escape')
    await (
      await albumMenu(iphone, 'Recovery album')
    )
      .getByRole('button', { name: albumRecoveryLabel, exact: true })
      .click()
    await expect(
      iphone.getByRole('dialog', { name: '保存済みの曲をPCへ復旧' }),
    ).toContainText('1曲')
    await iphone
      .getByRole('button', { name: '復旧を依頼する', exact: true })
      .click()
    await waitForPrompt('iPhone-Recovery')
    await choose(0)
    await expect(
      iphone.getByText('1曲をPCに復旧しました。', { exact: true }),
    ).toBeVisible()
    const final = (await snapshot()).albums
    expect(final.map(({ id }) => id)).toEqual([original.id])
    expect(final[0].tracks.map(({ id }) => id)).toEqual(
      original.tracks.map(({ id }) => id),
    )
    for (const device of [iphone, ipad]) {
      await expect(trackTitle(device, original.tracks[0].title)).toHaveCount(1)
      await expect(trackTitle(device, original.tracks[1].title)).toHaveCount(1)
      expect(await counts(device)).toEqual({ tracks: 2, media: 2 })
    }

    await deviceLists(iphone, 'プレイリスト')
    await iphone
      .getByRole('button', { name: 'プレイリストを作成', exact: true })
      .click()
    const editor = iphone.getByRole('dialog', {
      name: '端末のプレイリストを作成',
      exact: true,
    })
    await editor
      .getByLabel('プレイリスト名', { exact: true })
      .fill('復旧前のリスト')
    await addEditorSong(editor, original.tracks[0].title)
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).toBeHidden()
    await iphone.getByRole('button', { name: 'アルバム', exact: true }).click()

    const freshFolder = path.join(root, 'another source', 'Recovery album')
    await mkdir(freshFolder, { recursive: true })
    await writeFile(path.join(freshFolder, '01 First.wav'), audio)
    await writeFile(path.join(freshFolder, '02 Second.wav'), otherAudio)
    const active = await snapshot()
    await pc.evaluate(
      async ({ id, tracks, token }) =>
        window.libraryApi.deleteAlbum(id, tracks, token),
      {
        id: active.albums[0].id,
        tracks: active.albums[0].tracks.map(({ id }) => id),
        token: active.token,
      },
    )
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      })
    }, freshFolder)
    const draft = await pc.evaluate(() => window.libraryApi.chooseAudioImport())
    expect(draft).toBeTruthy()
    const imported = await pc.evaluate(
      ({ id, names }) => window.libraryApi.confirmAudioImport(id, names),
      { id: draft!.id, names: ['Recovery album'] },
    )
    const [replacement] = imported!.albums
    expect(replacement.id).not.toBe(original.id)
    const albumsButton = (device: Page) =>
      device.getByRole('button', { name: 'Recovery album 2曲', exact: true })
    const back = (device: Page) =>
      device.getByRole('button', { name: 'アルバム一覧', exact: true })
    if (await back(ipad).isVisible()) await back(ipad).click()
    await expect(albumsButton(ipad)).toHaveCount(2)
    await albumsButton(ipad).filter({ hasText: '2曲中0曲保存済み' }).click()
    await downloadAlbum(ipad, 'Recovery album')
    await expect.poll(() => counts(ipad)).toEqual({ tracks: 4, media: 2 })
    await back(ipad).click()

    if (await back(iphone).isVisible()) await back(iphone).click()
    await expect(albumsButton(iphone)).toHaveCount(2)
    await albumsButton(iphone).filter({ hasText: '2曲中2曲保存済み' }).click()
    await request(iphone, original.tracks[0].title)
    await waitForPrompt('再取り込み済みの曲は「Recovery album」')
    await choose(0)
    await expect(
      iphone.getByText('対象の曲はすでにPCに登録されています。', {
        exact: true,
      }),
    ).toBeVisible()
    if (await back(iphone).isVisible()) await back(iphone).click()
    for (const device of [iphone, ipad]) {
      await expect(albumsButton(device)).toHaveCount(1)
      await expect(albumsButton(device)).toContainText('2曲中2曲保存済み')
    }
    expect((await snapshot()).albums).toEqual(imported!.albums)
    await deviceLists(iphone, 'プレイリスト')
    await iphone
      .getByRole('button', { name: '復旧前のリスト 1曲', exact: true })
      .click()
    await expect(trackTitle(iphone, original.tracks[0].title)).toHaveCount(1)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

async function verifyAlbumHandoff(previouslyTransferred: boolean) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-send-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '端末接続', exact: true }),
    ).toBeEnabled()
    const status = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return window.libraryApi.setPortableRemoteEnabled(true)
    })
    const link = pcInvitation(status.portableConnections[0].url)
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page.getByLabel('端末名', { exact: true }).fill('転送テスト端末')
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)

    const song = Buffer.concat([silence(), Buffer.alloc(4 * 1024 ** 2)])
    song.writeUInt32LE(song.length - 8, 4)
    song.writeUInt32LE(song.length - 44, 40)
    await importAudioFiles(page, {
      name: 'Direct.wav',
      mimeType: 'audio/wav',
      buffer: song,
    })
    await closeMenu(page)
    if (!previouslyTransferred) {
      await deviceLists(page, 'プレイリスト')
      await page
        .getByRole('button', { name: 'プレイリストを作成', exact: true })
        .click()
      const editor = page.getByRole('dialog', {
        name: '端末のプレイリストを作成',
        exact: true,
      })
      await editor
        .getByLabel('プレイリスト名', { exact: true })
        .fill('転送前のリスト')
      await addEditorSong(editor, 'Direct')
      await editor
        .getByRole('button', { name: '保存する', exact: true })
        .click()
      await expect(editor).toBeHidden()
      await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    }
    let album = '端末から取り込み'
    await page
      .getByRole('button', { name: `${album} 1曲`, exact: true })
      .click()
    const choose = (accept: boolean) =>
      app.evaluate(({ dialog }, accept) => {
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const options = args.at(-1) as { message: string; detail: string }
          Reflect.set(globalThis, 'portableAlbumApproval', options)
          return { response: accept ? 0 : 1, checkboxChecked: false }
        }) as typeof dialog.showMessageBox
      }, accept)
    const confirmSend = page.getByRole('dialog', { name: 'アルバムをPCへ送る' })
    const openSend = async () =>
      (await albumMenu(page, album))
        .getByRole('button', { name: 'PCへ送る', exact: true })
        .click()
    const send = async () => {
      await openSend()
      await confirmSend
        .getByRole('button', { name: 'PCへ送る', exact: true })
        .click()
    }
    await openSend()
    await expect(confirmSend).toContainText('アルバム情報の編集はPCで行います')
    await expect(confirmSend).toContainText('オフラインでも再生できます')
    await confirmSend
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(confirmSend).toBeHidden()
    expect(
      await app.evaluate(
        () => !!Reflect.get(globalThis, 'portableAlbumApproval'),
      ),
    ).toBe(false)
    await choose(false)
    await send()
    await expect(
      page.getByText('PCでの受け取りが中止されました。', { exact: true }),
    ).toBeVisible()
    await expect(pc.locator('.album-card')).toHaveCount(0)
    const editable = async () => {
      const menu = await albumMenu(page, album)
      await expect(
        menu.getByRole('button', { name: 'アルバム情報を編集', exact: true }),
      ).toBeEnabled()
      await page.keyboard.press('Escape')
    }
    await editable()

    await choose(true)
    const transferError = '転送のテスト用エラー'
    await page.route(
      '**/api/portable/album-transfer/*/cancel',
      (route) => route.abort('failed'),
      { times: 1 },
    )
    await page.route(
      '**/api/portable/album-transfer/*/chunk/4194304',
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: transferError },
          headers: { 'Access-Control-Allow-Origin': new URL(PORTABLE).origin },
        }),
      { times: 1 },
    )
    await send()
    await expect(page.getByText(transferError, { exact: true })).toBeVisible()
    await expect(page.locator('.portable-download')).toBeHidden()
    await expect(pc.locator('.album-card')).toHaveCount(0)
    await editable()

    const chunks: number[] = []
    page.on('request', (request) => {
      const chunk =
        /\/api\/portable\/album-transfer\/[^/]+\/chunk\/(\d+)$/.exec(
          request.url(),
        )
      if (request.method() === 'POST' && chunk) chunks.push(Number(chunk[1]))
    })
    const albumLinkPath = '**/api/portable/album-link'
    if (previouslyTransferred)
      await page.route(albumLinkPath, (route) => route.abort())
    await send()
    await expect(
      page.getByText(`「${album}」の管理をPCに引き継ぎました。`, {
        exact: true,
      }),
    ).toBeVisible()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    expect(chunks).toEqual([0, 4 * 1024 ** 2])
    expect(
      await app.evaluate(
        () => Reflect.get(globalThis, 'portableAlbumApproval').detail,
      ),
    ).toContain('転送テスト端末')
    const library = await pc.evaluate(
      async () => (await window.libraryApi.initialize()).library!,
    )
    expect(library.albums[0].tracks[0].title).toBe('Direct')
    expect(
      await readFile(
        path.join(library.root, library.albums[0].tracks[0].filePath),
      ),
    ).toEqual(song)
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })

    const back = page.getByRole('button', { name: 'アルバム一覧', exact: true })
    const card = () =>
      page.getByRole('button', { name: `${album} 1曲`, exact: true })
    await back.click()
    if (previouslyTransferred) {
      await expect(card()).toHaveCount(2)
      await card().filter({ hasText: 'PCのアルバム' }).click()
      await page.evaluate(() => {
        window.confirm = () => true
      })
      await downloadAlbum(page, album)
      await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
      await back.click()
      await page.unroute(albumLinkPath)
      await page.reload()
      await expect(networkStatus(page)).toContainText('PC接続中')
    }
    await expect(card()).toHaveCount(1)
    await expect(
      page.getByText('1曲中1曲保存済み', { exact: true }),
    ).toBeVisible()
    const savedRecords = previouslyTransferred ? 2 : 1
    expect(await counts(page)).toEqual({ tracks: savedRecords, media: 1 })
    await card().click()

    album = 'PCで名前を変えたアルバム'
    await pc.evaluate(
      async ({ albumId, title }) => {
        await window.libraryApi.updateAlbum(albumId, {
          title,
          artist: '',
          memo: '',
          tags: [],
        })
      },
      { albumId: library.albums[0].id, title: album },
    )
    await expect(
      page.getByRole('heading', { name: album, exact: true }),
    ).toBeVisible()
    const assertReadOnly = async () => {
      const albumActions = await albumMenu(page, album)
      await expect(
        albumActions.getByRole('button', { name: 'PCへ送る', exact: true }),
      ).toHaveCount(0)
      await expect(
        albumActions.getByRole('button', {
          name: 'アルバム情報を編集',
          exact: true,
        }),
      ).toHaveCount(0)
      await page.keyboard.press('Escape')
      const trackActions = await trackMenu(page, 'Direct')
      await expect(
        trackActions.getByRole('button', {
          name: '曲の情報を編集',
          exact: true,
        }),
      ).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(page.getByText('PCで管理', { exact: true })).toBeVisible()
    }
    await assertReadOnly()
    const added = path.join(root, 'Added.wav')
    const addedAudio = silence()
    addedAudio[44] = 42
    await writeFile(added, addedAudio)
    const chooseFile = (file: string) =>
      app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [file],
        })
      }, file)
    await chooseFile(added)
    await pc.evaluate(
      (id) => window.libraryApi.addTracks(id),
      library.albums[0].id,
    )
    const detail = page.locator(
      '.remote-album-heading .remote-album-save-status',
    )
    await expect(detail).toHaveText('2曲中1曲保存済み')
    await page.evaluate(() => {
      window.confirm = () => true
    })
    await downloadAlbum(page, album)
    await expect(detail).toHaveText('2曲中2曲保存済み')
    await expect
      .poll(() => counts(page))
      .toEqual({ tracks: savedRecords + 1, media: 2 })
    await expect(
      (await albumMenu(page, album)).getByRole('button', {
        name: /まとめて保存/,
      }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await app.evaluate(({ session }) => {
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true })
    })
    await page.reload()
    await assertReadOnly()
    const storageScreen = await storage(page)
    await storageScreen
      .getByRole('button', { name: new RegExp(`^${album} 2曲`) })
      .click()
    await expect(
      storageScreen.getByRole('button', {
        name: 'Directを端末から削除',
        exact: true,
      }),
    ).toHaveCount(1)
    await storageScreen
      .getByRole('button', { name: '保存アルバム一覧に戻る', exact: true })
      .click()
    await closeMenu(page)
    const backup = path.join(root, 'managed-album.zip')
    const exported = await exportSavedZip(
      app,
      await albumMenu(page, album),
      backup,
    )
    expect(exported.album.title).toBe(album)
    expect(exported.tracks.map((track) => track.details.title)).toEqual([
      'Direct',
      'Added',
    ])
    expect(exported.tracks[1].hash).toBe(
      createHash('sha256').update(addedAudio).digest('hex'),
    )
    await chooseFile(backup)
    const reimport = await pc.evaluate(() => window.libraryApi.importAudio())
    expect(reimport?.importSummary).toEqual({ imported: 0, skipped: 2 })
    expect(reimport?.albums).toHaveLength(1)
    expect(reimport?.albums[0].tracks).toHaveLength(2)
    await trackTitle(page, 'Direct').click()
    await expect.poll(() => paused(page)).toBe(false)

    await importAudioFiles(page, {
      name: 'New.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await closeMenu(page)
    expect(await counts(page)).toEqual({ tracks: savedRecords + 2, media: 3 })
    await expect(trackTitle(page, 'New')).toHaveCount(0)
    if (!previouslyTransferred) {
      await deviceLists(page, 'プレイリスト')
      await page
        .getByRole('button', { name: '転送前のリスト', exact: false })
        .first()
        .click()
      await expect(trackTitle(page, 'Direct')).toBeEnabled()
    }
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
}

test('Portable imports folders and manages directly imported albums offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-edit-album-'))
  const longTitle = 'Tango - A Very Long Title for a Narrow Reorder Dialog'
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 430, height: 600 })
    const folder = path.join(root, 'Practice')
    await mkdir(folder)
    await writeFile(path.join(folder, 'Waltz.wav'), silence())
    await writeFile(path.join(folder, `${longTitle}.wav`), silence())
    await writeFile(path.join(folder, 'Notes.txt'), 'Test folder')
    const jacket = await sharp({
      create: { width: 32, height: 48, channels: 3, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    await writeFile(path.join(folder, 'cover.png'), jacket)
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    const importer = await importMusic(page)
    const [folderChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      importer.getByRole('button', { name: 'フォルダごと取り込む' }).click(),
    ])
    await folderChooser.setFiles(folder)
    await expect(
      importer.getByRole('combobox', { name: '保存先', exact: true }),
    ).toHaveCount(0)
    await expect(importer.getByLabel('アルバム名')).toHaveValue('Practice')
    await importer
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
    await closeMenu(page)
    await page
      .getByRole('button', { name: 'Practice 2曲', exact: true })
      .click()
    await (
      await albumMenu(page, 'Practice')
    )
      .getByRole('button', { name: 'アルバム情報を編集' })
      .click()
    const albumEditor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    const danceSection = albumEditor
      .locator('summary')
      .filter({ hasText: 'ダンス種目' })
    const tagsSection = albumEditor
      .locator('summary')
      .filter({ hasText: 'その他のタグ' })
    const otherTags = albumEditor.getByRole('textbox', {
      name: 'その他のタグ',
    })
    const albumWaltz = albumEditor.getByRole('button', {
      name: 'ワルツ',
      exact: true,
    })
    await expect(albumEditor.getByRole('heading')).toBeFocused()
    await expect(albumEditor.getByLabel('メモ')).toBeInViewport({ ratio: 1 })
    await expect(danceSection).toBeInViewport({ ratio: 1 })
    await expect(tagsSection).toBeInViewport({ ratio: 1 })
    await expect(albumWaltz).toBeHidden()
    await expect(otherTags).toBeHidden()
    await albumEditor.getByLabel('アルバム名').fill('Lesson')
    await albumEditor.getByLabel('アーティスト名').fill('My band')
    await albumEditor.getByLabel('メモ').fill('レッスン用')
    await danceSection.click()
    await expectFixedEditorFooter(albumEditor)
    await albumWaltz.click()
    await expect(danceSection).toContainText('ワルツ')
    await tagsSection.click()
    await expect(albumWaltz).toBeHidden()
    await otherTags.fill('パーティ')
    await expect(tagsSection).toContainText('パーティ')
    await albumEditor.getByRole('button', { name: '保存する' }).click()
    await expect(page.getByRole('heading', { name: 'Lesson' })).toBeVisible()
    await expect(page.getByText('レッスン用', { exact: true })).toBeVisible()

    const cover = page.locator('.remote-album-heading img')
    await expect(cover).toBeVisible()
    const artwork = page.getByRole('dialog', { name: 'ジャケット画像を登録' })
    await (
      await otherAlbumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '画像を変更・削除' })
      .click()
    await artwork.getByRole('button', { name: '画像を削除' }).click()
    await expect(cover).not.toBeVisible()
    await (
      await otherAlbumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '画像を登録' })
      .click()
    await artwork.getByLabel('画像ファイルを選択').setInputFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: jacket,
    })
    await expect(cover).toBeVisible()
    const registeredCover = (await cover.getAttribute('src'))!
    await (
      await otherAlbumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '画像の位置を調整' })
      .click()
    const adjust = page.getByRole('dialog', { name: '画像の位置を調整' })
    await adjust
      .getByRole('spinbutton', { name: '傾きを数値で入力' })
      .fill('25')
    await adjust
      .getByRole('spinbutton', { name: '拡大率を数値で入力' })
      .fill('175')
    const adjustedStyle = /rotate\(25deg\).*scale\(1\.75\)/
    await expect(adjust.locator('img')).toHaveAttribute('style', adjustedStyle)
    await adjust.getByRole('button', { name: '保存する' }).click()
    await expect(adjust).toHaveCount(0)
    await expect(cover).toHaveAttribute('style', adjustedStyle)
    await expect(cover).toHaveAttribute('src', registeredCover)
    await expect(cover).toHaveJSProperty('naturalWidth', 32)

    await (
      await trackMenu(page, 'Waltz')
    )
      .getByRole('button', { name: '曲の情報を編集' })
      .click()
    const trackEditor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await expectFixedEditorFooter(trackEditor)
    const danceStyles = trackEditor.getByRole('group', {
      name: 'ダンス種目',
      exact: true,
    })
    const trackTags = trackEditor.getByRole('group', {
      name: 'その他のタグの編集',
      exact: true,
    })
    await expect(danceStyles).toHaveCSS('border-top-width', '1px')
    await expect(trackTags).toHaveCSS('border-top-width', '1px')
    const [stylesBounds, tagsBounds] = await Promise.all([
      danceStyles.boundingBox(),
      trackTags.boundingBox(),
    ])
    expect(tagsBounds!.y).toBeGreaterThan(
      stylesBounds!.y + stylesBounds!.height,
    )
    await expect(
      trackTags.getByRole('group', { name: 'その他のタグ候補' }),
    ).toBeVisible()
    await danceStyles
      .getByRole('group', { name: 'スタンダード', exact: true })
      .getByRole('button', { name: 'ワルツ', exact: true })
      .click()
    const jitterbug = trackEditor
      .getByRole('group', { name: 'パーティダンス', exact: true })
      .getByRole('button', { name: 'ジルバ', exact: true })
    await jitterbug.click()
    const trackTagInput = trackTags.getByRole('textbox', {
      name: 'その他のタグ',
    })
    await trackTagInput.fill('デモ、、予備')
    await trackTagInput.evaluate((input: HTMLInputElement) =>
      input.setSelectionRange(3, 3),
    )
    await page.keyboard.insertText('れ')
    const tagSuggestions = trackTags.getByRole('group', {
      name: 'その他のタグ候補',
    })
    await expect(tagSuggestions.getByRole('button')).toHaveCount(1)
    await tagSuggestions
      .getByRole('button', { name: '＋ レッスン', exact: true })
      .click()
    await expect(trackTagInput).toHaveValue('デモ, レッスン, 予備')
    await expect(
      trackEditor.getByRole('button', { name: 'タグ「デモ」を外す' }),
    ).toBeVisible()
    await trackEditor.getByLabel('曲名').fill('Waltz Edited')
    await trackEditor.getByRole('spinbutton', { name: 'BPM' }).fill('93.5')
    await trackEditor.getByLabel('メモ').fill('レッスンの最後に再生')
    await trackEditor.getByRole('button', { name: '保存する' }).click()
    const waltz = trackTitle(page, 'Waltz Edited')
    await expect(waltz).toBeVisible()
    await expect(
      waltz.locator('.portable-edit-tags, .portable-edit-memo'),
    ).toHaveCount(0)
    await expect(waltz.locator('strong')).toHaveCSS('white-space', 'nowrap')
    await expect(waltz.locator('.remote-track-details')).toHaveCount(1)
    const waltzTime = waltz.locator('.remote-track-time')
    await expect(waltzTime).toHaveText('0:30')
    await (
      await menu(page)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    const display = page.getByRole('dialog', { name: '表示設定', exact: true })
    const otherSuggestions = display.getByRole('switch', {
      name: 'その他のタグボタンを表示',
    })
    await otherSuggestions.click()
    await expect(otherSuggestions).not.toBeChecked()
    await display.getByRole('button', { name: 'ライブラリに戻る' }).click()
    // Match a song imported by a version that did not store duration.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('dance-portable', 1)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('tracks', 'readwrite')
        const store = tx.objectStore('tracks')
        const request = store.getAll()
        request.onsuccess = () => {
          const track = request.result.find((track) => track.title === 'Waltz')
          delete track.duration
          store.put(track)
        }
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      db.close()
    })
    await page.reload()
    await expect(waltzTime).toHaveText('—')
    await (
      await trackMenu(page, 'Waltz Edited')
    )
      .getByRole('button', { name: '曲の情報を編集' })
      .click()
    await expect(
      trackEditor.getByRole('group', { name: 'その他のタグ候補' }),
    ).toHaveCount(0)
    await expect(
      trackEditor.getByRole('button', { name: 'タグ「デモ」を外す' }),
    ).toHaveCount(0)
    await expect(
      trackEditor.getByRole('textbox', { name: 'その他のタグ' }),
    ).toHaveValue('デモ, レッスン, 予備')
    await expect(
      trackEditor.getByRole('spinbutton', { name: 'BPM' }),
    ).toHaveValue('93.5')
    await expect(
      trackEditor
        .getByRole('group', { name: 'ダンス種目' })
        .getByRole('button', { name: 'ワルツ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(jitterbug).toHaveAttribute('aria-pressed', 'true')
    await trackEditor.getByRole('button', { name: 'キャンセル' }).click()
    await (
      await albumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: 'アルバム情報を編集' })
      .click()
    await expect(danceSection).toContainText('ワルツ')
    await expect(tagsSection).toContainText('パーティ')
    await tagsSection.click()
    await expect(
      albumEditor.getByRole('group', { name: 'その他のタグ候補' }),
    ).toHaveCount(0)
    await expect(
      albumEditor.getByRole('button', { name: 'タグ「パーティ」を外す' }),
    ).toHaveCount(0)
    await expect(otherTags).toHaveValue('パーティ')
    await albumEditor.getByRole('button', { name: 'キャンセル' }).click()
    await (
      await albumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '曲を並べ替え' })
      .click()
    const reorder = page.getByRole('dialog', { name: '曲を並べ替え' })
    const [gripBounds, titleBounds] = await Promise.all([
      reorder.getByRole('button', { name: `${longTitle}を移動` }).boundingBox(),
      reorder.getByText(longTitle, { exact: true }).boundingBox(),
    ])
    expect(titleBounds!.x).toBeGreaterThanOrEqual(
      gripBounds!.x + gripBounds!.width,
    )
    expect(titleBounds!.y).toBeLessThan(gripBounds!.y + gripBounds!.height)
    await reorder
      .getByRole('button', { name: 'Waltz Editedを移動' })
      .press('ArrowUp')
    await expect(reorder.locator('li span')).toHaveText([
      'Waltz Edited',
      longTitle,
    ])
    await reorder.getByRole('button', { name: '閉じる', exact: true }).click()

    await (
      await albumMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '曲を追加' })
      .click()
    const add = page.getByRole('dialog', { name: '曲を追加' })
    await audioInput(add).setInputFiles({
      name: 'Samba.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await add.getByRole('button', { name: '曲を追加する' }).click()
    await expect(trackTitle(page, 'Samba')).toBeVisible()
    await trackTitle(page, 'Waltz Edited').click()
    await expect.poll(() => paused(page)).toBe(false)
    await expect(waltzTime).toHaveText('0:30')
    await page.setViewportSize({ width: 430, height: 732 })
    const playerDetails = await openPlayer(page)
    const tagRow = playerDetails.locator('.remote-player-detail-tags')
    await expect(tagRow.locator('.track-other-tag:visible')).toHaveText([
      'ワルツ',
      'ジルバ',
    ])
    await expect(tagRow.locator('.track-other-tag-count:visible')).toHaveText(
      '+3',
    )
    const body = playerDetails.locator('.remote-player-details-body')
    expect(
      await body.evaluate(
        (element) => element.scrollHeight <= element.clientHeight,
      ),
    ).toBe(true)
    const playerMenu = playerDetails.getByRole('button', {
      name: '再生中の曲のメニュー',
    })
    const tagMenuItem = playerDetails.getByRole('button', {
      name: 'タグ一覧',
      exact: true,
    })
    await playerMenu.click()
    await expect(tagMenuItem).toBeVisible()
    await expect(
      playerDetails.getByRole('button', {
        name: 'アルバムを開く',
        exact: true,
      }),
    ).toHaveCount(0)
    await playerMenu.press('Escape')
    await expect(tagMenuItem).not.toBeVisible()
    await expect(playerDetails).toBeVisible()
    await playerMenu.click()
    await tagMenuItem.click()
    const playerTags = page.getByRole('dialog', { name: 'タグ', exact: true })
    await expect(playerTags.getByRole('listitem')).toHaveText([
      'ワルツ',
      'ジルバ',
      'デモ',
      'レッスン',
      '予備',
    ])
    await playerTags.getByRole('button', { name: 'タグを閉じる' }).click()
    await expect(playerMenu).toBeFocused()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    await page.setViewportSize({ width: 430, height: 600 })
    await (
      await trackMenu(page, 'Waltz Edited')
    )
      .getByRole('button', { name: '曲を削除' })
      .click()
    const deletion = page.getByRole('dialog', { name: '曲を削除しますか？' })
    await deletion.getByRole('button', { name: '削除する' }).click()
    await expect(trackTitle(page, 'Waltz Edited')).not.toBeVisible()
    await expect.poll(() => paused(page)).toBe(true)
    await expect.poll(() => counts(page)).toEqual({ tracks: 3, media: 1 })

    await page.reload()
    await expect(page.getByRole('heading', { name: 'Lesson' })).toBeVisible()
    await expect(cover).toHaveAttribute('style', adjustedStyle)
    await expect(cover).toHaveJSProperty('naturalWidth', 32)
    const openDeleted = async () => {
      await (
        await otherAlbumMenu(page, 'Lesson')
      )
        .getByRole('button', { name: '削除した曲' })
        .click()
      return page.getByRole('dialog', { name: '削除した曲' })
    }
    let trash = await openDeleted()
    await trash.getByRole('button', { name: 'Waltz Editedを復元' }).click()
    await trash.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(trackTitle(page, 'Waltz Edited')).toBeVisible()
    await expect(waltzTime).toHaveText('0:30')
    await (
      await trackMenu(page, 'Samba')
    )
      .getByRole('button', { name: '曲を削除' })
      .click()
    await deletion.getByRole('button', { name: '削除する' }).click()
    trash = await openDeleted()
    await trash.getByRole('button', { name: 'Sambaを完全に削除' }).click()
    await page
      .getByRole('dialog', { name: '曲を完全に削除しますか？' })
      .getByRole('button', { name: '完全に削除する' })
      .click()
    await expect(trash.getByText('削除した曲はありません。')).toBeVisible()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
    await trash.getByRole('button', { name: '閉じる', exact: true }).click()

    await importAudioFiles(page, {
      name: 'Solo.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(() => counts(page)).toEqual({ tracks: 3, media: 1 })
    await closeMenu(page)
    await trackTitle(page, 'Waltz Edited').click()
    await expect.poll(() => paused(page)).toBe(false)
    await page.setViewportSize({ width: 320, height: 700 })
    const savedAlbums = await storage(page)
    await expect(page.locator('.portable-drawer')).toHaveCount(0)
    await expect(savedAlbums.getByText('3曲を保存済み')).toBeVisible()
    const soloFolder = savedAlbums.getByRole('button', {
      name: /^端末から取り込み 1曲/,
    })
    await soloFolder.click()
    await expect(savedAlbums.getByText('Solo', { exact: true })).toBeVisible()
    await expect(
      savedAlbums.getByText('Waltz Edited', { exact: true }),
    ).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    const backToFolders = savedAlbums.getByRole('button', {
      name: '保存アルバム一覧に戻る',
    })
    await backToFolders.click()
    await expect(soloFolder).toBeFocused()
    await savedAlbums.getByRole('button', { name: /^Lesson 2曲/ }).click()
    await expect(
      savedAlbums.getByText('Waltz Edited', { exact: true }),
    ).toBeVisible()
    await expect(savedAlbums.getByText('Solo', { exact: true })).toHaveCount(0)
    await savedAlbums
      .getByRole('button', { name: 'アルバムを削除', exact: true })
      .click()
    await confirmSavedDeletion(page)
    await expect(
      savedAlbums.getByText('このアルバムに保存した曲はありません。'),
    ).toBeVisible()
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await expect.poll(() => paused(page)).toBe(true)
    await backToFolders.click()
    await expect(
      savedAlbums.getByRole('button', { name: /^Lesson / }),
    ).toHaveCount(0)
    await expect(soloFolder).toBeVisible()
    await savedAlbums.getByRole('button', { name: 'ライブラリに戻る' }).click()
    await expect(page.getByRole('button', { name: /^Lesson / })).toHaveCount(0)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable permanently deletes all trashed tracks without removing an active track or its shared audio', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-purge-trash-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 320, height: 640 })
    const shared = silence()
    const unique = silence()
    unique[44] = 1
    const folder = path.join(root, 'Bulk test album')
    await mkdir(folder)
    await writeFile(path.join(folder, 'First.wav'), shared)
    await writeFile(path.join(folder, 'Second.wav'), unique)
    await writeFile(path.join(folder, 'Keep.wav'), shared)
    const importer = await importMusic(page)
    const [folderChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      importer.getByRole('button', { name: 'フォルダごと取り込む' }).click(),
    ])
    await folderChooser.setFiles(folder)
    await importer
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 3, media: 2 })
    await closeMenu(page)
    await page
      .getByRole('button', { name: 'Bulk test album 3曲', exact: true })
      .click()
    for (const title of ['First', 'Second']) {
      await (
        await trackMenu(page, title)
      )
        .getByRole('button', { name: '曲を削除', exact: true })
        .click()
      await page
        .getByRole('dialog', { name: '曲を削除しますか？', exact: true })
        .getByRole('button', { name: '削除する', exact: true })
        .click()
    }
    await (
      await otherAlbumMenu(page, 'Bulk test album')
    )
      .getByRole('button', { name: '削除した曲', exact: true })
      .click()
    const deleted = page.getByRole('dialog', {
      name: '削除した曲',
      exact: true,
    })
    await deleted.getByRole('button', { name: 'すべて完全に削除…' }).click()
    const confirmation = page.getByRole('dialog', {
      name: '削除した曲をすべて完全に削除しますか？',
    })
    await expect(confirmation).toContainText(
      '「Bulk test album」の削除済み 2曲',
    )
    await confirmation
      .getByRole('button', { name: '完全に削除する', exact: true })
      .click()
    await expect(deleted.getByText('削除した曲はありません。')).toBeVisible()
    await deleted.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await expect(trackTitle(page, 'Keep')).toBeVisible()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable reload restores an offline album, selected song, query and scroll without starting playback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-view-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 430, height: 600 })
    for (let index = 1; index <= 9; index++) {
      const audio = silence()
      audio[44] = index
      await importAudioFiles(page, {
        name: `Practice ${index}.wav`,
        mimeType: 'audio/wav',
        buffer: audio,
      })
      await expect.poll(async () => (await counts(page)).tracks).toBe(index)
    }
    await closeMenu(page)
    const search = page.getByRole('searchbox', { name: '曲・アルバムを検索' })
    const shell = page.locator('.remote-shell')
    const albumCard = page.getByRole('button', {
      name: '端末から取り込み 9曲',
      exact: true,
    })
    await search.fill('端末から')
    await albumCard.scrollIntoViewIfNeeded()
    const listTop = await shell.evaluate((node) => {
      node.scrollTop += 35
      return node.scrollTop
    })
    expect(listTop).toBeGreaterThan(0)
    await albumCard.click()
    await expectAlbumSearchPosition(page)
    await search.fill('Practice')
    await search.blur()
    const selection = page.getByRole('button', {
      name: 'Practice 1 端末から取り込み',
      exact: true,
    })
    await selection.click()
    await expect.poll(() => paused(page)).toBe(false)
    await shell.evaluate((node) => {
      node.scrollTop = 220
    })
    await expect.poll(() => shell.evaluate((node) => node.scrollTop)).toBe(220)
    await page.reload()
    await expect(search).toHaveValue('Practice')
    await expect(
      page.getByRole('heading', { name: '端末から取り込み', exact: true }),
    ).toBeVisible()
    await expect.poll(() => shell.evaluate((node) => node.scrollTop)).toBe(220)
    await expect(selection.locator('..')).toHaveClass(/\bactive\b/)
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(0)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(page)).toBe(false)
    const back = page.getByRole('button', { name: 'アルバム一覧', exact: true })
    await expect(back).toBeInViewport()
    expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(
      (await page.locator('.remote-header').boundingBox())!.height - 1,
    )
    await back.click()
    await expect(search).toHaveValue('端末から')
    await expect
      .poll(() => shell.evaluate((node) => node.scrollTop))
      .toBe(listTop)
    await albumCard.click()
    await search.fill('Practice')
    // A saved view pointing at a removed album falls back to the shelf.
    await page.evaluate(() => {
      const request = indexedDB.open('dance-portable')
      return new Promise<void>((resolve, reject) => {
        request.onerror = reject
        request.onsuccess = () => {
          const db = request.result
          const transaction = db.transaction(['tracks', 'media'], 'readwrite')
          transaction.objectStore('tracks').clear()
          transaction.objectStore('media').clear()
          transaction.oncomplete = () => {
            db.close()
            resolve()
          }
          transaction.onerror = reject
        }
      })
    })
    await page.reload()
    await expect(
      page.getByRole('heading', { name: 'アルバム', exact: true }),
    ).toBeVisible()
    await expect(search).toHaveValue('')
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable phone text inputs keep 16px type and leave pinch zoom enabled', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-input-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 320, height: 640 })
    await expect(page.getByRole('searchbox')).toHaveCSS('font-size', '16px')
    const connection = await connectionPage(page)
    for (const name of ['初回登録用URL・接続用URL', '端末名']) {
      const input = connection.getByLabel(name, { exact: true })
      await input.focus()
      await expect(input).toHaveCSS('font-size', '16px')
    }
    expect(
      await connection.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true)
    const viewport = await page
      .locator('meta[name=viewport]')
      .getAttribute('content')
    expect(viewport).not.toMatch(/user-scalable\s*=\s*(no|0)|maximum-scale\s*=/)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('phone swipes navigate the library and player without changing playback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-swipe-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 430, height: 760 })
    await importAudioFiles(page, {
      name: 'Practice.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(async () => (await counts(page)).tracks).toBe(1)
    await closeMenu(page)
    const album = page.getByRole('button', {
      name: '端末から取り込み 1曲',
      exact: true,
    })
    await album.click()
    const song = page.getByRole('button', {
      name: 'Practice 端末から取り込み',
      exact: true,
    })
    await expect(song).toBeVisible()

    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 2,
    })
    async function swipe(x: number, y: number, dx: number, dy: number) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      })
      for (const step of [0.25, 0.5, 0.75, 1]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + step * dx, y: y + step * dy }],
        })
      }
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      })
    }
    const row = (await song.boundingBox())!
    await swipe(row.x + 32, row.y + row.height / 2, 32, -108)
    await expect(song).toBeVisible()
    const visibleRow = (await song.boundingBox())!
    await swipe(18, visibleRow.y + visibleRow.height / 2, 105, 1)
    await expect(song).toBeVisible()
    await swipe(visibleRow.x + 35, visibleRow.y + visibleRow.height / 2, 112, 3)
    await expect(album).toBeVisible()
    expect(await paused(page)).toBe(true)

    await album.click()
    await song.click()
    await expect.poll(() => paused(page)).toBe(false)
    const mini = (await page
      .getByRole('button', { name: '再生詳細を開く', exact: true })
      .boundingBox())!
    await swipe(mini.x + mini.width / 2, mini.y + mini.height / 2, 0, -115)
    const details = page.getByRole('dialog', { name: '再生コントロール' })
    await expect(details).toBeVisible()
    await expect(
      details.getByRole('heading', { name: '再生コントロール' }),
    ).toBeFocused()
    const seek = details.getByRole('slider', { name: '再生位置' })
    await seek.scrollIntoViewIfNeeded()
    const slider = (await seek.boundingBox())!
    await swipe(slider.x + 30, slider.y + slider.height / 2, 100, 0)
    await expect(details).toBeVisible()
    const title = (await details
      .getByRole('heading', { name: '再生コントロール' })
      .boundingBox())!
    await swipe(title.x + title.width / 2, title.y + title.height / 2, 2, 110)
    await expect(details).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '再生詳細を開く' }),
    ).not.toBeFocused()
    await expect(song).toBeVisible()
    expect(await paused(page)).toBe(false)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('portable drawer keeps the library compact, supports backdrop and keyboard closing, and preserves local playback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-drawer-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await expect(page.locator('.remote-header button')).toHaveCount(2)
    await expect(
      page.getByRole('button', { name: 'ページを再読み込み' }),
    ).not.toBeVisible()
    for (const width of [320, 430, 820, 1024, 1440, 1920]) {
      const height = width >= 1440 ? 760 : 900
      await page.setViewportSize({ width, height })
      if (width >= 1000)
        await expect(page.locator('.remote-shell')).toHaveClass(
          width >= 1280 ? /portable-sidebar-full/ : /portable-sidebar-compact/,
        )
      else
        await expect(page.locator('.remote-shell')).not.toHaveClass(
          /portable-desktop/,
        )
      const tabs = page.getByRole('navigation', { name: '音楽一覧' })
      const tabsTop = (await tabs.boundingBox())!.y
      const search = page.getByRole('searchbox')
      const searchTop = (await search.boundingBox())!.y
      expect(tabsTop).toBeLessThan(170)
      const pcMode = page.getByRole('button', { name: 'PCで再生', exact: true })
      await expect(pcMode).toBeDisabled()
      await expect(pcMode).toHaveAttribute('aria-pressed', 'false')
      if (width === 320) {
        const network = page.getByRole('button', { name: 'PC接続・登録を開く' })
        await expect(network).toHaveAccessibleDescription('PC未接続')
        await network.click()
        const settings = connectionScreen(page)
        const header = settings.locator('.portable-page-header')
        await expect(header).toBeFocused()
        await expect(header).toHaveCSS('outline-style', 'none')
        await page.keyboard.press('Tab')
        const back = settings.getByRole('button', { name: 'ライブラリに戻る' })
        await expect(back).toBeFocused()
        await expect(back).toHaveCSS('outline-style', 'solid')
        await expect(
          settings.getByRole('button', { name: 'PCへ再接続', exact: true }),
        ).toBeDisabled()
        await expect(
          settings.getByRole('button', {
            name: 'QRコードを読み取る',
            exact: true,
          }),
        ).toBeEnabled()
        await closeMenu(page)
        await expect(network).toBeFocused()
      }
      const deviceMode = page.getByRole('button', {
        name: '端末で再生',
        exact: true,
      })
      await expect(deviceMode).toBeEnabled()
      await expect(deviceMode).toHaveAttribute('aria-pressed', 'true')
      expect((await tabs.boundingBox())!.y).toBe(tabsTop)
      expect((await search.boundingBox())!.y).toBe(searchTop)
      const drawer = await menu(page)
      await expect(
        drawer.getByRole('button', { name: 'PCへ再接続', exact: true }),
      ).toBeDisabled()
      await expect(drawer.getByText(/Dance Music Portable · v/)).toBeAttached()
      expect(
        await drawer.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true)
      await drawer
        .getByRole('button', { name: '保存管理', exact: true })
        .scrollIntoViewIfNeeded()
      const heading = drawer.locator('.portable-drawer-heading')
      await expect(heading).toBeFocused()
      await expect(heading).toHaveCSS('outline-style', 'none')
      await page.screenshot({ path: `.test-data/portable-drawer-${width}.png` })
      if (width === 320) {
        await page.keyboard.press('Tab')
        const close = drawer.getByRole('button', { name: 'メニューを閉じる' })
        await expect(close).toBeFocused()
        await expect(close).toHaveCSS('outline-style', 'solid')
      }
      await page.keyboard.press('Escape')
      await expect(drawer).not.toBeVisible()
      await expect(
        width >= 1000
          ? page
              .locator('.remote-header')
              .getByRole('button', { name: '接続・管理', exact: true })
          : page.getByRole('button', { name: 'メニューを開く', exact: true }),
      ).toBeFocused()
      await menu(page)
      await page.mouse.click(width - 2, 160)
      await expect(drawer).not.toBeVisible()
      await expect(page.locator('.remote-player')).toHaveCSS(
        'position',
        'fixed',
      )
      const player = page.locator('.remote-player')
      const bounds = (await player.boundingBox())!
      expect(bounds.height).toBeLessThan(300)
      if (width < 1000) {
        await expect(player).toHaveClass(/remote-compact-player/)
        expect(bounds.height).toBeLessThan(110)
        await expect(
          player.getByRole('button', { name: '再生詳細を開く', exact: true }),
        ).toBeVisible()
      } else await expect(player).not.toHaveClass(/remote-compact-player/)
      expect(bounds.y + bounds.height).toBeCloseTo(height, 0)
      const cover = (await player.locator('.remote-cover').boundingBox())!
      expect(cover.width).toBeLessThanOrEqual(width >= 1000 ? 56 : 48)
      expect(cover.height).toBeLessThanOrEqual(width >= 1000 ? 56 : 48)
      expect(
        (await page.locator('.remote-search').boundingBox())!.y + 48,
      ).toBeLessThan(bounds.y)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      if (width >= 1280) {
        const sidebar = page.getByRole('complementary', {
          name: 'ライブラリのサイドバー',
        })
        await expect(sidebar).toBeVisible()
        await expect(
          sidebar.getByRole('button', { name: 'CD棚', exact: true }),
        ).toBeVisible()
        const previous = (await page.locator('.remote-library').boundingBox())!
          .width
        await page
          .getByRole('button', { name: 'サイドバーを折りたたむ', exact: true })
          .click()
        await expect(sidebar).toHaveCSS('width', '64px')
        await expect(
          sidebar.getByRole('button', { name: 'CD棚', exact: true }),
        ).toBeVisible()
        expect(
          (await page.locator('.remote-library').boundingBox())!.width,
        ).toBeGreaterThan(previous)
        await page
          .getByRole('button', { name: 'サイドバーを広げる', exact: true })
          .click()
        await expect(sidebar).toBeVisible()
      }
      await page.screenshot({ path: `.test-data/portable-clean-${width}.png` })
    }
    await page.setViewportSize({ width: 430, height: 932 })
    const importer = await importMusic(page)
    const filePicker = importer.getByRole('button', { name: '音源・ZIPを選ぶ' })
    const folderPicker = importer.getByRole('button', {
      name: 'フォルダごと取り込む',
    })
    for (const width of [320, 430, 1440]) {
      await page.setViewportSize({ width, height: 932 })
      await expect(filePicker).toBeVisible()
      await expect(filePicker).toHaveCSS('min-height', '44px')
      await expect(audioInput(importer)).not.toBeVisible()
      await expect(folderPicker).toBeVisible()
      const files = (await filePicker.boundingBox())!
      const folder = (await folderPicker.boundingBox())!
      if (width < 600) {
        expect(files.y + files.height).toBeLessThan(folder.y)
        expect(files.width).toBeGreaterThan(folder.width)
      } else {
        expect(files.y).toBeCloseTo(folder.y)
        expect(files.x + files.width).toBeLessThan(folder.x)
      }
      await expect
        .poll(() =>
          importer.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        )
        .toBe(true)
      await page.screenshot({
        path: `.test-data/portable-file-picker-${width}.png`,
      })
    }
    await page.setViewportSize({ width: 430, height: 932 })
    await importAudioFiles(page, {
      name: 'Practice.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect(page.locator('.toast-success')).toContainText(
      '1曲を端末に取り込みました',
    )
    const notifications = page.getByRole('region', {
      name: '通知',
      exact: true,
    })
    const inImporter = (await notifications.boundingBox())!
    expect(430 - (inImporter.x + inImporter.width)).toBeCloseTo(12, 0)
    expect(932 - (inImporter.y + inImporter.height)).toBeCloseTo(12, 0)
    await closeMenu(page)
    const playbackBar = page.getByRole('contentinfo', { name: '再生操作' })
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 1180, height: 820 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(page.locator('.toast-success')).toBeVisible()
      await expect
        .poll(async () => {
          const popup = (await notifications.boundingBox())!
          const bar = (await playbackBar.boundingBox())!
          return Math.round(bar.y - (popup.y + popup.height))
        })
        .toBe(12)
      const popup = (await notifications.boundingBox())!
      expect(viewport.width - (popup.x + popup.width)).toBeCloseTo(12, 0)
      expect(popup.x).toBeGreaterThanOrEqual(12)
    }
    const libraryTop = await page
      .locator('.remote-library')
      .evaluate((element) => element.getBoundingClientRect().top)
    await expect(page.locator('.toast-success')).toHaveCount(0, {
      timeout: 4500,
    })
    expect(
      await page
        .locator('.remote-library')
        .evaluate((element) => element.getBoundingClientRect().top),
    ).toBe(libraryTop)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Practice 端末から取り込み', exact: true })
      .click()
    await closePlayer(page)
    await expect.poll(() => paused(page)).toBe(false)
    const playingSource = await page
      .locator('audio')
      .evaluate((a) => (a as HTMLAudioElement).currentSrc)
    for (const [width, height] of [
      [820, 1000],
      [1024, 1366],
      [900, 768],
    ]) {
      await page.setViewportSize({ width, height })
      const mini = page.locator('.remote-compact-player')
      await expect(mini).toBeVisible()
      expect((await mini.boundingBox())!.height).toBeLessThan(110)
      await expect(mini).toContainText('Practice')
      await page.screenshot({
        path: `.test-data/portable-mini-player-${width}.png`,
      })
      const details = await openPlayer(page)
      await expect(
        details.getByRole('button', { name: '速度を5%上げる' }),
      ).toBeEnabled()
      const slider = details.getByRole('slider', { name: '音量', exact: true })
      expect((await slider.boundingBox())!.width).toBeGreaterThan(240)
      await details.getByRole('button', { name: '速度を5%上げる' }).click()
      await expect(details).toContainText('105%')
      await details.getByRole('button', { name: '速度を100%に戻す' }).click()
      await expect(details).toContainText('100%')
      expect(await paused(page)).toBe(false)
      expect(
        await page
          .locator('audio')
          .evaluate((a) => (a as HTMLAudioElement).currentSrc),
      ).toBe(playingSource)
      await page.screenshot({
        path: `.test-data/portable-player-details-${width}.png`,
      })
      await closePlayer(page)
      await expect(
        page.getByRole('button', { name: '再生詳細を開く', exact: true }),
      ).not.toBeFocused()
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    const desktopSidebar = page.getByRole('complementary', {
      name: 'ライブラリのサイドバー',
    })
    await expect(desktopSidebar).toBeVisible()
    await page
      .getByRole('button', { name: 'サイドバーを折りたたむ', exact: true })
      .click()
    expect(await paused(page)).toBe(false)
    await expect(
      page.getByRole('button', {
        name: 'Practice 端末から取り込み',
        exact: true,
      }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'サイドバーを広げる', exact: true })
      .click()
    expect(await paused(page)).toBe(false)
    await page.setViewportSize({ width: 430, height: 932 })
    for (const open of [connectionPage, importMusic, storage]) {
      const screen = await open(page)
      await expect(screen).toBeVisible()
      await expect(page.locator('.portable-drawer')).toHaveCount(0)
      const back = screen.getByRole('button', { name: 'ライブラリに戻る' })
      await expect(screen.locator('.portable-page-header')).toBeFocused()
      expect(await paused(page)).toBe(false)
      await back.click()
      await expect(
        page.getByRole('button', {
          name: 'Practice 端末から取り込み',
          exact: true,
        }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'メニューを開く', exact: true }),
      ).toBeFocused()
      expect(await paused(page)).toBe(false)
    }
    await storage(page)
    await expect(
      page.getByRole('region', { name: '保存管理', exact: true }),
    ).toContainText('1曲を保存済み')
    expect(await paused(page)).toBe(false)
    await page.evaluate(() =>
      Object.defineProperty(navigator.storage, 'persist', {
        configurable: true,
        value: async () => false,
      }),
    )
    await page
      .getByRole('button', { name: '永続保存をリクエスト', exact: true })
      .click()
    await expect(page.locator('.toast-warning')).toBeVisible()
    await page.locator('.toast-warning button').click()
    await expect(page.locator('.toast-warning')).toHaveCount(0)
    await expect(
      page.getByRole('dialog', { name: '保存管理', exact: true }),
    ).toBeVisible()
    expect(await paused(page)).toBe(false)
    await closeMenu(page)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '停止', exact: true })
      .click()
    await closePlayer(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page
      .getByRole('button', { name: 'サイドバーを折りたたむ', exact: true })
      .click()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<boolean | undefined>((resolve, reject) => {
              const request = indexedDB.open('dance-portable', 1)
              request.onerror = () => reject(request.error)
              request.onsuccess = () => {
                const db = request.result
                const transaction = db.transaction('settings')
                const setting = transaction
                  .objectStore('settings')
                  .get('sidebarOpen')
                transaction.oncomplete = () => {
                  resolve(setting.result?.value)
                  db.close()
                }
                transaction.onerror = () => {
                  reject(transaction.error)
                  db.close()
                }
              }
            }),
        ),
      )
      .toBe(false)
    await page.reload()
    await expect(
      page.getByRole('button', { name: 'サイドバーを広げる', exact: true }),
    ).toBeVisible()
    await expect(desktopSidebar).toHaveCSS('width', '64px')
    const playlists = desktopSidebar.getByRole('button', {
      name: 'プレイリスト',
      exact: true,
    })
    await playlists.click()
    await expect(playlists).toHaveAttribute('aria-pressed', 'true')
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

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

test('portable saved audio plays on song clicks, respects persisted select-only settings and never starts on reload', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-offline-'))
  const profile = path.join(root, 'profile')
  let host: ChildProcess | null = await server()
  let app = await launch(profile)
  try {
    let page = await portable(app)
    await expect(
      page.getByRole('button', { name: 'アプリを更新', exact: true }),
    ).not.toBeVisible()
    await importMusic(page)
    const file = {
      name: 'Lesson.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    }
    await importAudioFiles(page, file)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await importAudioFiles(page, file)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await storage(page)
    await expect(
      page.getByRole('region', { name: '保存管理', exact: true }),
    ).toContainText(/1\s*曲を保存済み/)
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    const lesson = page.getByRole('button', {
      name: 'Lesson 端末から取り込み',
      exact: true,
    })
    await lesson.locator('.remote-track-time').click()
    await expect.poll(() => paused(page)).toBe(false)
    let settings = await localSettings(page)
    const selectOnly = () =>
      settings.getByRole('switch', {
        name: '曲名のクリックは選択だけ',
        exact: true,
      })
    const protectTrackStart = () =>
      settings.getByRole('switch', { name: '曲の頭切れを防ぐ', exact: true })
    const keepPitch = () =>
      settings.getByRole('switch', { name: '音程をキープ', exact: true })
    await expect(
      settings.getByRole('radio', { name: /直接再生/ }),
    ).toBeDisabled()
    await expect(selectOnly()).not.toBeChecked()
    await expect(protectTrackStart()).toBeChecked()
    await expect(keepPitch()).toBeChecked()
    await selectOnly().check()
    await protectTrackStart().uncheck()
    await keepPitch().uncheck()
    await settings
      .getByRole('button', { name: '再生設定を閉じる', exact: true })
      .click()
    // Explicitly enabled select-only stops current playback and waits for ▶.
    await lesson.locator('.remote-track-time').click()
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
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'invalid.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from('not audio'),
    })
    await expect(
      page.getByRole('alert').filter({ hasText: 'MP3・M4A・WAV' }),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.evaluate(() =>
      Object.defineProperty(navigator.storage, 'estimate', {
        configurable: true,
        value: async () => ({ usage: 1, quota: 1 }),
      }),
    )
    const extra = silence()
    extra[100] = 1
    await importAudioFiles(page, {
      name: 'Full.wav',
      mimeType: 'audio/wav',
      buffer: extra,
    })
    await expect(
      page.getByRole('alert').filter({ hasText: '保存容量が不足' }),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    await page.evaluate(() =>
      Reflect.deleteProperty(navigator.storage, 'estimate'),
    )
    await closeMenu(page)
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
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Lesson 端末から取り込み', exact: true })
      .click()
    await expect(await openPlayer(page)).toContainText('105%')
    expect(await paused(page)).toBe(true)
    await expect(page.locator('audio')).toHaveJSProperty(
      'preservesPitch',
      false,
    )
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
    settings = await localSettings(page)
    await expect(selectOnly()).toBeChecked()
    await expect(protectTrackStart()).not.toBeChecked()
    await expect(keepPitch()).not.toBeChecked()
    await selectOnly().uncheck()
    await protectTrackStart().check()
    await keepPitch().check()
    await page.keyboard.press('Escape')
    await expect(settings).not.toBeVisible()
    await page.reload()
    expect(await paused(page)).toBe(true)
    settings = await localSettings(page)
    await expect(selectOnly()).not.toBeChecked()
    await expect(protectTrackStart()).toBeChecked()
    await expect(keepPitch()).toBeChecked()
    await settings
      .getByRole('button', { name: '再生設定を閉じる', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Lesson 端末から取り込み', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable shows a pending selection immediately and plays only the latest tap', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-selection-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    const second = silence()
    second[second.length - 1] = 1
    await importAudioFiles(page, [
      { name: 'Alpha.wav', mimeType: 'audio/wav', buffer: silence() },
      { name: 'Beta.wav', mimeType: 'audio/wav', buffer: second },
    ])
    await closeMenu(page)
    await page.getByRole('button', { name: '端末から取り込み 2曲' }).click()
    await (
      await trackMenu(page, 'Alpha')
    )
      .getByRole('button', { name: '曲の情報を編集', exact: true })
      .click()
    const editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor.getByRole('button', { name: 'ワルツ', exact: true }).click()
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await (
      await menu(page)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    await page
      .getByRole('dialog', { name: '表示設定', exact: true })
      .getByRole('button', { name: 'タグを優先', exact: true })
      .click()
    await closeMenu(page)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      const prototype = IDBObjectStore.prototype
      const get = prototype.get
      prototype.get = function (key) {
        const request = get.call(this, key)
        if (this.name !== 'media') return request
        prototype.get = get
        Object.defineProperty(request, 'onsuccess', {
          set(listener: (event: Event) => void) {
            request.addEventListener('success', (event) => {
              Object.assign(window, {
                releaseMedia: () => listener.call(request, event),
              })
            })
          },
        })
        return request
      }
    })
    const alpha = page.getByRole('button', {
      name: 'Alpha 端末から取り込み',
      exact: true,
    })
    const beta = page.getByRole('button', {
      name: 'Beta 端末から取り込み',
      exact: true,
    })
    const controller = page.getByRole('contentinfo', { name: '再生操作' })
    await alpha.click()
    await expect(alpha.locator('..')).toHaveAttribute('aria-current', 'true')
    const phoneTrack = controller.getByRole('button', {
      name: '再生詳細を開く',
    })
    await expect(phoneTrack.locator('strong')).toHaveText('ワルツ')
    await expect(phoneTrack.locator('small')).toHaveText('Alpha')
    await expect(phoneTrack.getByText('読み込み中')).toBeInViewport({
      ratio: 1,
    })
    await expect(phoneTrack).toHaveAccessibleDescription(
      /ワルツ.*読み込み中.*Alpha/,
    )
    await page.setViewportSize({ width: 1280, height: 860 })
    const desktopTrack = controller.getByRole('button', {
      name: '再生中のアルバムを開く',
      exact: true,
    })
    await expect(desktopTrack.locator('strong')).toHaveText('ワルツ')
    await expect(desktopTrack.locator('small')).toHaveText('Alpha')
    await expect(desktopTrack.getByText('読み込み中')).toBeInViewport({
      ratio: 1,
    })
    await expect(
      controller.getByRole('button', { name: '停止', exact: true }),
    ).toBeEnabled()
    await expect.poll(() => paused(page)).toBe(true)
    await beta.click()
    await expect(beta.locator('..')).toHaveAttribute('aria-current', 'true')
    await expect.poll(() => paused(page)).toBe(false)
    await page.waitForFunction(() => 'releaseMedia' in window)
    await page.evaluate(() =>
      (window as Window & { releaseMedia?: () => void }).releaseMedia!(),
    )
    await expect(controller).toContainText('Beta')
    await expect(controller).not.toContainText('読み込み中')
    await expect.poll(() => paused(page)).toBe(false)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable can stop and replay before the previous local play promise settles', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-transport-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await importAudioFiles(page, {
      name: 'Practice.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await closeMenu(page)
    await page.getByRole('button', { name: '端末から取り込み 1曲' }).click()
    await page
      .getByRole('button', { name: 'Practice 端末から取り込み' })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    const controller = page.getByRole('contentinfo', { name: '再生操作' })
    const play = controller.getByRole('button', { name: '再生', exact: true })
    const stop = controller.getByRole('button', { name: '停止', exact: true })
    await stop.click()
    await page.evaluate(() => {
      const prototype = HTMLMediaElement.prototype
      const original = prototype.play
      prototype.play = async function () {
        prototype.play = original
        await original.call(this)
        await new Promise<void>((resolve) => {
          Reflect.set(window, 'releaseLocalPlay', resolve)
        })
      }
    })
    await play.click()
    await page.waitForFunction(() => 'releaseLocalPlay' in window)
    await expect(
      controller.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await stop.click()
    expect(await paused(page)).toBe(true)
    await play.click()
    await expect.poll(() => paused(page)).toBe(false)
    await page.evaluate(() => Reflect.get(window, 'releaseLocalPlay')())
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('portable song rows use source icons and player titles scroll automatically only when overflowing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-titles-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  const longTitle =
    '01 とても長い曲名のワルツ・クリスマスパーティーの最後に踊る特別な一曲・オーケストラによるロングバージョン'
  try {
    const page = await portable(app)
    await importMusic(page)
    for (const [index, title] of [longTitle, '02 Tango'].entries()) {
      const buffer = silence()
      buffer[100] = index + 1
      await importAudioFiles(page, {
        name: `${title}.wav`,
        mimeType: 'audio/wav',
        buffer,
      })
      await expect
        .poll(() => counts(page))
        .toEqual({
          tracks: index + 1,
          media: index + 1,
        })
    }
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 2曲', exact: true })
      .click()
    await expect(page.locator('.remote-row-play')).toHaveCount(0)
    await expect(
      page
        .locator('.remote-track')
        .getByRole('img', { name: '端末で取り込み', exact: true }),
    ).toHaveCount(2)
    const indicators = page.locator('.remote-track-source')
    await expect(indicators).toHaveText(['', ''])
    await expect(indicators.locator('svg.lucide-smartphone')).toHaveCount(2)
    const longRow = trackTitle(page, longTitle)
    const rowTitle = longRow.locator('.track-tag-name')
    const expectEllipsis = async () => {
      await expect(rowTitle).toHaveCSS('text-overflow', 'ellipsis')
      await expect(rowTitle).toHaveCSS('white-space', 'nowrap')
      expect(
        await rowTitle.evaluate((title) => title.scrollWidth),
      ).toBeGreaterThan((await rowTitle.boundingBox())!.width)
    }
    await expectEllipsis()
    await longRow.click()
    await expect.poll(() => paused(page)).toBe(false)
    // Playing rows retain their number, without a second playback indicator.
    await expect(
      page.locator('.remote-track.active .remote-track-number'),
    ).toHaveText('01')
    const source = await page
      .locator('audio')
      .evaluate((audio) => (audio as HTMLAudioElement).currentSrc)
    const miniTitle = page.locator('strong.remote-scrolling-title')
    for (const width of [320, 820]) {
      await page.setViewportSize({ width, height: 1000 })
      await page
        .getByRole('button', { name: 'プレイリスト', exact: true })
        .click()
      await expect(miniTitle).toHaveText(longTitle)
      await expect(miniTitle).toHaveAttribute('data-overflow', 'true')
      await expect
        .poll(() =>
          miniTitle.locator('span').evaluate((span) => {
            const transform = getComputedStyle(span).transform
            return transform === 'none'
              ? 0
              : new DOMMatrixReadOnly(transform).m41
          }),
        )
        .toBeLessThan(-2)
      const details = await openPlayer(page)
      const title = details.getByRole('heading', {
        name: longTitle,
        exact: true,
      })
      await expect(title).toHaveAttribute('data-overflow', 'true')
      await expect(title).toHaveCSS('white-space', 'nowrap')
      await expect(title.locator('span')).toHaveCSS(
        'animation-name',
        'remote-title-scroll',
      )
      const movement = await title.evaluate((element) => {
        const span = element.querySelector('span')!
        const animation = span.getAnimations()[0]
        const duration = Number(animation.effect!.getTiming().duration)
        animation.pause()
        animation.currentTime = duration / 2
        return {
          x: new DOMMatrixReadOnly(getComputedStyle(span).transform).m41,
          height: element.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(element).lineHeight),
          fits: document.documentElement.scrollWidth <= innerWidth,
        }
      })
      expect(movement.x).toBeLessThan(0)
      expect(movement.height).toBeCloseTo(movement.lineHeight, 0)
      expect(movement.fits).toBe(true)
      await page.screenshot({ path: `.test-data/portable-title-${width}.png` })
      expect(await paused(page)).toBe(false)
      expect(
        await page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentSrc),
      ).toBe(source)
      const openAlbum = details.getByRole('button', {
        name: '端末から取り込みを開く',
        exact: true,
      })
      await expect(openAlbum).toBeVisible()
      await expect(openAlbum.locator('.lucide-chevron-right')).toBeVisible()
      const bounds = await openAlbum.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      await page.screenshot({
        path: `.test-data/portable-player-album-${width}.png`,
      })
      await openAlbum.click()
      await expect(details).not.toBeVisible()
      await expect(
        page.getByRole('heading', { name: '端末から取り込み', exact: true }),
      ).toBeVisible()
      await expect(trackTitle(page, longTitle)).toBeVisible()
      expect(await paused(page)).toBe(false)
      expect(
        await page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentSrc),
      ).toBe(source)
    }
    await page.setViewportSize({ width: 1280, height: 1000 })
    await expect(miniTitle).toHaveAttribute('data-overflow', 'true')
    await expect(miniTitle.locator('span')).toHaveCSS(
      'animation-name',
      'remote-title-scroll',
    )
    await page.setViewportSize({ width: 820, height: 1000 })
    const reducedMotionDetails = await openPlayer(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(miniTitle.locator('span')).toHaveCSS('animation-name', 'none')
    const reducedMotionTitle = reducedMotionDetails.locator(
      '.remote-scrolling-title',
    )
    await expect(reducedMotionTitle.locator('span')).toHaveCSS(
      'animation-name',
      'none',
    )
    await expect(reducedMotionTitle).toHaveCSS('overflow-x', 'auto')
    await closePlayer(page)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await trackTitle(page, '02 Tango').click()
    await expect(miniTitle).toHaveText('02 Tango')
    await expect(miniTitle).toHaveAttribute('data-overflow', 'false')
    await expect(miniTitle.locator('span')).toHaveCSS('animation-name', 'none')
    const details = await openPlayer(page)
    const short = details.getByRole('heading', {
      name: '02 Tango',
      exact: true,
    })
    await expect(short).toHaveAttribute('data-overflow', 'false')
    await expect(short.locator('span')).toHaveCSS('animation-name', 'none')
    await details.getByRole('button', { name: '停止', exact: true }).click()
    await expect.poll(() => paused(page)).toBe(true)
    await closePlayer(page)
    await page.setViewportSize({ width: 430, height: 932 })
    await (
      await trackMenu(page, longTitle)
    )
      .getByRole('button', { name: '曲の情報を編集', exact: true })
      .click()
    const editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor.getByRole('button', { name: 'ワルツ', exact: true }).click()
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await (
      await menu(page)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    const display = page.getByRole('dialog', { name: '表示設定', exact: true })
    await display
      .getByRole('button', { name: 'タグを優先', exact: true })
      .click()
    await closeMenu(page)
    await expect(longRow.locator('strong')).toHaveText('ワルツ')
    await expect(longRow.locator('.track-other-tags')).toHaveCount(0)
    await expectEllipsis()
    await longRow.click()
    const miniTagTrack = page.getByRole('button', {
      name: '再生詳細を開く',
      exact: true,
    })
    await expect(miniTagTrack.locator('strong')).toHaveText('ワルツ')
    const miniTagTitle = miniTagTrack.locator('small')
    await expect(miniTagTitle).toHaveText(longTitle)
    await expect(miniTagTitle).toHaveCSS('text-overflow', 'ellipsis')
    const tagDetails = await openPlayer(page)
    const detailTitle = tagDetails.locator(
      '.remote-player-detail-original-title',
    )
    await expect(detailTitle).toHaveText(longTitle)
    await expect(detailTitle).toHaveCSS('text-overflow', 'ellipsis')
    await expect(tagDetails.locator('.remote-player-detail-tags')).toHaveCount(
      0,
    )
    await closePlayer(page)
    await page.setViewportSize({ width: 1194, height: 834 })
    const desktopMini = page
      .getByRole('contentinfo', { name: '再生操作', exact: true })
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
    await expect(desktopMini.locator('strong')).toHaveText('ワルツ')
    await expect(desktopMini.locator('small')).toHaveText(longTitle)
    await expect(desktopMini.locator('small')).toHaveCSS(
      'text-overflow',
      'ellipsis',
    )
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('saved album metadata and jackets follow PC edits, survive offline restart and retain audio on failed image transfers', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-artwork-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  let releaseImages = () => {}
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    const source = path.join(root, 'Jackets')
    await mkdir(source)
    for (const title of ['One', 'Two']) {
      const audio = silence()
      audio[100] = title.length
      await writeFile(path.join(source, `${title}.wav`), audio)
    }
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
    const url = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      const status = await window.libraryApi.setPortableRemoteEnabled(true)
      return status.portableConnections[0].url
    })
    const link = pcInvitation(url)
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    await page.getByRole('button', { name: 'Jackets 2曲', exact: true }).click()
    await downloadAlbum(page, 'Jackets')
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
    await expect(
      (await albumMenu(page, 'Jackets')).getByRole('button', {
        name: 'アルバム情報を編集',
      }),
    ).toHaveCount(0)
    await expect(
      (await trackMenu(page, 'One')).getByRole('button', {
        name: '曲の情報を編集',
      }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    // Read persisted jacket information separately from the connected PC view.
    const saved = () =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve) => {
          const req = indexedDB.open('dance-portable', 1)
          req.onsuccess = () => resolve(req.result)
        })
        const tx = db.transaction(['tracks', 'media'])
        const req = tx.objectStore('tracks').getAll()
        const tracks = await new Promise<
          import('../../portable/src/storage/library').SavedTrack[]
        >((resolve) => {
          req.onsuccess = () => resolve(req.result)
        })
        const media = tx.objectStore('media').getAll()
        const blobs = await new Promise<{ hash: string; blob: Blob }[]>(
          (resolve) => {
            media.onsuccess = () => resolve(media.result)
          },
        )
        db.close()
        const hash = async (blob: Blob) =>
          [
            ...new Uint8Array(
              await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()),
            ),
          ]
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('')
        return {
          tracks: await Promise.all(
            tracks.map(async (track) => ({
              key: track.key,
              hash: track.hash,
              savedAt: track.savedAt,
              title: track.title,
              album: track.album,
              metadata: track.metadata,
              total: track.albumTrackCount,
              source: track.coverSource ?? null,
              cover: track.cover ? await hash(track.cover) : null,
              adjustment: track.metadata?.album.coverAdjustment,
            })),
          ),
          media: await Promise.all(
            blobs.map(async (entry) => ({
              hash: entry.hash,
              actual: await hash(entry.blob),
            })),
          ),
        }
      })
    const initial = await saved()
    expect(initial.tracks.every((track) => !track.cover)).toBe(true)
    let audioRequests = 0
    page.on('request', (request) => {
      if (/\/api\/portable\/audio\/\d+(?:\?|$)/.test(request.url()))
        audioRequests++
    })
    const setImage = async (color: string) => {
      const bytes = await sharp({
        create: { width: 80, height: 120, channels: 3, background: color },
      })
        .png()
        .toBuffer()
      await pc.evaluate(
        async (bytes) => {
          const album = (await window.libraryApi.initialize()).library!
            .albums[0]
          await window.libraryApi.importCover(
            album.id,
            new Uint8Array(bytes).buffer,
          )
        },
        [...bytes],
      )
    }
    await page.getByRole('button', { name: 'One Jackets', exact: true }).click()
    await expect.poll(() => paused(page)).toBe(false)
    const audioSource = await page.locator('audio').getAttribute('src')
    const albumJacket = page.locator('.remote-album-heading .remote-cover img')
    let unavailableJackets = 0
    await page.route('**/api/cover/**', async (route) => {
      await route.fulfill({
        status: 403,
        headers: { 'Access-Control-Allow-Origin': new URL(PORTABLE).origin },
      })
      unavailableJackets++
    })
    await setImage('#6d5bd0')
    await expect.poll(() => unavailableJackets).toBeGreaterThanOrEqual(2)
    await expect(albumJacket).toHaveCount(0)
    expect((await saved()).tracks.every((track) => !track.cover)).toBe(true)
    await page.unroute('**/api/cover/**')
    // A library update retries saving the same jacket revision to the device.
    // The heading must recover even though the PC's cover URL did not change.
    await pc.evaluate(async () => {
      const [album] = (await window.libraryApi.initialize()).library!.albums
      await window.libraryApi.adjustCover(
        album.id,
        { x: 50, y: 50, zoom: 1, rotation: 1 },
        album.coverPath!,
      )
    })
    await expect
      .poll(
        async () =>
          (await saved()).tracks.filter((track) => track.cover && track.source)
            .length,
      )
      .toBe(2)
    await expect(albumJacket).toHaveJSProperty('naturalWidth', 80)
    const first = await saved()
    expect(first.tracks[0].cover).toBe(first.tracks[1].cover)
    await pc.evaluate(async () => {
      const album = (await window.libraryApi.initialize()).library!.albums[0]
      await window.libraryApi.adjustCover(
        album.id,
        { x: 25, y: 65, zoom: 1.4, rotation: 12 },
        album.coverPath!,
      )
    })
    await expect
      .poll(async () =>
        (await saved()).tracks.map((track) => track.adjustment?.rotation),
      )
      .toEqual([12, 12])
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(await paused(page)).toBe(false)
    let failedImages = 0
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/cover/'))
        failedImages++
    })
    await page.route('**/api/cover/**', (route) => route.abort())
    await setImage('#dd5533')
    await expect.poll(() => failedImages).toBeGreaterThan(0)
    await expect
      .poll(async () => (await saved()).tracks.map((track) => track.cover))
      .toEqual(first.tracks.map((track) => track.cover))
    // Text updates must succeed even when the new jacket cannot be fetched.
    const updatedTrackId = await pc.evaluate(async () => {
      const album = (await window.libraryApi.initialize()).library!.albums[0]
      await window.libraryApi.updateAlbum(album.id, {
        title: 'Renamed Jackets',
        artist: 'Updated band',
        memo: 'Updated album memo',
        tags: ['lesson'],
      })
      for (const [index, track] of album.tracks.entries())
        await window.libraryApi.updateTrack(track.id, {
          title: `Renamed ${track.title}`,
          artist: 'Updated singer',
          memo: `Updated memo ${index}`,
          tags: ['waltz'],
          trackNumber: index === 0 ? 9 : 1,
        })
      return album.tracks[0].id
    })
    await expect
      .poll(async () => (await saved()).tracks.map((track) => track.album))
      .toEqual(['Renamed Jackets', 'Renamed Jackets'])
    await expect
      .poll(
        async () =>
          (await saved()).tracks.find(
            (track) => track.metadata?.track.id === updatedTrackId,
          )?.metadata?.track.trackNumber,
      )
      .toBe(9)
    const renamed = await saved()
    expect(
      renamed.tracks.every((track) => track.title.startsWith('Renamed ')),
    ).toBe(true)
    expect(renamed.tracks[0].metadata?.album).toMatchObject({
      title: 'Renamed Jackets',
      artist: 'Updated band',
      memo: 'Updated album memo',
      tags: ['lesson'],
    })
    expect(renamed.tracks[0].metadata?.track).toMatchObject({
      artist: 'Updated singer',
      tags: ['waltz'],
    })
    expect(renamed.tracks.map((track) => track.total)).toEqual([2, 2])
    expect(renamed.media).toEqual(initial.media)
    expect(renamed.tracks.map((track) => track.cover)).toEqual(
      first.tracks.map((track) => track.cover),
    )
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(await paused(page)).toBe(false)
    await page.route('**/api/**', (route) => route.abort())
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(networkStatus(page)).toContainText('PC未接続')
    await page.reload()
    await expect(
      page.getByRole('heading', { name: 'Renamed Jackets', exact: true }),
    ).toBeVisible()
    await expect(
      page
        .getByRole('img', { name: 'Renamed Jackets のジャケット', exact: true })
        .first(),
    ).toBeVisible()
    expect((await saved()).tracks.map((track) => track.cover)).toEqual(
      first.tracks.map((track) => track.cover),
    )
    expect((await saved()).tracks.map((track) => track.title)).toEqual(
      renamed.tracks.map((track) => track.title),
    )
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      'Renamed Two',
      'Renamed One',
    ])
    await page.unroute('**/api/**')
    await page.unroute('**/api/cover/**')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect
      .poll(async () => (await saved()).tracks[0].cover)
      .not.toBe(first.tracks[0].cover)
    const latest = await saved()
    expect(latest.media).toEqual(initial.media)
    expect(
      latest.tracks.map(({ key, hash, savedAt }) => ({ key, hash, savedAt })),
    ).toEqual(
      initial.tracks.map(({ key, hash, savedAt }) => ({ key, hash, savedAt })),
    )
    expect(audioRequests).toBe(0)
    await page.route('**/api/**', (route) => route.abort())
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.reload()
    expect((await saved()).tracks.map((track) => track.cover)).toEqual(
      latest.tracks.map((track) => track.cover),
    )
    // A late jacket response must not resurrect songs deleted while fetching.
    await page.unroute('**/api/**')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(
      page.getByRole('heading', { name: 'Renamed Jackets', exact: true }),
    ).toBeVisible()
    const gate = new Promise<void>((resolve) => {
      releaseImages = resolve
    })
    let pendingImages = 0
    await page.route('**/api/cover/**', async (route) => {
      pendingImages++
      await gate
      await route.continue().catch(() => {})
      pendingImages--
    })
    await setImage('#337755')
    await expect.poll(() => pendingImages).toBeGreaterThan(0)
    await (
      await albumMenu(page, 'Renamed Jackets')
    )
      .getByRole('button', {
        name: 'Renamed Jacketsの保存曲を端末内から一括削除',
        exact: true,
      })
      .click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
    releaseImages()
    await expect.poll(() => pendingImages).toBe(0)
    await page.reload()
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
  } finally {
    releaseImages()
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
      const track = data.albums[0].tracks[0]
      await window.libraryApi.updateTrack(track.id, {
        title: track.title,
        artist: track.artist,
        memo: track.memo,
        trackNumber: track.trackNumber,
        tags: ['ワルツ'],
        bpm: 90,
      })
      await window.libraryApi.saveTagPriority(true)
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
      .locator('[data-portable-url]')
      .getAttribute('data-portable-url')
    const link = pcInvitation(original!)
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
      page.locator('.portable-toolbar button').filter({ hasText: 'PCで再生' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(connectionScreen(page)).toBeVisible()
    await expect(
      page.getByRole('heading', { name: '接続できませんでした', exact: true }),
    ).not.toBeVisible()
    // A Home Screen app can scan the PC's QR without navigating back to a browser.
    await page.getByLabel('初回登録用URL・接続用URL').fill('')
    const scannedUrl = new URL(launchUrl)
    scannedUrl.hash = params.toString()
    await mockQRCamera(page, scannedUrl.href)
    await (await scanButton(page)).click()
    await expect(
      page.getByRole('dialog', { name: 'QRコードを読み取る', exact: true }),
    ).toHaveCount(0)
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      link.href,
    )
    await expect.poll(() => cameraStopped(page)).toBe(true)
    expect(new URL(page.url()).hash).toBe('')
    expect(await paused(pc)).toBe(true)
    await page.route('**/api/portable/connect', (route) =>
      route.abort('failed'),
    )
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(page.locator('form').getByRole('alert')).toContainText(
      'PCへ接続できませんでした',
    )
    await expect(connectionScreen(page)).toBeVisible()
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      link.href,
    )
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
    await page.unroute('**/api/portable/connect')
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('接続中')
    await (
      await menu(page)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    const display = page.getByRole('dialog', { name: '表示設定', exact: true })
    const tagFirst = display.getByRole('button', {
      name: 'タグを優先',
      exact: true,
    })
    await expect(tagFirst).toHaveAttribute('aria-pressed', 'false')
    await expect(tagFirst).toBeEnabled()
    await tagFirst.click()
    await expect(tagFirst).toHaveAttribute('aria-pressed', 'true')
    await display
      .getByRole('button', { name: 'ライブラリに戻る', exact: true })
      .click()
    await claim(page)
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
    const duplicateRows = page.locator('.remote-track')
    const playlistCommands: { type: string; entryId?: string }[] = []
    const recordPlaylistCommand = (request: Request) => {
      if (new URL(request.url()).pathname === '/api/command')
        playlistCommands.push(request.postDataJSON())
    }
    page.on('request', recordPlaylistCommand)
    await duplicateRows
      .nth(1)
      .locator('.remote-track-title .remote-duration')
      .click()
    await expect(duplicateRows.nth(1)).toHaveAttribute('aria-current', 'true')
    await expect(duplicateRows.nth(0)).not.toHaveAttribute(
      'aria-current',
      'true',
    )
    expect(playlistCommands).toEqual([
      expect.objectContaining({
        type: 'selectPlaylist',
        entryId: expect.any(String),
      }),
    ])
    page.off('request', recordPlaylistCommand)
    expect(await paused(pc)).toBe(true)
    await expect(
      page.getByRole('button', { name: '再生順', exact: true }),
    ).toHaveCount(0)
    await menu(page)
    await page
      .getByRole('dialog', { name: 'メニュー', exact: true })
      .getByRole('button', { name: '再生設定', exact: true })
      .click()
    const settings = page.getByRole('dialog', { name: '再生設定', exact: true })
    await expect(
      settings.getByRole('switch', { name: '曲の頭切れを防ぐ', exact: true }),
    ).toHaveCount(0)
    await expect(settings.getByRole('group', { name: '再生方式' })).toHaveCount(
      0,
    )
    const fadeAfter = settings.getByRole('spinbutton', {
      name: 'フェードアウトまでの再生時間（秒）',
    })
    const closeSettings = settings.getByRole('button', {
      name: '再生設定を閉じる',
      exact: true,
    })
    await fadeAfter.fill('0')
    await closeSettings.click()
    await expect(settings).toBeVisible()
    await fadeAfter.fill('180')
    const remotePitch = settings.getByRole('switch', {
      name: '音程をキープ',
      exact: true,
    })
    await expect(remotePitch).toBeChecked()
    await remotePitch.uncheck()
    await closeSettings.click()
    await expect(settings).toHaveCount(0)
    await expect(pc.locator('audio')).toHaveJSProperty('preservesPitch', false)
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
    const trackRowTitle = page.getByRole('button', {
      name: '01 Demo Lesson',
      exact: true,
    })
    await expect(trackRowTitle.locator('strong')).toHaveText('ワルツ')
    await pc.evaluate(() => window.libraryApi.saveTagPriority(false))
    await expect(trackRowTitle.locator('strong')).toHaveText('ワルツ')
    const pcTempo = trackRowTitle.locator('.track-bpm')
    await expect(pcTempo).toHaveText('90 BPM')
    await pcTempo.click()
    const miniTrack = page.locator('.remote-compact-track')
    await expect(miniTrack.locator('strong')).toHaveText('ワルツ')
    await expect(miniTrack.locator('small')).toHaveText('01 Demo')
    await expect(miniTrack.locator('.playback-next')).toHaveCount(0)
    const details = await openPlayer(page)
    await expect(details.locator('.playback-next')).toHaveText('この曲で停止')
    const remoteTempo = details.locator('.track-bpm')
    await expect(remoteTempo).toHaveText('90 BPM')
    await details.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(remoteTempo).toHaveText('90 → 94.5 BPM')
    const adjustedTempo = remoteTempo.locator('.track-bpm-adjusted')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(adjustedTempo).toHaveCSS('color', 'rgb(180, 35, 24)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(adjustedTempo).toHaveCSS('color', 'rgb(255, 146, 138)')
    await page.emulateMedia({ colorScheme: null })
    await expect(pcTempo).toHaveText('90 BPM')
    await details.getByRole('button', { name: '速度を100%に戻す' }).click()
    await expect(remoteTempo).toHaveText('90 BPM')

    // A command can be acknowledged before its new value arrives in the stream.
    await page.evaluate(() => {
      const fetchFromPC = window.fetch
      Reflect.set(window, 'restoreRangeFetch', () => {
        window.fetch = fetchFromPC
      })
      window.fetch = (input, init) => {
        if (typeof input === 'string' && input.endsWith('/api/command')) {
          const command = JSON.parse(String(init?.body))
          if (command.type === 'seek' || command.type === 'volume') {
            Reflect.set(window, 'delayedRange', {
              command,
              send: async () => (await fetchFromPC(input, init)).ok,
            })
            return Promise.resolve(Response.json({ ok: true }))
          }
        }
        return fetchFromPC(input, init)
      }
    })
    const portableShell = page.locator('.remote-shell')
    const seek = details.getByRole('slider', { name: '再生位置', exact: true })
    await expect(seek).toHaveAttribute('max', '30')
    const range = (await seek.boundingBox())!
    await page.mouse.move(range.x + 7, range.y + range.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      range.x + range.width / 2,
      range.y + range.height / 2,
      { steps: 5 },
    )
    await page.mouse.up()
    await expect(portableShell).toHaveAttribute('aria-busy', 'false')
    const target = await page.evaluate(
      () => Reflect.get(window, 'delayedRange').command.seconds as number,
    )
    expect(target).toBeGreaterThan(10)
    await seek.press('Tab')
    await expect(seek).toHaveValue(String(target))
    expect(
      await pc.evaluate(() => document.querySelector('audio')?.currentTime),
    ).toBe(0)
    expect(
      await page.evaluate(() => Reflect.get(window, 'delayedRange').send()),
    ).toBe(true)
    await expect
      .poll(() =>
        pc.evaluate(() => document.querySelector('audio')?.currentTime),
      )
      .toBeCloseTo(target, 1)

    const volume = details.getByRole('slider', { name: '音量', exact: true })
    await volume.press('End')
    await expect(portableShell).toHaveAttribute('aria-busy', 'false')
    await expect(volume).toHaveValue('1')
    expect(
      await pc.evaluate(() => document.querySelector('audio')?.volume),
    ).toBe(0)
    expect(
      await page.evaluate(() => Reflect.get(window, 'delayedRange').send()),
    ).toBe(true)
    await expect
      .poll(() => pc.evaluate(() => document.querySelector('audio')?.volume))
      .toBe(1)
    await page.evaluate(() => Reflect.get(window, 'restoreRangeFetch')())
    await volume.press('Home')
    await expect
      .poll(() => pc.evaluate(() => document.querySelector('audio')?.volume))
      .toBe(0)
    await expect(portableShell).toHaveAttribute('aria-busy', 'false')
    await seek.press('Home')
    await expect
      .poll(() =>
        pc.evaluate(() => document.querySelector('audio')?.currentTime),
      )
      .toBe(0)
    await expect(portableShell).toHaveAttribute('aria-busy', 'false')

    await details.getByRole('button', { name: '再生', exact: true }).click()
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
    await expect.poll(operations).toBeGreaterThan(0)
    const beforeDisconnect = await operations()
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(networkStatus(page)).toContainText('PC未接続')
    expect(await paused(pc)).toBe(false)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('接続中', {
      timeout: 15000,
    })
    expect(await operations()).toBe(beforeDisconnect)
    expect(await paused(pc)).toBe(false)
    await closePlayer(page)
    await downloadTrack(page, '01 Demo')
    await expect(
      page.getByText('「01 Demo」を端末に保存しました。', { exact: true }),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 1, media: 1 })
    const beforeToastExpiry = await page
      .locator('.remote-library')
      .evaluate((element) => element.getBoundingClientRect().top)
    await expect(
      page.getByText('「01 Demo」を端末に保存しました。', { exact: true }),
    ).toHaveCount(0, { timeout: 4500 })
    expect(
      await page
        .locator('.remote-library')
        .evaluate((element) => element.getBoundingClientRect().top),
    ).toBe(beforeToastExpiry)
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
    await expect
      .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
      .toBe(true)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    await expect(trackRowTitle.locator('strong')).toHaveText('ワルツ')
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('接続中')
    await expect(trackRowTitle.locator('strong')).toHaveText('ワルツ')
    // Device playback stays independent of the PC.
    const pcQueue = await pc.evaluate(
      async () => (await window.libraryApi.initialize()).library!.queue,
    )
    await page
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'レッスン用 2曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: '01 Demo Lesson', exact: true })
      .first()
      .click()
    await expect((await openPlayer(page)).locator('.playback-next')).toHaveText(
      '次に再生：01 Demo',
    )
    expect(await paused(pc)).toBe(true)
    expect(
      await pc.evaluate(
        async () => (await window.libraryApi.initialize()).library!.queue,
      ),
    ).toEqual(pcQueue)
    const localPreferences = await localSettings(page)
    const localPitch = localPreferences.getByRole('switch', {
      name: '音程をキープ',
      exact: true,
    })
    await expect(localPitch).toBeChecked()
    await expect(
      localPreferences.getByRole('spinbutton', {
        name: 'フェードアウトまでの再生時間（秒）',
      }),
    ).toHaveValue('120')
    await localPreferences
      .getByRole('spinbutton', { name: 'フェードアウトまでの再生時間（秒）' })
      .fill('240')
    await localPreferences
      .getByRole('button', { name: '閉じる', exact: true })
      .click()
    expect(
      await pc.evaluate(
        async () =>
          (await window.libraryApi.initialize()).preferences.fadeOutAfter,
      ),
    ).toBe(180)
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    await page.getByRole('button', { name: 'Lesson 1曲', exact: true }).click()
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Duplicate.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 1 })
    const savedAlbums = await storage(page)
    await savedAlbums
      .getByRole('button', { name: /^端末から取り込み 1曲/ })
      .click()
    await savedAlbums
      .getByRole('button', { name: 'Duplicateを端末から削除' })
      .click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await savedAlbums
      .getByRole('button', { name: '保存アルバム一覧に戻る' })
      .click()
    await closeMenu(page)
    await expect(
      page.getByRole('button', { name: '01 Demo Lesson', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Demo Lesson', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).defaultPlaybackRate),
    ).toBe(1)
    await closePlayer(page)
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await switcher
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('接続中')
    expect(await paused(page)).toBe(true)
    expect(await paused(pc)).toBe(true)
    await expect(
      page.getByRole('button', { name: '01 Demo Lesson', exact: true }),
    ).toBeVisible()
    await (
      await trackMenu(page, '01 Demo')
    )
      .getByRole('button', { name: '01 Demoを端末内から削除', exact: true })
      .click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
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
    await downloadTrack(page, '01 Demo')
    const verificationError = page.locator('.toast-error').filter({
      hasText: '音源の検証に失敗',
    })
    await expect(verificationError.getByRole('alert')).toBeVisible()
    await verificationError.getByRole('button').click()
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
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
    await downloadTrack(page, '01 Demo')
    await requested
    await page.waitForTimeout(3500)
    await expect(page.locator('.portable-download')).toBeVisible()
    await page.getByRole('button', { name: 'ダウンロードを中止' }).click()
    await expect(
      page.getByText(
        'ダウンロードを中止しました。完了前の音源は保存しません。',
      ),
    ).toBeVisible()
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
    finishTransfer()
    await page.unroute('**/api/portable/audio/*?v=*')
    await checkResponsiveLayout(page, 'remote')
    await page.screenshot({
      path: '.test-data/portable-remote.png',
      fullPage: true,
    })
    await claim(page)
    await page.setViewportSize({ width: 1100, height: 720 })
    const remoteFooter = page.getByRole('contentinfo', { name: '再生操作' })
    const remoteMode = remoteFooter.getByRole('combobox', {
      name: '再生バーのモード',
    })
    await expect(remoteMode).toBeEnabled()
    await remoteMode.selectOption('repeat-album')
    await expect(remoteMode).toHaveValue('repeat-album')
    await expect
      .poll(() =>
        pc.evaluate(
          async () =>
            (await window.libraryApi.initialize()).preferences.playbackMode,
        ),
      )
      .toBe('repeat-album')
    const otherDevice = await portable(
      app,
      false,
      PORTABLE,
      'persist:portable-display-other-device',
    )
    await (
      await menu(otherDevice)
    )
      .getByRole('button', { name: '表示設定', exact: true })
      .click()
    await expect(
      otherDevice.getByRole('button', { name: '曲名を優先', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('album dance-style filtering scopes continuous and repeat playback on the PC and device', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-style-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    const source = path.join(root, 'Style Lesson')
    await mkdir(source)
    const titles = ['01 First', '02 Tango', '03 Last', '04 Untagged']
    for (const [index, title] of titles.entries()) {
      const audio = silence()
      audio[200] = index + 1
      await writeFile(path.join(source, `${title}.wav`), audio)
    }
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      })
    }, source)
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    await pc.evaluate(async () => {
      const album = (await window.libraryApi.initialize()).library!.albums[0]
      for (const [index, track] of album.tracks.entries()) {
        const styles = [['Waltz'], ['タンゴ', 'Mambo'], ['ワルツ'], []]
        await window.libraryApi.updateTrack(track.id, {
          title: track.title,
          artist: track.artist,
          memo: track.memo,
          trackNumber: track.trackNumber,
          tags: styles[index],
          bpm: [81, 116, 86.9][index],
        })
      }
    })
    await pc.reload()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    const registration = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return (await window.libraryApi.setPortableRemoteEnabled(true))
        .portableConnections[0].url
    })
    const link = pcInvitation(registration)
    link.hostname = '127.0.0.1'
    const page = await portable(
      app,
      false,
      PORTABLE + new URL(portableLaunchUrl(link.href)).hash,
    )
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    await claim(page)
    await page
      .getByRole('button', { name: 'Style Lesson 4曲', exact: true })
      .click()
    const filter = page.getByRole('button', {
      name: '曲名・種目・テンポで絞り込む',
    })
    const searchDialog = page.getByRole('dialog', {
      name: 'アルバム内を絞り込む',
    })
    const checkbox = (name: string) =>
      searchDialog.getByRole('checkbox', { name, exact: true })
    const clear = searchDialog.getByRole('button', {
      name: 'クリア',
      exact: true,
    })
    const apply = searchDialog.getByRole('button', {
      name: '適用',
      exact: true,
    })
    const chooseStyles = async (...styles: string[]) => {
      await filter.click()
      if (await clear.isEnabled()) await clear.click()
      for (const style of styles) await checkbox(style).check()
      await apply.click()
      await expect(searchDialog).toHaveCount(0)
    }
    await page.setViewportSize({ width: 320, height: 568 })
    await expectAlbumSearchPosition(page)
    await filter.click()
    await expect(searchDialog.getByRole('checkbox')).toHaveCount(3)
    await expect(apply).toBeInViewport({ ratio: 1 })
    await checkbox('ワルツ').check()
    await searchDialog
      .getByRole('group', { name: 'パーティダンス', exact: true })
      .getByRole('checkbox', { name: 'マンボ', exact: true })
      .check()
    await searchDialog.getByRole('searchbox').fill('Tango')
    await apply.click()
    await expect(filter.getByText('2種目')).toBeVisible()
    await expect(trackTitle(page, '02 Tango')).toBeVisible()
    await expect(trackTitle(page, '01 First')).toHaveCount(0)
    await filter.click()
    await expect(checkbox('ワルツ')).toBeChecked()
    await expect(checkbox('マンボ')).toBeChecked()
    await clear.click()
    await searchDialog.getByRole('button', { name: '絞り込みを閉じる' }).click()
    await expect(trackTitle(page, '01 First')).toHaveCount(0)
    await chooseStyles()
    await expect(trackTitle(page, '01 First')).toBeVisible()
    await page.setViewportSize({ width: 430, height: 932 })
    await downloadAlbum(page, 'Style Lesson')
    await expect.poll(() => counts(page)).toEqual({ tracks: 4, media: 4 })
    await page.setViewportSize({ width: 1280, height: 860 })
    await expectAlbumSearchPosition(page)

    const footer = page.getByRole('contentinfo', { name: '再生操作' })
    const mode = footer.getByRole('combobox', {
      name: '再生バーのモード',
      exact: true,
    })
    const nowPlaying = footer.locator('.remote-mini-track strong')
    const waitForCommand = () =>
      expect(page.locator('.remote-shell')).toHaveAttribute(
        'aria-busy',
        'false',
      )
    const setMode = async (value: 'continuous' | 'repeat-album') => {
      await mode.selectOption(value)
      await expect(mode).toHaveValue(value)
      await waitForCommand()
    }
    const [first, tango, last, untagged] = titles
    for (const target of [pc, page]) {
      if (target === page) {
        await page
          .getByRole('button', { name: '端末で再生', exact: true })
          .click()
        await page
          .getByRole('dialog', { name: '再生先の切り替え' })
          .getByRole('button', { name: '停止して切り替え', exact: true })
          .click()
        await expect(
          page.getByRole('button', { name: '端末で再生', exact: true }),
        ).toHaveAttribute('aria-pressed', 'true')
      }
      await setMode('continuous')
      await chooseStyles('ワルツ')
      await filter.click()
      await searchDialog
        .getByRole('combobox', { name: '単位' })
        .selectOption('mpm')
      await searchDialog.getByRole('textbox', { name: '下限' }).fill('27')
      await searchDialog.getByRole('textbox', { name: '上限' }).fill('29')
      await apply.click()
      await expect(filter.getByText('27〜29 MPM')).toBeVisible()
      await expect(trackTitle(page, tango)).toHaveCount(0)
      await expect(trackTitle(page, untagged)).toHaveCount(0)
      const selection =
        target === pc
          ? page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname === '/api/command' &&
                response.request().postDataJSON()?.type === 'selectTrack',
            )
          : null
      await trackTitle(page, first).click()
      if (selection) {
        const response = await selection
        expect(response.ok(), await response.text()).toBe(true)
      }
      await expect(nowPlaying).toHaveText(first)
      await chooseStyles('タンゴ')
      await expect(trackTitle(page, first)).toHaveCount(0)
      await expect(nowPlaying).toHaveText(first)
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(last)
      await finishAudio(page, target)
      await expect.poll(() => paused(target)).toBe(true)
      await expect(nowPlaying).toHaveText(last)

      await filter.click()
      await clear.click()
      await searchDialog
        .getByRole('combobox', { name: '単位' })
        .selectOption('bpm')
      await searchDialog.getByRole('textbox', { name: '上限' }).fill('90')
      await apply.click()
      await expect(filter.getByText('〜90 BPM')).toBeVisible()
      await expect(trackTitle(page, tango)).toHaveCount(0)
      await expect(trackTitle(page, untagged)).toHaveCount(0)
      await trackTitle(page, first).click()
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(last)

      await setMode('repeat-album')
      await chooseStyles('ワルツ')
      await trackTitle(page, last).click()
      await expect.poll(() => paused(target)).toBe(false)
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(first)

      await setMode('continuous')
      await chooseStyles('ワルツ', 'マンボ')
      await expect(trackTitle(page, untagged)).toHaveCount(0)
      await trackTitle(page, first).click()
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(tango)
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(last)
      await finishAudio(page, target)
      await expect.poll(() => paused(target)).toBe(true)
      await expect(nowPlaying).toHaveText(last)

      await chooseStyles()
      await expect(trackTitle(page, untagged)).toBeVisible()
      await trackTitle(page, first).click()
      await finishAudio(page, target)
      await expect(nowPlaying).toHaveText(tango)
    }

    await setMode('repeat-album')
    await chooseStyles('ワルツ', 'マンボ')
    await trackTitle(page, last).click()
    await expect(nowPlaying).toHaveText(last)
    await expect.poll(() => paused(page)).toBe(false)
    await page.reload()
    await expect(nowPlaying).toHaveText(last)
    await expect(filter.getByText('2種目')).toHaveCount(0)
    await footer.getByRole('button', { name: '再生', exact: true }).click()
    await finishAudio(page)
    await expect(nowPlaying).toHaveText(first)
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
    const link = pcInvitation(
      (await panel
        .locator('[data-portable-url]')
        .getAttribute('data-portable-url'))!,
    )
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await importMusic(page)
    const data = silence()
    data[100] = 1
    // A pre-existing local ID must not accidentally address the same numeric PC ID.
    await importAudioFiles(page, {
      name: 'Local.wav',
      mimeType: 'audio/wav',
      buffer: data,
    })
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    const imported = page.getByRole('button', {
      name: '端末から取り込み 1曲',
      exact: true,
    })
    await expect(imported.locator('.remote-audio-source')).toHaveText(
      '端末で取り込み',
    )
    await imported.click()
    await expect(trackTitle(page, 'Local')).toHaveAccessibleDescription(
      /^端末で取り込み.*0:30$/,
    )
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    const shared = page.getByRole('button', { name: 'Shared 1曲', exact: true })
    await expect(shared.locator('.remote-audio-source')).toHaveText(
      'PCのアルバム',
    )
    await shared.click()
    const select = page.getByRole('button', {
      name: 'PC Song Shared',
      exact: true,
    })
    const save = page.getByRole('button', {
      name: 'PC Songを端末へ保存',
      exact: true,
    })
    const remove = page.getByRole('button', {
      name: 'PC Songを端末内から削除',
      exact: true,
    })
    await expect(select).toBeDisabled()
    await expect(select).toHaveAccessibleDescription(/^PCの曲.*0:30$/)
    await select.locator('.remote-track-time').click({ force: true })
    expect(await paused(page)).toBe(true)
    await expect(select.locator('..')).not.toHaveAttribute(
      'aria-current',
      'true',
    )
    const indicator = select.locator('..').locator('.remote-track-source')
    await expect(indicator).toHaveCount(1)
    await expect(indicator.locator('svg.lucide-monitor')).toBeVisible()
    await expect(save).not.toBeVisible()
    const trackActions = await trackMenu(page, 'PC Song')
    await expect(trackActions.locator('.remote-track-menu-source')).toHaveText(
      'PCの曲',
    )
    await expect(save).toBeEnabled()
    await expect(remove).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '次に再生', exact: true }),
    ).toBeDisabled()
    const commands: { type: string; trackId?: number }[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/command')
        commands.push(request.postDataJSON())
    })
    await save.click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await trackMenu(page, 'PC Song')
    await expect(save).toHaveCount(0)
    await expect(remove).toBeEnabled()
    await expect(select).toBeEnabled()
    await expect(select).toHaveAccessibleDescription(/^PCから保存.*0:30$/)
    await expect(indicator).toHaveCount(1)
    await expect(indicator.locator('svg.lucide-circle-check')).toBeVisible()
    await expect(trackActions.locator('.remote-track-menu-source')).toHaveText(
      'PCから保存',
    )
    await select.click()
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
    await expect(select).toHaveAccessibleDescription(/^PCから保存.*0:30$/)
    await trackMenu(page, 'PC Song')
    await expect(save).toHaveCount(0)
    await expect(remove).toBeEnabled()
    // Storage actions do not require ownership. Cancelling keeps saved audio.
    await remove.click()
    await expect(deleteConfirmation(page)).toContainText('PCの音源は残ります')
    await confirmSavedDeletion(page, false)
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    await claim(page)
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
    const beforeDeletion = commands.length
    await trackMenu(page, 'PC Song')
    await remove.click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    expect(await paused(pc)).toBe(false)
    expect(commands.length).toBe(beforeDeletion)
    const pcLibrary = await pc.evaluate(() => window.libraryApi.initialize())
    expect(pcLibrary.library!.albums[0].tracks[0].id).toBe(actualId)
    await downloadTrack(page, 'PC Song')
    await expect(
      page.getByText('「PC Song」を端末に保存しました。', { exact: true }),
    ).toBeVisible()
    await expect(save).toHaveCount(0)
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await page
      .getByRole('dialog', { name: '再生先の切り替え' })
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect(select).toBeVisible()
    await select.click()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(networkStatus(page)).toContainText('PC未接続')
    await expect(select).toHaveAccessibleDescription(/^PCから保存.*0:30$/)
    await trackMenu(page, 'PC Song')
    await expect(save).toHaveCount(0)
    await expect(remove).toBeEnabled()
    expect(await paused(page)).toBe(false)
    expect(await paused(pc)).toBe(true)
    // Confirmed deletion works offline and stops only this device's current song.
    await remove.click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    expect(await paused(page)).toBe(true)
    await expect(select).toBeDisabled()
    await expect(select).toHaveAccessibleDescription(/^PCの曲.*0:30$/)
    await trackMenu(page, 'PC Song')
    await expect(save).toBeDisabled()
    await expect(remove).toHaveCount(0)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(save).toBeEnabled()
    await save.click()
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    expect(await paused(page)).toBe(true)
    await page.reload()
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(networkStatus(page)).toContainText('PC接続中')
    expect(await paused(page)).toBe(true)
    await expect(select).toBeVisible()
    await trackMenu(page, 'PC Song')
    await expect(save).toHaveCount(0)
    await expect(remove).toBeEnabled()
    await page
      .getByRole('button', { name: 'PC Songの操作', exact: true })
      .click()
    await checkResponsiveLayout(page, 'shared')
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('album downloads and saved-album filters retain partial saves, combine search and groups and work offline in both modes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-album-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  let finishPending = () => {}
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await pc.evaluate(() =>
      window.libraryApi.savePreferences({
        volume: 0,
        speed: 100,
        playbackMode: 'single',
        selectOnly: true,
      }),
    )
    await pc.reload()
    const source = path.join(root, 'Album')
    const other = path.join(root, 'Unsaved')
    await mkdir(source)
    await mkdir(other)
    const sharedAudio = silence()
    sharedAudio[100] = 1
    await writeFile(path.join(other, 'Not saved.wav'), sharedAudio)
    for (const [index, title] of ['01 One', '02 Two', '03 Three'].entries()) {
      const data = silence()
      data[100] = index + 1
      await writeFile(path.join(source, `${title}.wav`), data)
    }
    await writeFile(
      path.join(source, 'cover.png'),
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: '#6d5bd0' },
      })
        .png()
        .toBuffer(),
    )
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
    // Add a second, entirely unsaved album to exercise the saved-album filter.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder],
      })) as typeof dialog.showOpenDialog
    }, other)
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(2)
    const original = await pc.evaluate(() => window.libraryApi.initialize())
    const pcTracks = original.library!.albums.find(
      (album) => album.title === 'Album',
    )!.tracks
    await pc.evaluate(async () => {
      const snapshot = await window.libraryApi.initialize()
      await window.libraryApi.saveGroup(null, {
        name: 'Class',
        albumIds: snapshot.library!.albums.map((album) => album.id),
      })
    })
    await pc.reload()
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await panel
      .getByRole('button', { name: 'QRコードを表示', exact: true })
      .click()
    await panel
      .getByRole('checkbox', { name: /スマホでの再生・音源保存を許可/ })
      .check()
    const link = pcInvitation(
      (await panel
        .locator('[data-portable-url]')
        .getAttribute('data-portable-url'))!,
    )
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    const filter = page.getByRole('group', {
      name: 'アルバムの保存状態',
      exact: true,
    })
    const onlySaved = filter.getByRole('button', {
      name: '端末に保存あり',
      exact: true,
    })
    await expect(onlySaved).toHaveAttribute('aria-pressed', 'false')
    await expect(
      page.getByRole('button', { name: 'Unsaved 1曲', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Album 3曲', exact: true }),
    ).toHaveAccessibleDescription('PCのアルバム 3曲中0曲保存済み')
    await expect(
      page.getByRole('button', { name: 'Unsaved 1曲', exact: true }),
    ).toHaveAccessibleDescription('PCのアルバム 1曲中0曲保存済み')
    await onlySaved.click()
    await expect(page.locator('.remote-albums > button')).toHaveCount(0)
    await expect(
      page.getByText(/保存済みの曲があるアルバムが見つかりません/),
    ).toBeVisible()
    await filter.getByRole('button', { name: 'すべて', exact: true }).click()
    await expect(page.locator('.remote-albums > button')).toHaveCount(2)
    await page.getByRole('button', { name: 'Album 3曲', exact: true }).click()
    const bulk = page.getByRole('button', {
      name: 'Albumを端末へまとめて保存',
      exact: true,
    })
    const detailStatus = page.locator(
      '.remote-album-heading .remote-album-save-status',
    )
    await expect(detailStatus).toHaveText('3曲中0曲保存済み')
    const removeAlbum = page.getByRole('button', {
      name: 'Albumの保存曲を端末内から一括削除',
      exact: true,
    })
    await expect(
      (await albumMenu(page, 'Album')).getByRole('button', {
        name: /ZIP.*書き出す/,
      }),
    ).toBeDisabled()
    await expect(removeAlbum).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(
      page.getByRole('button', { name: 'Albumのアルバム操作', exact: true }),
    ).toBeFocused()
    for (const width of [320, 820, 1440]) {
      await page.setViewportSize({ width, height: 932 })
      const menu = await albumMenu(page, 'Album')
      await expect(menu).toBeVisible()
      expect(
        await menu.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight
          )
        }),
      ).toBe(true)
      await page.screenshot({
        path: `.test-data/portable-album-actions-${width}.png`,
      })
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 430, height: 932 })
    const requests: string[] = []
    const commands: string[] = []
    page.on('request', (request) => {
      const { pathname, search } = new URL(request.url())
      if (pathname.startsWith('/api/portable/audio/'))
        requests.push(pathname + search)
      if (pathname === '/api/command') commands.push(request.postData() ?? '')
    })
    // Cancelling the single album confirmation starts no metadata or audio request.
    await albumMenu(page, 'Album')
    page.removeAllListeners('dialog')
    const prompt = page.waitForEvent('dialog')
    const click = bulk.click()
    const confirmation = await prompt
    expect(confirmation.message()).toContain('未保存の3曲')
    await confirmation.dismiss()
    await click
    page.on('dialog', (dialog) => void dialog.accept())
    expect(requests).toEqual([])
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
    await downloadTrack(page, '01 One')
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await expect(detailStatus).toHaveText('3曲中1曲保存済み')
    const partialMenu = await albumMenu(page, 'Album')
    await expect(
      partialMenu.getByRole('button', { name: '保存済みの1曲をZIPに書き出す' }),
    ).toBeEnabled()
    const partialZip = await exportSavedZip(
      app,
      partialMenu,
      path.join(root, 'partial.zip'),
    )
    expect(partialZip.tracks.map((track) => track.details.title)).toEqual([
      '01 One',
    ])
    // Partial albums offer both actions; deletion removes only saved songs.
    await albumMenu(page, 'Album')
    await expect(bulk).toBeEnabled()
    await expect(removeAlbum).toBeEnabled()
    await removeAlbum.click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
    await expect(detailStatus).toHaveText('3曲中0曲保存済み')
    await albumMenu(page, 'Album')
    await expect(removeAlbum).toHaveCount(0)
    await expect(bulk).toBeEnabled()
    await downloadTrack(page, '01 One')
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await onlySaved.click()
    await expect(page.locator('.remote-albums > button')).toHaveCount(1)
    await expect(
      page.getByRole('button', { name: 'Album 3曲', exact: true }),
    ).toBeVisible()
    await expect(
      page.locator('.remote-albums .remote-album-save-status'),
    ).toHaveText('3曲中1曲保存済み')
    await expect(
      page.getByRole('button', { name: 'Unsaved 1曲', exact: true }),
    ).toHaveCount(0)
    await page
      .getByRole('searchbox', { name: '曲・アルバムを検索' })
      .fill('Unsaved')
    await expect(page.locator('.remote-albums > button')).toHaveCount(0)
    await page
      .getByRole('button', { name: '検索をクリア', exact: true })
      .click()
    await page.getByRole('button', { name: 'グループ', exact: true }).click()
    await page.getByRole('button', { name: 'Class 2枚', exact: true }).click()
    await expect(onlySaved).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.remote-albums > button')).toHaveCount(1)
    await expect(
      page.locator('.remote-albums .remote-album-save-status'),
    ).toHaveText('3曲中1曲保存済み')
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    // Keep the selected filter across a reload and across playback modes.
    await page.reload()
    await expect(onlySaved).toHaveAttribute('aria-pressed', 'true')
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(page.locator('.remote-albums > button')).toHaveCount(1)
    for (const width of [320, 820, 1440]) {
      await page.setViewportSize({ width, height: 932 })
      await expect(filter).toBeVisible()
      expect(
        await filter.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            document.documentElement.scrollWidth <= innerWidth
          )
        }),
      ).toBe(true)
      await page.screenshot({
        path: `.test-data/portable-album-save-status-${width}.png`,
      })
    }
    await page.setViewportSize({ width: 430, height: 932 })
    // Partial saves retain the original album total after an offline restart.
    await page.route('**/api/**', (route) =>
      route.abort('internetdisconnected'),
    )
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.reload()
    await expect(
      page.locator('.remote-albums .remote-album-save-status'),
    ).toHaveText('3曲中1曲保存済み')
    await expect(page.locator('.remote-albums > button')).toHaveAccessibleName(
      'Album 1曲',
    )
    await page.getByRole('button', { name: 'Album 1曲', exact: true }).click()
    await expect(detailStatus).toHaveText('3曲中1曲保存済み')
    await expect(page.getByText('すべて保存済み', { exact: true })).toHaveCount(
      0,
    )
    await albumMenu(page, 'Album')
    await expect(bulk).toBeDisabled()
    // Older saved records have no total; do not incorrectly mark them complete.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('dance-portable', 1)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('tracks', 'readwrite')
            const store = tx.objectStore('tracks')
            const tracks = store.getAll()
            tracks.onsuccess = () => {
              for (const track of tracks.result) {
                Reflect.deleteProperty(track, 'albumTrackCount')
                store.put(track)
              }
            }
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onabort = () => {
              db.close()
              reject(tx.error)
            }
          }
        }),
    )
    await page.reload()
    await expect(detailStatus).toHaveText('1曲保存済み（総曲数未確認）')
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await expect(
      page.locator('.remote-albums .remote-album-save-status'),
    ).toHaveText('1曲保存済み（総曲数未確認）')
    await page.getByRole('button', { name: 'Album 1曲', exact: true }).click()
    await expect(detailStatus).toHaveText('1曲保存済み（総曲数未確認）')
    await expect(page.getByText('すべて保存済み', { exact: true })).toHaveCount(
      0,
    )
    await page.unroute('**/api/**')
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: false }),
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(networkStatus(page)).toContainText('PC接続中')
    await expect(detailStatus).toHaveText('3曲中1曲保存済み')
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await page.getByRole('button', { name: 'Album 3曲', exact: true }).click()
    requests.length = 0
    const prompts: string[] = []
    page.on('dialog', (dialog) => prompts.push(dialog.message()))
    // A search hides the remaining songs; album download must still include them.
    await page
      .getByRole('searchbox', { name: '曲・アルバムを検索' })
      .fill('01 One')
    const pending = new Promise<void>((resolve) => {
      finishPending = resolve
    })
    let transferRequested!: () => void
    const requested = new Promise<void>((resolve) => {
      transferRequested = resolve
    })
    await page.route(
      `**/api/portable/audio/${pcTracks[2].id}?v=*`,
      async (route) => {
        transferRequested()
        await pending
        await route.continue().catch(() => {})
      },
    )
    await downloadAlbum(page, 'Album')
    await requested
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await expect(detailStatus).toHaveText('3曲中2曲保存済み')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('未保存の2曲')
    expect(prompts[0]).toContain('保存済み1曲')
    await expect(page.locator('.portable-download')).toContainText('1/2曲')
    await albumMenu(page, 'Album')
    await expect(bulk).toBeDisabled()
    await expect(removeAlbum).toBeDisabled()
    await expect(
      (await trackMenu(page, '01 One')).getByRole('button', {
        name: '01 Oneを端末内から削除',
        exact: true,
      }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: 'ダウンロードを中止', exact: true })
      .click()
    await expect(
      page.getByText(/「Album」のダウンロードを中止しました。1\/2曲/),
    ).toBeVisible()
    await expect(page.locator('.portable-download')).not.toBeVisible()
    finishPending()
    await page.unroute(`**/api/portable/audio/${pcTracks[2].id}?v=*`)
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    expect(
      requests.some((url) =>
        url.startsWith(`/api/portable/audio/${pcTracks[0].id}`),
      ),
    ).toBe(false)
    // Retry in PC mode without claiming playback; a corrupt final song stays unsaved.
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await page.route(
      `**/api/portable/audio/${pcTracks[2].id}?v=*`,
      async (route) => {
        const data = silence()
        data[100] = 99
        await route.fulfill({
          status: 200,
          contentType: 'audio/wav',
          body: data,
          headers: { 'access-control-allow-origin': 'http://localhost:4174' },
        })
      },
    )
    await downloadAlbum(page, 'Album')
    await expect(
      page.getByRole('alert').filter({ hasText: '音源の検証に失敗' }),
    ).toBeVisible()
    await albumMenu(page, 'Album')
    await expect(bulk).toBeEnabled()
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('未保存の1曲')
    await page.unroute(`**/api/portable/audio/${pcTracks[2].id}?v=*`)
    await downloadAlbum(page, 'Album')
    await expect.poll(() => counts(page)).toEqual({ tracks: 3, media: 3 })
    await expect(
      page.getByText(
        '「Album」の1曲を端末に保存しました。保存済み2曲はスキップしました。',
        { exact: true },
      ),
    ).toBeVisible()
    await albumMenu(page, 'Album')
    await expect(bulk).toHaveCount(0)
    await expect(removeAlbum).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(detailStatus).toHaveText('3曲中3曲保存済み')
    await expect(detailStatus).toHaveAttribute('data-save-state', 'complete')
    await page.screenshot({
      path: '.test-data/portable-album-save-status-complete.png',
    })
    await expect(
      page.getByText('すべて保存済み', { exact: true }),
    ).toBeVisible()
    expect(prompts).toHaveLength(3)
    expect(commands).toEqual([])
    expect(await paused(pc)).toBe(true)
    expect(
      (await pc.evaluate(() => window.libraryApi.initialize())).library!
        .albums[0].tracks,
    ).toEqual(pcTracks)
    // Save another album sharing the first song's media blob.
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await filter.getByRole('button', { name: 'すべて', exact: true }).click()
    await page.getByRole('button', { name: 'Unsaved 1曲', exact: true }).click()
    await downloadTrack(page, 'Not saved')
    await expect.poll(() => counts(page)).toEqual({ tracks: 4, media: 3 })
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await onlySaved.click()
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toBeEnabled()
    await page.route('**/api/**', (route) =>
      route.abort('internetdisconnected'),
    )
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.reload()
    await expect(
      page.getByRole('button', { name: '端末で再生', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      page.getByRole('button', { name: 'Album 3曲', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Album 3曲', exact: true }),
    ).toHaveAccessibleDescription('PCのアルバム 3曲中3曲保存済み')
    await page.getByRole('button', { name: 'Unsaved 1曲', exact: true }).click()
    await trackTitle(page, 'Not saved').click()
    await expect.poll(() => paused(page)).toBe(false)
    expect(await paused(pc)).toBe(true)
    await closePlayer(page)
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await expect(onlySaved).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.remote-albums > button')).toHaveCount(2)
    await page.getByRole('button', { name: 'Album 3曲', exact: true }).click()
    await expect(page.locator('.remote-album-heading img')).toBeVisible()
    await expect(detailStatus).toHaveText('3曲中3曲保存済み')
    await albumMenu(page, 'Album')
    await expect(bulk).toHaveCount(0)
    await expect(removeAlbum).toBeEnabled()
    await removeAlbum.click()
    await expect(deleteConfirmation(page)).toContainText('保存済み3曲')
    await expect(deleteConfirmation(page)).toContainText('PCの音源は残ります')
    await confirmSavedDeletion(page, false)
    expect(await counts(page)).toEqual({ tracks: 4, media: 3 })
    expect(await paused(page)).toBe(false)
    // A failed batch must roll back every deletion, including shared media.
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.delete
      Reflect.set(window, 'albumDeleteAborted', false)
      Reflect.set(window, 'restoreAlbumDelete', () => {
        IDBObjectStore.prototype.delete = original
      })
      IDBObjectStore.prototype.delete = function (key) {
        const request = original.call(this, key)
        if (
          this.name === 'tracks' &&
          !Reflect.get(window, 'albumDeleteAborted')
        ) {
          Reflect.set(window, 'albumDeleteAborted', true)
          queueMicrotask(() => this.transaction.abort())
        }
        return request
      }
    })
    await (
      await albumMenu(page, 'Album')
    )
      .getByRole('button', {
        name: 'Albumの保存曲を端末内から一括削除',
        exact: true,
      })
      .click()
    await confirmSavedDeletion(page)
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, 'albumDeleteAborted')),
      )
      .toBe(true)
    await expect.poll(() => counts(page)).toEqual({ tracks: 4, media: 3 })
    expect(await paused(page)).toBe(false)
    await page.evaluate(() => {
      Reflect.get(window, 'restoreAlbumDelete')()
      Reflect.deleteProperty(window, 'restoreAlbumDelete')
      Reflect.deleteProperty(window, 'albumDeleteAborted')
    })
    await (
      await albumMenu(page, 'Album')
    )
      .getByRole('button', {
        name: 'Albumの保存曲を端末内から一括削除',
        exact: true,
      })
      .click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 1, media: 1 })
    expect(await paused(page)).toBe(false)
    expect(await paused(pc)).toBe(true)
    expect(commands).toEqual([])
    await expect(
      page.getByRole('button', { name: 'Album 3曲', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Unsaved 1曲', exact: true }),
    ).toBeVisible()
    // The other album's shared blob survives an offline restart and still plays.
    await page.reload()
    await page.getByRole('button', { name: 'Unsaved 1曲', exact: true }).click()
    await trackTitle(page, 'Not saved').click()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    const currentRemoval = (await albumMenu(page, 'Unsaved')).getByRole(
      'button',
      { name: 'Unsavedの保存曲を端末内から一括削除', exact: true },
    )
    await currentRemoval.click()
    await expect(deleteConfirmation(page)).toContainText(
      '再生・開始待ちは停止します',
    )
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
    expect(await paused(page)).toBe(true)
    await expect(page.locator('.remote-albums > button')).toHaveCount(0)
    await expect(page.getByText('まだ曲がありません。')).toBeVisible()
    await expect(
      page.getByRole('main').getByRole('button', { name: '音源を取り込む' }),
    ).toBeVisible()
  } finally {
    finishPending()
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

async function deviceLists(page: Page, tab: 'グループ' | 'プレイリスト') {
  await closePlayer(page)
  await closeMenu(page)
  await page.getByRole('button', { name: tab, exact: true }).click()
  const source = page.getByRole('group', {
    name: 'リストの保存先',
    exact: true,
  })
  const device = source.getByRole('button', {
    name: 'この端末のリスト',
    exact: true,
  })
  if ((await device.getAttribute('aria-pressed')) !== 'true')
    await device.click()
  await expect(device).toHaveAttribute('aria-pressed', 'true')
}
async function collectionMenu(page: Page, name: string) {
  const button = page.getByRole('button', {
    name: `${name}のリスト操作`,
    exact: true,
  })
  const details = button.locator('..')
  if ((await details.getAttribute('open')) === null) await button.click()
  return details.locator('.remote-track-menu')
}
async function addEditorSong(
  editor: ReturnType<Page['getByRole']>,
  title: string,
) {
  await editor
    .getByRole('searchbox', { name: '保存済みの曲を検索', exact: true })
    .fill(title)
  const picks = editor.getByRole('group', { name: '追加する曲', exact: true })
  await expect(picks.getByRole('checkbox')).toHaveCount(1)
  await picks.getByRole('checkbox').check()
  await editor
    .getByRole('button', { name: '選択した曲を追加', exact: true })
    .click()
}

test('device playlists and album groups edit offline, persist per browser, preserve music and recover from failed metadata saves', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-device-lists-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await importMusic(page)
    for (const [index, title] of ['A', 'B'].entries()) {
      const data = silence()
      data[100] = index + 1
      await importAudioFiles(page, {
        name: `${title}.wav`,
        mimeType: 'audio/wav',
        buffer: data,
      })
      await expect
        .poll(() => counts(page))
        .toEqual({ tracks: index + 1, media: index + 1 })
    }
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 2曲', exact: true })
      .click()
    await trackTitle(page, 'A').click()
    await expect.poll(() => paused(page)).toBe(false)
    const originalAudio = await page
      .locator('audio')
      .evaluate((audio) => (audio as HTMLAudioElement).currentSrc)
    await deviceLists(page, 'プレイリスト')
    await page.setViewportSize({ width: 1194, height: 834 })
    const playbackTarget = page.getByRole('navigation', { name: '再生先' })
    const listSource = page.getByRole('group', { name: 'リストの保存先' })
    await expect
      .poll(async () => {
        const [target, source] = await Promise.all([
          playbackTarget.boundingBox(),
          listSource.boundingBox(),
        ])
        return source!.y - target!.y - target!.height
      })
      .toBeGreaterThanOrEqual(12)
    await page.setViewportSize({ width: 430, height: 932 })
    await page
      .getByRole('button', { name: 'プレイリストを作成', exact: true })
      .click()
    const create = page.getByRole('dialog', {
      name: '端末のプレイリストを作成',
      exact: true,
    })
    await create.getByLabel('プレイリスト名', { exact: true }).fill('Lesson')
    await addEditorSong(create, 'A')
    await addEditorSong(create, 'A')
    await addEditorSong(create, 'B')
    await create
      .getByRole('button', { name: '3番目の曲を上へ移動', exact: true })
      .click()
    await create
      .getByRole('button', { name: '2番目の曲を上へ移動', exact: true })
      .click()
    await expect(
      create.locator('.remote-collection-entries strong'),
    ).toHaveText(['B', 'A', 'A'])
    for (const width of [320, 820, 1440]) {
      await page.setViewportSize({ width, height: 932 })
      expect(
        await create.evaluate((element) => {
          const box = element.getBoundingClientRect()
          const footer = element
            .querySelector('footer')!
            .getBoundingClientRect()
          return (
            box.left >= 0 &&
            box.right <= innerWidth &&
            box.top >= 0 &&
            box.bottom <= innerHeight &&
            footer.bottom <= box.bottom &&
            element.scrollWidth <= box.width
          )
        }),
      ).toBe(true)
      await page.screenshot({
        path: `.test-data/portable-collection-editor-${width}.png`,
      })
    }
    await page.setViewportSize({ width: 430, height: 932 })
    await create.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(create).not.toBeVisible()
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      'B',
      'A',
      'A',
    ])
    expect(await paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentSrc),
    ).toBe(originalAudio)
    await (
      await collectionMenu(page, 'Lesson')
    )
      .getByRole('button', { name: '情報・内容を編集', exact: true })
      .click()
    const edit = page.getByRole('dialog', {
      name: '端末のプレイリストを編集',
      exact: true,
    })
    await edit
      .getByLabel('プレイリスト名', { exact: true })
      .fill('Lesson renamed')
    await edit
      .getByRole('button', { name: '3番目の曲をリストから外す', exact: true })
      .click()
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      Reflect.set(window, 'restoreCollectionPut', () => {
        IDBObjectStore.prototype.put = put
      })
      IDBObjectStore.prototype.put = function (value, key) {
        const request = put.call(this, value, key)
        if (this.name === 'settings' && value.key === 'deviceCollections')
          queueMicrotask(() => this.transaction.abort())
        return request
      }
    })
    await edit.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(edit.getByRole('alert')).toBeVisible()
    await expect(
      edit.getByLabel('プレイリスト名', { exact: true }),
    ).toHaveValue('Lesson renamed')
    expect(await paused(page)).toBe(false)
    await page.evaluate(() => {
      Reflect.get(window, 'restoreCollectionPut')()
      Reflect.deleteProperty(window, 'restoreCollectionPut')
    })
    await edit.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(edit).not.toBeVisible()
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      'B',
      'A',
    ])
    await page
      .getByRole('button', { name: 'プレイリスト一覧', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'プレイリストを作成', exact: true })
      .click()
    await create
      .getByLabel('プレイリスト名', { exact: true })
      .fill('Ｌｅｓｓｏｎ　ｒｅｎａｍｅｄ')
    await create.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(create.getByRole('alert')).toContainText('重複')
    await create
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    // Checked candidates are included even when saving without the add button.
    await page
      .getByRole('button', { name: 'プレイリストを作成', exact: true })
      .click()
    await create
      .getByLabel('プレイリスト名', { exact: true })
      .fill('Direct save')
    await create
      .getByRole('searchbox', { name: '保存済みの曲を検索', exact: true })
      .fill('B')
    await create
      .getByRole('group', { name: '追加する曲', exact: true })
      .getByRole('checkbox')
      .check()
    await create.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(create).not.toBeVisible()
    await expect(page.locator('.remote-track-title strong')).toHaveText(['B'])
    await (
      await collectionMenu(page, 'Direct save')
    )
      .getByRole('button', { name: 'プレイリストを削除', exact: true })
      .click()
    expect(await paused(page)).toBe(false)
    await deviceLists(page, 'グループ')
    await page
      .getByRole('button', { name: 'グループを作成', exact: true })
      .click()
    const group = page.getByRole('dialog', {
      name: '端末のグループを作成',
      exact: true,
    })
    await group.getByLabel('グループ名', { exact: true }).fill('Demo')
    await group
      .getByRole('group', { name: '追加するアルバム', exact: true })
      .getByRole('checkbox')
      .check()
    await group.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(group).not.toBeVisible()
    expect(await paused(page)).toBe(false)
    const other = await portable(
      app,
      false,
      PORTABLE,
      'persist:portable-other-device',
    )
    await deviceLists(other, 'プレイリスト')
    await expect(
      other.getByRole('button', { name: 'Lesson renamed 2曲', exact: true }),
    ).toHaveCount(0)
    await deviceLists(other, 'グループ')
    await expect(
      other.getByRole('button', { name: 'Demo 1枚', exact: true }),
    ).toHaveCount(0)
    await other
      .getByRole('button', { name: 'グループを作成', exact: true })
      .click()
    const otherGroup = other.getByRole('dialog', {
      name: '端末のグループを作成',
      exact: true,
    })
    await otherGroup
      .getByLabel('グループ名', { exact: true })
      .fill('Other device')
    await otherGroup
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.reload()
    await deviceLists(page, 'グループ')
    await expect(
      page.getByRole('button', { name: 'Other device 0枚', exact: true }),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Demo 1枚', exact: true }).click()
    await (
      await collectionMenu(page, 'Demo')
    )
      .getByRole('button', { name: '情報・内容を編集', exact: true })
      .click()
    const groupEdit = page.getByRole('dialog', {
      name: '端末のグループを編集',
      exact: true,
    })
    await groupEdit
      .getByLabel('グループ名', { exact: true })
      .fill('Offline group')
    await groupEdit
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await page
      .getByRole('button', { name: '端末から取り込み 2曲', exact: true })
      .click()
    await trackTitle(page, 'A').click()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    await page
      .getByRole('button', { name: 'グループに戻る', exact: true })
      .click()
    await (
      await collectionMenu(page, 'Offline group')
    )
      .getByRole('button', { name: 'グループを削除', exact: true })
      .click()
    expect(await paused(page)).toBe(false)
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    await deviceLists(page, 'プレイリスト')
    await page
      .getByRole('button', { name: 'Lesson renamed 2曲', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'B 端末から取り込み', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    const activeTitle = page.locator(
      '.remote-track.active .remote-track-title strong',
    )
    await expect(activeTitle).toHaveText('B')
    await page.reload()
    await expect(
      page.getByRole('heading', { name: 'Lesson renamed', exact: true }),
    ).toBeVisible()
    await expect(activeTitle).toHaveText('B')
    expect(await paused(page)).toBe(true)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect.poll(() => paused(page)).toBe(false)
    await finishAudio(page)
    await expect(activeTitle).toHaveText('A')
    await closePlayer(page)
    await (
      await trackMenu(page, 'B')
    )
      .getByRole('button', { name: 'プレイリストに追加', exact: true })
      .click()
    const append = page.getByRole('dialog', {
      name: '端末のプレイリストに追加',
      exact: true,
    })
    await append
      .getByRole('radio', { name: 'Lesson renamed', exact: true })
      .check()
    await append.getByRole('button', { name: '追加する', exact: true }).click()
    await expect(append).toHaveCount(0)
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      'B',
      'A',
      'B',
    ])
    await expect(activeTitle).toHaveText('A')
    expect(await paused(page)).toBe(false)
    await (
      await collectionMenu(page, 'Lesson renamed')
    )
      .getByRole('button', { name: 'プレイリストを削除', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(true)
    expect(await counts(page)).toEqual({ tracks: 2, media: 2 })
    await deviceLists(page, 'グループ')
    await expect(
      page.getByRole('button', { name: 'Other device 0枚', exact: true }),
    ).toHaveCount(0)
    await deviceLists(other, 'グループ')
    await expect(
      other.getByRole('button', { name: 'Other device 0枚', exact: true }),
    ).toBeVisible()
    // Invalid future-version metadata is retained and cannot overwrite saved music.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('dance-portable', 1)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('settings', 'readwrite')
            tx.objectStore('settings').put({
              key: 'deviceCollections',
              value: { version: 99, playlists: [], groups: [] },
            })
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onabort = () => {
              db.close()
              reject(tx.error)
            }
          }
        }),
    )
    await page.reload()
    await deviceLists(page, 'プレイリスト')
    await expect(
      page.getByRole('alert').filter({ hasText: '保存データを保護' }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'プレイリストを作成', exact: true }),
    ).toBeDisabled()
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    await page
      .getByRole('button', { name: '端末から取り込み 2曲', exact: true })
      .click()
    await trackTitle(page, 'A').click()
    await expect.poll(() => paused(page)).toBe(false)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('device lists stay independent of PC lists, retain unavailable references and reconnect saved songs after downloads and restarts', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-device-pc-lists-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeEnabled()
    await pc.evaluate(() =>
      window.libraryApi.savePreferences({
        volume: 0,
        speed: 100,
        playbackMode: 'single',
        selectOnly: true,
      }),
    )
    await pc.reload()
    const folder = path.join(root, 'PC Album')
    await mkdir(folder)
    for (const [index, title] of ['01 Waltz', '02 Tango'].entries()) {
      const data = silence()
      data[100] = index + 1
      await writeFile(path.join(folder, `${title}.wav`), data)
    }
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder],
      })) as typeof dialog.showOpenDialog
    }, folder)
    await pc.getByRole('button', { name: '音源を追加', exact: true }).click()
    await pc
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(pc.locator('.album-card')).toHaveCount(1)
    await pc.evaluate(async () => {
      const snapshot = (await window.libraryApi.initialize()).library!
      await window.libraryApi.saveGroup(null, {
        name: 'PC group',
        albumIds: [snapshot.albums[0].id],
      })
      await window.libraryApi.savePlaylist(null, {
        name: 'PC playlist',
        entries: snapshot.albums[0].tracks.map((track) => ({
          id: crypto.randomUUID(),
          trackId: track.id,
        })),
      })
    })
    await pc.reload()
    const baseline = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    await pc.getByRole('button', { name: '端末接続', exact: true }).click()
    const panel = pc.getByRole('dialog', { name: '端末接続', exact: true })
    await panel
      .getByRole('button', { name: 'QRコードを表示', exact: true })
      .click()
    await panel
      .getByRole('checkbox', { name: /スマホでの再生・音源保存を許可/ })
      .check()
    const link = pcInvitation(
      (await panel
        .locator('[data-portable-url]')
        .getAttribute('data-portable-url'))!,
    )
    link.hostname = '127.0.0.1'
    const page = await portable(app)
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    const commands: { type: string; playlistId?: number }[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/command')
        commands.push(request.postDataJSON())
    })
    await page
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'PC playlist 2曲', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'プレイリストを作成', exact: true }),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    await page
      .getByRole('button', { name: 'PC Album 2曲', exact: true })
      .click()
    const [waltz, tango] = baseline.albums[0].tracks.map((track) => track.title)
    const shortcut = { name: 'プレイリストに追加', exact: true }
    await expect(
      (await trackMenu(page, waltz)).getByRole('button', shortcut),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await downloadAlbum(page, 'PC Album')
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await (await trackMenu(page, waltz)).getByRole('button', shortcut).click()
    const create = page.getByRole('dialog', {
      name: '端末のプレイリストに追加',
      exact: true,
    })
    await create
      .getByLabel('プレイリスト名', { exact: true })
      .fill('My playlist')
    await create.getByRole('button', { name: '追加する', exact: true }).click()
    await expect(create).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'PC Album', exact: true }),
    ).toBeVisible()
    await (await trackMenu(page, tango)).getByRole('button', shortcut).click()
    const destination = create.getByRole('radiogroup', {
      name: '追加先のプレイリスト',
      exact: true,
    })
    await expect(
      destination.getByRole('radio', { name: 'PC playlist', exact: true }),
    ).toHaveCount(0)
    await create
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: `${tango}の操作`, exact: true }),
    ).toBeFocused()
    await (await trackMenu(page, tango)).getByRole('button', shortcut).click()
    await destination
      .getByRole('radio', { name: 'My playlist', exact: true })
      .check()
    await create.getByRole('button', { name: '追加する', exact: true }).click()
    await expect(create).toHaveCount(0)
    await deviceLists(page, 'プレイリスト')
    await page
      .getByRole('button', { name: 'My playlist 2曲', exact: true })
      .click()
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      waltz,
      tango,
    ])
    await deviceLists(page, 'グループ')
    await page
      .getByRole('button', { name: 'グループを作成', exact: true })
      .click()
    const group = page.getByRole('dialog', {
      name: '端末のグループを作成',
      exact: true,
    })
    await group.getByLabel('グループ名', { exact: true }).fill('My group')
    await group
      .getByRole('group', { name: '追加するアルバム', exact: true })
      .getByRole('checkbox')
      .check()
    await group.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(group).not.toBeVisible()
    const unchanged = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(unchanged.groups).toEqual(baseline.groups)
    expect(unchanged.playlists).toEqual(baseline.playlists)
    expect(unchanged.queue).toEqual(baseline.queue)
    expect(commands).toEqual([])
    await deviceLists(page, 'プレイリスト')
    await page
      .getByRole('button', { name: 'My playlist 2曲', exact: true })
      .click()
    await page.getByRole('button', { name: 'PCで再生', exact: true }).click()
    await claim(page)
    await expect(trackTitle(page, '01 Waltz')).toBeDisabled()
    await expect(
      page.getByText(
        'この端末のプレイリストは「端末で再生」に切り替えて再生できます。',
        { exact: true },
      ),
    ).toBeVisible()
    const source = page.getByRole('group', {
      name: 'リストの保存先',
      exact: true,
    })
    await source
      .getByRole('button', { name: 'PCのリスト', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'PC playlist 2曲', exact: true })
      .click()
    await selectAndStart(page, '01 Waltz')
    await expect.poll(() => paused(pc)).toBe(false)
    expect(
      commands.some(
        (item) =>
          item.type === 'selectPlaylist' &&
          item.playlistId === baseline.playlists[0].id,
      ),
    ).toBe(true)
    await source
      .getByRole('button', { name: 'この端末のリスト', exact: true })
      .click()
    expect(await paused(pc)).toBe(false)
    await page
      .getByRole('button', { name: 'My playlist 2曲', exact: true })
      .click()
    await page.getByRole('button', { name: '端末で再生', exact: true }).click()
    await page
      .getByRole('dialog', { name: '再生先の切り替え', exact: true })
      .getByRole('button', { name: '停止して切り替え', exact: true })
      .click()
    await expect.poll(() => paused(pc)).toBe(true)
    const afterPCPlayback = (
      await pc.evaluate(() => window.libraryApi.initialize())
    ).library!
    await trackTitle(page, '01 Waltz').click()
    await expect.poll(() => paused(page)).toBe(false)
    await closePlayer(page)
    await (
      await collectionMenu(page, 'My playlist')
    )
      .getByRole('button', { name: '情報・内容を編集', exact: true })
      .click()
    const edit = page.getByRole('dialog', {
      name: '端末のプレイリストを編集',
      exact: true,
    })
    await edit
      .getByRole('button', { name: '2番目の曲を上へ移動', exact: true })
      .click()
    const audio = await page
      .locator('audio')
      .evaluate((element) => (element as HTMLAudioElement).currentSrc)
    await edit.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(edit).not.toBeVisible()
    expect(await paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).currentSrc),
    ).toBe(audio)
    await (
      await collectionMenu(page, 'My playlist')
    )
      .getByRole('button', { name: '情報・内容を編集', exact: true })
      .click()
    await edit
      .getByRole('button', { name: '2番目の曲をリストから外す', exact: true })
      .click()
    await addEditorSong(edit, 'Waltz')
    const confirmations: string[] = []
    page.on('dialog', (dialog) => confirmations.push(dialog.message()))
    await edit.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(edit).not.toBeVisible()
    expect(
      confirmations.some((text) =>
        text.includes('再生中の曲をプレイリストから外す'),
      ),
    ).toBe(true)
    await expect.poll(() => paused(page)).toBe(true)
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    await page
      .getByRole('button', { name: 'PC Album 2曲', exact: true })
      .click()
    await (
      await albumMenu(page, 'PC Album')
    )
      .getByRole('button', {
        name: 'PC Albumの保存曲を端末内から一括削除',
        exact: true,
      })
      .click()
    await confirmSavedDeletion(page)
    await expect.poll(() => counts(page)).toEqual({ tracks: 0, media: 0 })
    await deviceLists(page, 'プレイリスト')
    await page
      .getByRole('button', { name: 'My playlist 2曲', exact: true })
      .click()
    await expect(trackTitle(page, '01 Waltz')).toBeDisabled()
    await expect(
      page
        .locator('.remote-track-title small')
        .filter({ hasText: '端末に未保存' }),
    ).toHaveCount(2)
    await deviceLists(page, 'グループ')
    await page
      .getByRole('button', { name: 'My group 0枚', exact: true })
      .click()
    await (
      await collectionMenu(page, 'My group')
    )
      .getByRole('button', { name: '情報・内容を編集', exact: true })
      .click()
    const groupEdit = page.getByRole('dialog', {
      name: '端末のグループを編集',
      exact: true,
    })
    await expect(groupEdit.getByRole('checkbox')).toBeChecked()
    await expect(groupEdit).toContainText('端末に保存曲がありません')
    await groupEdit
      .getByLabel('グループ名', { exact: true })
      .fill('My group renamed')
    await groupEdit
      .getByRole('button', { name: '保存する', exact: true })
      .click()
    await page.getByRole('button', { name: 'アルバム', exact: true }).click()
    await page
      .getByRole('button', { name: 'PC Album 2曲', exact: true })
      .click()
    await downloadAlbum(page, 'PC Album')
    await expect.poll(() => counts(page)).toEqual({ tracks: 2, media: 2 })
    await page.route('**/api/**', (route) =>
      route.abort('internetdisconnected'),
    )
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.reload()
    await deviceLists(page, 'グループ')
    await page
      .getByRole('button', { name: 'My group renamed 1枚', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'PC Album 2曲', exact: true }),
    ).toBeVisible()
    await deviceLists(page, 'プレイリスト')
    await page
      .getByRole('button', { name: 'My playlist 2曲', exact: true })
      .click()
    await expect(page.locator('.remote-track-title strong')).toHaveText([
      '02 Tango',
      '01 Waltz',
    ])
    await trackTitle(page, '02 Tango').click()
    await expect.poll(() => paused(page)).toBe(false)
    const after = (await pc.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(after.groups).toEqual(afterPCPlayback.groups)
    expect(after.playlists).toEqual(afterPCPlayback.playlists)
    expect(after.queue).toEqual(afterPCPlayback.queue)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

async function localSettings(page: Page) {
  await closePlayer(page)
  const drawer = await menu(page)
  await drawer.getByRole('button', { name: '再生設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '再生設定', exact: true })
  await expect(settings).toContainText('この端末だけの設定です')
  return settings
}
async function finishAudio(page: Page, playbackPage = page) {
  await expect(page.locator('.remote-shell')).toHaveAttribute(
    'aria-busy',
    'false',
  )
  await expect.poll(() => paused(playbackPage)).toBe(false)
  await expect
    .poll(() =>
      playbackPage
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).duration),
    )
    .toBeGreaterThan(0)
  await playbackPage.locator('audio').evaluate((element) => {
    const audio = element as HTMLAudioElement
    audio.currentTime = audio.duration - 0.1
  })
}

test('the detailed player can recover audio after the automatic attempt requires a tap', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-recovery-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Recovery.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(async () => (await counts(page)).tracks).toBe(1)
    await closeMenu(page)
    await page.evaluate(() => {
      const NativeContext = AudioContext
      let count = 0
      window.AudioContext = class extends NativeContext {
        private readonly index = ++count
        constructor() {
          super()
          if (this.index === 1)
            Object.defineProperty(this, 'currentTime', { value: 1011.48 })
          if (this.index === 2)
            Object.defineProperty(this, 'state', { value: 'suspended' })
        }
        resume() {
          return this.index === 2
            ? Promise.reject(
                new DOMException('Tap required', 'NotAllowedError'),
              )
            : super.resume()
        }
      }
    })
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await trackTitle(page, 'Recovery').click()
    const details = await openPlayer(page)
    const restore = details.getByRole('button', {
      name: '音声出力を復旧',
      exact: true,
    })
    await expect(restore).toBeVisible({ timeout: 13000 })
    await expect(
      details.getByText(/復旧できない場合は、停止してから再生設定/),
    ).toBeVisible()
    await expect.poll(() => paused(page)).toBe(true)
    const stoppedAt = await page
      .locator('audio')
      .evaluate((audio) => (audio as HTMLAudioElement).currentTime)
    expect(stoppedAt).toBeGreaterThan(0.5)
    expect(stoppedAt).toBeLessThan(4)
    await restore.click()
    await expect(restore).not.toBeVisible()
    await expect(
      details.getByText('音声出力を復旧しています…'),
    ).not.toBeVisible()
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('audio')).toHaveCount(1)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(stoppedAt - 0.15)
    await expect(
      details.getByRole('heading', { name: 'Recovery', exact: true }),
    ).toBeVisible()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('local diagnostics mark incidents without interrupting playback and export prior sessions after restart while offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-diagnostics-'))
  const host = await server()
  let app = await launch(path.join(root, 'profile'))
  try {
    let page = await portable(app)
    const openDiagnostics = async () => {
      const drawer = await menu(page)
      await drawer
        .getByRole('button', { name: '再生の診断', exact: true })
        .click()
      const screen = page.getByRole('dialog', {
        name: '再生の診断',
        exact: true,
      })
      await expect(screen).toBeVisible()
      await expect(drawer).not.toBeVisible()
      await expect(screen.locator('.portable-page-header')).toBeFocused()
      return screen
    }
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Private Song.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(async () => (await counts(page)).tracks).toBe(1)
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await trackTitle(page, 'Private Song').click()
    await expect.poll(() => paused(page)).toBe(false)
    const audio = page.locator('audio')
    const position = await audio.evaluate(
      (a) => (a as HTMLAudioElement).currentTime,
    )
    let diagnosticsPage = await openDiagnostics()
    await diagnosticsPage
      .getByRole('button', { name: '音が出ない状態を記録', exact: true })
      .click()
    await expect(
      diagnosticsPage.getByRole('button', {
        name: '音が出ない状態を記録',
        exact: true,
      }),
    ).toBeEnabled()
    await expect(
      page.locator('.portable-diagnostics [role=status]'),
    ).toContainText('保存済み')
    expect(await paused(page)).toBe(false)
    await expect
      .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).currentTime))
      .toBeGreaterThan(position)
    const readRecords = () =>
      page.evaluate(
        () =>
          new Promise<
            import('../../portable/src/diagnostics/journal').DiagnosticRecord[]
          >((resolve, reject) => {
            const req = indexedDB.open('dance-portable-diagnostics', 1)
            req.onerror = () => reject(req.error)
            req.onsuccess = () => {
              const db = req.result
              const tx = db.transaction('events')
              const records = tx.objectStore('events').getAll()
              records.onsuccess = () =>
                resolve(records.result.map((item) => item.record))
              tx.oncomplete = () => db.close()
            }
          }),
      )
    const records = await readRecords()
    const load = records.findLast((record) => record.event === 'load-ready')
    expect(load?.detail).toMatchObject({
      origin: 'device',
      blobType: 'audio/wav',
      mediaReadMs: expect.any(Number),
      leadInMs: expect.any(Number),
      prefetched: false,
    })
    const marker = records.findLast((record) => record.event === 'user-report')!
    expect(marker).toBeTruthy()
    expect(marker.state).toMatchObject({
      audio: { paused: false, muted: false },
      output: { state: 'running', gain: 1 },
      signal: {
        available: true,
        sameSource: true,
        lastPlaying: {
          observation: 'both-low',
          input: { rms: 0, peak: 0 },
          output: { rms: 0, peak: 0 },
        },
      },
      settings: { fadeOutEnabled: false },
    })
    // The test file is deliberately silent; the observation is not an error
    // and does not trigger a recovery or stop. Audibility labels are manual.
    await diagnosticsPage
      .getByRole('button', { name: '正常に聞こえる状態を記録', exact: true })
      .click()
    await expect(
      diagnosticsPage.getByRole('button', {
        name: '正常に聞こえる状態を記録',
        exact: true,
      }),
    ).toBeEnabled()
    expect(await paused(page)).toBe(false)
    expect(
      (await readRecords())
        .filter((record) => record.event === 'user-report')
        .map((record) => record.detail),
    ).toEqual([{ symptom: 'no-sound' }, { symptom: 'sound-present' }])
    const positionBeforeRecovery = await audio.evaluate(
      (a) => (a as HTMLAudioElement).currentTime,
    )
    await diagnosticsPage
      .getByRole('button', { name: '音声出力を復旧', exact: true })
      .click()
    await expect
      .poll(async () =>
        (await readRecords()).some(
          (record) => record.event === 'output-recovery-succeeded',
        ),
      )
      .toBe(true)
    expect(await paused(page)).toBe(false)
    expect(
      await audio.evaluate((a) => (a as HTMLAudioElement).currentTime),
    ).toBeGreaterThan(positionBeforeRecovery)
    const exported = path.join(root, 'diagnostics.json')
    await app.evaluate(({ session }, target) => {
      session
        .fromPartition('persist:portable-proof')
        .on('will-download', (_event, item) => item.setSavePath(target))
    }, exported)
    await diagnosticsPage
      .getByRole('button', { name: '診断ログを出力', exact: true })
      .click()
    await expect
      .poll(async () => {
        try {
          return JSON.parse(await readFile(exported, 'utf8')).format
        } catch {
          return null
        }
      })
      .toBe('dance-portable-playback-diagnostics')
    let report = JSON.parse(await readFile(exported, 'utf8'))
    expect(
      report.records.some((record: { id: string }) => record.id === marker.id),
    ).toBe(true)
    expect(JSON.stringify(report)).not.toContain('Private Song')
    expect(JSON.stringify(report)).not.toContain('blob:')
    expect(report.storageError).toBeNull()
    await page.keyboard.press('Escape')
    await expect(diagnosticsPage).not.toBeVisible()
    await expect(
      page.getByRole('button', { name: 'メニューを開く' }),
    ).toBeFocused()
    expect(await paused(page)).toBe(false)
    await app.close()
    app = await launch(path.join(root, 'profile'))
    page = await portable(app)
    await app.evaluate(async ({ session }) => {
      const browser = session.fromPartition('persist:portable-proof')
      browser.enableNetworkEmulation({ offline: true })
      await browser.closeAllConnections()
    })
    await page.reload()
    expect(await paused(page)).toBe(true)
    diagnosticsPage = await openDiagnostics()
    await app.evaluate(
      ({ session }, target) => {
        session
          .fromPartition('persist:portable-proof')
          .on('will-download', (_event, item) => item.setSavePath(target))
      },
      path.join(root, 'after-restart.json'),
    )
    await diagnosticsPage
      .getByRole('button', { name: '診断ログを出力', exact: true })
      .click()
    await expect
      .poll(async () => {
        try {
          return JSON.parse(
            await readFile(path.join(root, 'after-restart.json'), 'utf8'),
          ).format
        } catch {
          return null
        }
      })
      .toBe('dance-portable-playback-diagnostics')
    report = JSON.parse(
      await readFile(path.join(root, 'after-restart.json'), 'utf8'),
    )
    expect(report.currentSession).not.toBe(marker.session)
    expect(
      report.records.some((record: { id: string }) => record.id === marker.id),
    ).toBe(true)
    expect(report.storageError).toBeNull()
    await expect(page.locator('.portable-diagnostics')).toBeVisible()
    await page.screenshot({ path: '.test-data/portable-diagnostics-phone.png' })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await diagnosticsPage
      .getByRole('button', { name: 'ライブラリに戻る' })
      .click()
    await page.setViewportSize({ width: 1440, height: 900 })
    const desktopMenu = page.locator('.remote-header').getByRole('button', {
      name: '接続・管理',
      exact: true,
    })
    await expect(desktopMenu).toBeVisible()
    diagnosticsPage = await openDiagnostics()
    await diagnosticsPage
      .getByRole('button', { name: 'ライブラリに戻る' })
      .click()
    await expect(desktopMenu).toBeFocused()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('the Portable countdown has distinct mini-player actions and extends past the cover in the detailed player', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-countdown-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Countdown.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(async () => (await counts(page)).tracks).toBe(1)
    await closeMenu(page)
    await page.setViewportSize({ width: 320, height: 900 })
    const settings = await localSettings(page)
    await expect(
      settings.getByRole('button', { name: 'キャンセル', exact: true }),
    ).toHaveCount(0)
    await settings
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: '再生開始までの待ち時間（秒）' })
      .fill('20')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    await trackTitle(page, 'Countdown').click()
    const mini = page.locator('.remote-compact-player')
    const timer = mini.getByRole('timer', { name: '再生開始までの待ち時間' })
    const start = mini.getByRole('button', { name: '今すぐ再生', exact: true })
    const cancel = mini.getByRole('button', {
      name: '開始待ちを中止',
      exact: true,
    })
    await expect(timer).toBeVisible()
    const firstSecond = Number(await timer.locator('strong').innerText())
    await expect
      .poll(async () => Number(await timer.locator('strong').innerText()))
      .toBeLessThan(firstSecond)
    const timerHeight = (await mini.boundingBox())!.height
    for (const width of [320, 820]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(start).toBeEnabled()
      await expect(cancel).toBeEnabled()
      await expect(
        mini.getByRole('button', { name: '停止', exact: true }),
      ).toHaveCount(0)
      await expect(
        mini.locator('.remote-compact-buttons .lucide-square'),
      ).toHaveCount(1)
      await expect(mini.getByRole('slider', { name: '再生位置' })).toHaveCount(
        0,
      )
      expect(
        await mini.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true)
      await page.screenshot({
        path: `.test-data/portable-mini-countdown-${width}.png`,
      })
    }
    await cancel.click()
    await expect(timer).toHaveCount(0)
    expect(await paused(page)).toBe(true)
    await trackTitle(page, 'Countdown').click()
    await start.click()
    await expect(timer).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await expect(mini.getByRole('slider', { name: '再生位置' })).toBeVisible()
    await page.setViewportSize({ width: 320, height: 900 })
    expect((await mini.boundingBox())!.height).toBeCloseTo(timerHeight, 0)
    await mini.getByRole('button', { name: '停止', exact: true }).click()
    await trackTitle(page, 'Countdown').click()
    const details = await openPlayer(page)
    const band = details.locator('.remote-countdown-overlay')
    const cover = details.locator(
      '.remote-player-detail-jacket > .remote-cover',
    )
    const seek = details.getByRole('slider', { name: '再生位置', exact: true })
    let seekY: number | null = null
    for (const width of [320, 820]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(band).toBeVisible()
      await expect(details.locator('.remote-countdown')).toHaveCount(1)
      const [timer, art, dialog] = await Promise.all([
        band.boundingBox(),
        cover.boundingBox(),
        details.boundingBox(),
      ])
      expect(timer!.x).toBeLessThan(art!.x)
      expect(timer!.x + timer!.width).toBeGreaterThan(art!.x + art!.width)
      expect(timer!.y).toBeGreaterThan(art!.y)
      expect(timer!.y + timer!.height).toBeLessThan(art!.y + art!.height)
      expect(timer!.x).toBeGreaterThanOrEqual(dialog!.x)
      expect(timer!.x + timer!.width).toBeLessThanOrEqual(
        dialog!.x + dialog!.width,
      )
      seekY = (await seek.boundingBox())!.y
      await page.screenshot({
        path: `.test-data/portable-countdown-${width}.png`,
      })
    }
    expect(await paused(page)).toBe(true)
    await band.getByRole('button', { name: '今すぐ再生', exact: true }).click()
    await expect(band).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    expect((await seek.boundingBox())!.y).toBeCloseTo(seekY!, 0)
    await details.getByRole('button', { name: '停止', exact: true }).click()
    await details.getByRole('button', { name: '再生', exact: true }).click()
    await expect(band).toBeVisible()
    await details
      .getByRole('button', { name: '開始待ちを中止', exact: true })
      .click()
    await expect(band).toHaveCount(0)
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('the desktop Portable playback bar stays visible and usable with track information open', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-player-info-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await importMusic(page)
    await importAudioFiles(page, {
      name: 'Practice.wav',
      mimeType: 'audio/wav',
      buffer: silence(),
    })
    await expect.poll(async () => (await counts(page)).tracks).toBe(1)
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 1曲', exact: true })
      .click()
    const settings = await localSettings(page)
    await settings
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .check()
    await settings
      .getByRole('spinbutton', { name: '再生開始までの待ち時間（秒）' })
      .fill('20')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await page.setViewportSize({ width: 1100, height: 720 })
    await page.emulateMedia({ colorScheme: 'light' })
    const footer = page.getByRole('contentinfo', { name: '再生操作' })
    const footerMode = footer.getByRole('combobox', {
      name: '再生バーのモード',
    })
    const footerSettings = footer.getByRole('button', {
      name: '再生バーから再生設定を開く',
    })
    await expect(footerMode).toHaveValue('single')
    await expect(footerSettings).toBeEnabled()
    await footerMode.selectOption('repeat-track')
    await expect(footerMode.locator('..')).toHaveAttribute('title', '1曲ループ')
    await footerSettings.click()
    await expect(
      settings.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('repeat-track')
    await settings
      .getByRole('combobox', { name: '再生モード' })
      .selectOption('single')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(footerMode).toHaveValue('single')
    const trigger = footer.getByRole('button', { name: '再生詳細を開く' })
    await expect(trigger.locator('.lucide-panel-right')).toBeVisible()
    const panel = page.getByRole('dialog', { name: '曲の情報' })
    const closeInfo = panel.getByRole('button', { name: '再生詳細を閉じる' })
    const infoMenu = panel.getByRole('button', { name: '曲の情報のメニュー' })
    const moveInfo = (side: '左' | '右') =>
      panel.getByRole('button', {
        name: `曲の情報を${side}に表示`,
        exact: true,
      })
    const openAlbum = panel.getByRole('button', {
      name: '端末から取り込みを開く',
      exact: true,
    })
    await trigger.click()
    await expect(
      panel.getByRole('heading', { name: '曲を選択してください' }),
    ).toBeVisible()
    await expect(openAlbum).toHaveCount(0)
    await infoMenu.click()
    await expect(moveInfo('左')).toBeVisible()
    await infoMenu.press('Escape')
    await expect(moveInfo('左')).not.toBeVisible()
    const panelMode = panel.getByRole('combobox', { name: '再生モード' })
    await footerMode.selectOption('repeat-track')
    await expect(panelMode).toHaveValue('repeat-track')
    await panelMode.selectOption('single')
    await expect(footerMode).toHaveValue('single')
    const closeFromFooter = footer.getByRole('button', {
      name: '再生バーから再生詳細を閉じる',
    })
    await expect(closeFromFooter).toHaveAttribute('aria-expanded', 'true')
    await closeFromFooter.click()
    await expect(panel).toHaveCount(0)
    const search = page.getByRole('searchbox', { name: '曲・アルバムを検索' })
    const height = (await footer.boundingBox())!.height
    expect(height).toBeLessThan(90)
    const bottomSeek = footer.getByRole('slider', {
      name: '再生位置',
      exact: true,
    })
    const [
      triggerBounds,
      seekBounds,
      modeBounds,
      settingsBounds,
      footerBounds,
    ] = await Promise.all([
      trigger.boundingBox(),
      bottomSeek.boundingBox(),
      footerMode.boundingBox(),
      footerSettings.boundingBox(),
      footer.boundingBox(),
    ])
    expect(seekBounds!.width).toBeLessThan(380)
    expect(seekBounds!.x + seekBounds!.width).toBeLessThan(modeBounds!.x)
    expect(modeBounds!.x + modeBounds!.width).toBeLessThan(settingsBounds!.x)
    expect(settingsBounds!.x + settingsBounds!.width).toBeLessThan(
      triggerBounds!.x,
    )
    expect(
      footerBounds!.x +
        footerBounds!.width -
        triggerBounds!.x -
        triggerBounds!.width,
    ).toBeLessThan(30)
    await trackTitle(page, 'Practice').click()
    await expect(footerMode).toBeVisible()
    await expect(footerSettings).toBeVisible()
    await trigger.click()
    await expect(footer).toBeVisible()
    await expect(closeInfo).not.toBeFocused()
    await expect(panel.getByRole('heading', { name: 'Practice' })).toBeVisible()
    await expect(openAlbum).toBeEnabled()
    await expect(openAlbum.locator('.lucide-chevron-right')).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'アルバムを開く', exact: true }),
    ).toHaveCount(0)
    await expect(footer.getByRole('slider', { name: '音量' })).toHaveCount(0)
    await expect(footer.getByRole('button', { name: '次の曲' })).toHaveCount(0)
    await expect(panel.getByRole('slider', { name: '音量' })).toBeVisible()
    await expect(panel).toHaveCSS('background-image', /^linear-gradient/)
    const controls = panel.getByRole('group', { name: '再生操作', exact: true })
    const transportButtons = await controls
      .getByRole('button')
      .evaluateAll((buttons) =>
        buttons.map((button) => ({
          label: button.getAttribute('aria-label'),
          bounds: button.getBoundingClientRect().toJSON(),
        })),
      )
    expect(transportButtons.map(({ label }) => label)).toEqual([
      'パネルで今すぐ再生',
      'パネルで停止',
      '次の曲',
    ])
    await expect(panel.getByRole('button', { name: '再生設定' })).toHaveCount(1)
    await expect(
      panel
        .locator('.remote-player-timeline')
        .getByRole('button', { name: '再生設定' }),
    ).toBeEnabled()
    await panel.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(panel).toContainText('105%')
    const [infoBounds, libraryBounds, coverBounds, openFooter] =
      await Promise.all([
        panel.boundingBox(),
        page.locator('.remote-library').boundingBox(),
        panel
          .locator('.remote-player-detail-jacket > .remote-cover')
          .boundingBox(),
        footer.boundingBox(),
      ])
    expect(infoBounds!.x + infoBounds!.width).toBeCloseTo(1100, 0)
    expect(infoBounds!.y + infoBounds!.height).toBeCloseTo(openFooter!.y, 0)
    expect(openFooter!.x).toBeCloseTo(0, 0)
    expect(openFooter!.width).toBeCloseTo(1100, 0)
    expect(openFooter!.y + openFooter!.height).toBeCloseTo(720, 0)
    expect(libraryBounds!.x + libraryBounds!.width).toBeLessThan(infoBounds!.x)
    expect(coverBounds!.x + coverBounds!.width).toBeLessThan(
      infoBounds!.x + infoBounds!.width,
    )
    const playBounds = transportButtons[0].bounds
    const centerY = playBounds.y + playBounds.height / 2
    let previousRight = infoBounds!.x
    for (const { bounds } of transportButtons) {
      expect(bounds.width).toBeGreaterThanOrEqual(36)
      expect(bounds.y + bounds.height / 2).toBeCloseTo(centerY, 0)
      expect(bounds.x).toBeGreaterThanOrEqual(previousRight)
      expect(bounds.right).toBeLessThanOrEqual(
        infoBounds!.x + infoBounds!.width,
      )
      previousRight = bounds.right
    }
    await search.fill('Practice')
    await expect(panel).toBeVisible()
    await footer
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await expect(
      panel.getByRole('button', { name: 'パネルで一時停止' }),
    ).toBeVisible()
    const playingSource = await page
      .locator('audio')
      .evaluate((audio: HTMLAudioElement) => audio.currentSrc)
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    const albumHeading = page.locator('.remote-library').getByRole('heading', {
      name: '端末から取り込み',
      exact: true,
    })
    await expect(albumHeading).toHaveCount(0)
    await openAlbum.click()
    await expect(openAlbum).not.toBeFocused()
    await expect(albumHeading).toBeVisible()
    await expect(panel).toBeVisible()
    expect(await paused(page)).toBe(false)
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await expect(albumHeading).toHaveCount(0)
    await closeInfo.click()
    await expect(footer).toBeVisible()
    const desktopAlbum = footer.getByRole('button', {
      name: '再生中のアルバムを開く',
      exact: true,
    })
    await desktopAlbum.locator('.remote-cover').click()
    await expect(albumHeading).toBeVisible()
    await expect(desktopAlbum).not.toBeFocused()
    expect(await paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio: HTMLAudioElement) => audio.currentSrc),
    ).toBe(playingSource)
    await trigger.click()
    await expect(panel).toBeVisible()
    await expect(footer).toBeVisible()
    await page.screenshot({
      path: '.test-data/portable-desktop-player-info.png',
    })
    const currentPosition = () =>
      page
        .locator('audio')
        .evaluate((audio: HTMLAudioElement) => audio.currentTime)
    const footerPause = footer.getByRole('button', {
      name: '一時停止',
      exact: true,
    })
    const pauseBeforeMove = (await footerPause.boundingBox())!
    const positionBeforeMove = await currentPosition()
    await infoMenu.click()
    await moveInfo('左').click()
    await expect(panel).toHaveCSS('left', '0px')
    await expect(footer).toBeVisible()
    await expect(openAlbum).toBeEnabled()
    await expect(closeFromFooter.locator('.lucide-panel-left')).toBeVisible()
    const [leftPanel, sidebar, main, leftToggle, jacket, pauseAfterMove] =
      await Promise.all([
        panel.boundingBox(),
        page.locator('.portable-sidebar').boundingBox(),
        page.locator('.remote-library').boundingBox(),
        closeFromFooter.boundingBox(),
        desktopAlbum.locator('.remote-cover').boundingBox(),
        footerPause.boundingBox(),
      ])
    expect(leftPanel!.width).toBeCloseTo(infoBounds!.width)
    expect(leftPanel!.y + leftPanel!.height).toBeCloseTo(openFooter!.y, 0)
    expect(sidebar!.y + sidebar!.height).toBeCloseTo(openFooter!.y, 0)
    expect(leftPanel!.x + leftPanel!.width).toBeCloseTo(sidebar!.x)
    expect(sidebar!.x + sidebar!.width).toBeLessThan(main!.x)
    expect(leftToggle!.x - openFooter!.x).toBeLessThan(30)
    expect(leftToggle!.x + leftToggle!.width).toBeLessThan(jacket!.x)
    expect(pauseAfterMove!.x).toBeCloseTo(pauseBeforeMove.x, 0)
    expect(pauseAfterMove!.y).toBeCloseTo(pauseBeforeMove.y, 0)
    await page.setViewportSize({ width: 1280, height: 720 })
    const desktopSidebar = page.getByRole('complementary', {
      name: 'ライブラリのサイドバー',
    })
    await expect(desktopSidebar).toHaveCSS('width', '230px')
    await page.getByRole('button', { name: 'サイドバーを折りたたむ' }).click()
    await expect(desktopSidebar).toHaveCSS('width', '64px')
    await expect(
      desktopSidebar.getByRole('button', { name: 'CD棚', exact: true }),
    ).toBeVisible()
    const [widePanel, compactSidebar] = await Promise.all([
      panel.boundingBox(),
      desktopSidebar.boundingBox(),
    ])
    expect(compactSidebar!.x).toBeCloseTo(widePanel!.width, 0)
    await page.setViewportSize({ width: 1100, height: 720 })
    expect(await paused(page)).toBe(false)
    expect(await currentPosition()).toBeGreaterThanOrEqual(positionBeforeMove)
    expect(
      await page
        .locator('audio')
        .evaluate((audio: HTMLAudioElement) => audio.currentSrc),
    ).toBe(playingSource)
    await closeInfo.press('Space')
    await expect.poll(() => paused(page)).toBe(true)
    await expect(panel).toBeVisible()
    const panelSeek = panel.getByRole('slider', { name: 'パネルの再生位置' })
    const oldPosition = Number(await panelSeek.inputValue())
    await panelSeek.press('ArrowRight')
    await expect
      .poll(async () => Number(await panelSeek.inputValue()))
      .toBeGreaterThan(oldPosition)
    await panel.getByRole('button', { name: 'パネルで停止' }).click()
    await closeFromFooter.click()
    await expect(panel).toHaveCount(0)
    await expect(trigger.locator('.lucide-panel-left')).toBeVisible()
    expect((await trigger.boundingBox())!.x).toBeCloseTo(leftToggle!.x, 0)
    await expect(bottomSeek).toHaveValue('0')
    expect((await footer.boundingBox())!.height).toBeCloseTo(height, 0)
    await page.reload()
    await expect(trigger.locator('.lucide-panel-left')).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await trigger.click()
    await page.reload()
    await expect(panel.getByRole('heading', { name: 'Practice' })).toBeVisible()
    await expect(panel).toHaveCSS('left', '0px')
    await infoMenu.click()
    await moveInfo('右').press('Enter')
    await expect(panel).toHaveCSS('right', '0px')
    await expect(closeFromFooter.locator('.lucide-panel-right')).toBeVisible()
    expect((await closeFromFooter.boundingBox())!.x).toBeCloseTo(
      triggerBounds!.x,
      0,
    )
    await expect(infoMenu).toBeFocused()
    await expect(footer).toBeVisible()
    expect(await paused(page)).toBe(true)
    await closeInfo.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(trigger).not.toBeFocused()
    await page.reload()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toHaveCount(0)
    await trigger.click()
    await page.setViewportSize({ width: 820, height: 720 })
    await expect(panel).toHaveCount(0)
    await page.setViewportSize({ width: 320, height: 900 })
    const mini = page.locator('.remote-compact-player')
    const miniSeek = mini.getByRole('slider', { name: '再生位置' })
    const openDetails = mini.getByRole('button', { name: '再生詳細を開く' })
    const details = page.getByRole('dialog', {
      name: '再生コントロール',
      exact: true,
    })
    await expect(miniSeek).toBeVisible()
    await page
      .getByRole('button', { name: 'アルバム一覧', exact: true })
      .click()
    await expect(albumHeading).toHaveCount(0)
    await expect(openDetails).toBeInViewport({ ratio: 1 })
    await openDetails.locator('strong').click()
    await expect(details).toBeVisible()
    await expect(mini).toBeHidden()
    const detailSeek = details.getByRole('slider', {
      name: '再生位置',
      exact: true,
    })
    await detailSeek.fill('5')
    await detailSeek.press('ArrowRight')
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(1)
    await closePlayer(page)
    await expect(albumHeading).toHaveCount(0)
    await expect(miniSeek).not.toHaveValue('0')
    await miniSeek.fill('7')
    await miniSeek.press('ArrowRight')
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio: HTMLAudioElement) => audio.currentTime),
      )
      .toBeGreaterThan(6)
    await openDetails.locator('.remote-cover').click()
    await expect(details.getByRole('slider', { name: '音量' })).toBeVisible()
    await expect(details).toContainText('105%')
    expect(await paused(page)).toBe(true)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    await expect(
      details.getByRole('heading', { name: 'Practice' }),
    ).toBeVisible()
    expect(await paused(page)).toBe(true)
    await closePlayer(page)
    await page.reload()
    await expect(
      mini.getByRole('button', { name: '再生詳細を開く', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(details).toHaveCount(0)
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const audio = await page.evaluateHandle(() =>
      document.querySelector('audio')!,
    )
    const readPlayback = () =>
      page.evaluate(
        (element: HTMLAudioElement) => ({
          sameAudio: element === document.querySelector('audio'),
          source: element.currentSrc,
          speed: element.playbackRate,
          position: element.currentTime,
          paused: element.paused,
        }),
        audio,
      )
    await mini.getByRole('button', { name: '再生', exact: true }).click()
    await mini.getByRole('button', { name: '今すぐ再生', exact: true }).click()
    await expect.poll(() => paused(page)).toBe(false)
    const beforeResize = await readPlayback()
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(page.locator('.portable-desktop')).toBeVisible()
    await expect(footer).toBeVisible()
    await trigger.click()
    await expect(panel).toBeVisible()
    await expect(footer).toBeVisible()
    await expect(panel.getByRole('slider', { name: '音量' })).toBeEnabled()
    expect((await panel.boundingBox())!.width).toBeGreaterThan(330)
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(panel).toHaveCount(0)
    await expect(miniSeek).toBeVisible()
    await expect(details).toBeHidden()
    const afterResize = await readPlayback()
    expect(afterResize).toEqual({
      ...beforeResize,
      position: expect.any(Number),
    })
    expect(afterResize.position).toBeGreaterThanOrEqual(beforeResize.position)
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(footer).toBeVisible()
    await expect(panel).toBeHidden()
    expect(await paused(page)).toBe(false)
    await touch.detach()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('direct playback is confirmed on close, persists offline and can be reverted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-direct-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 375, height: 680 })
    const settings = page.getByRole('dialog', { name: '再生設定', exact: true })
    const standard = settings.getByRole('radio', { name: /標準（Web Audio）/ })
    const direct = settings.getByRole('radio', { name: /直接再生/ })
    const change = page.getByRole('button', { name: '切り替える', exact: true })
    const details = await openPlayer(page)
    const open = () =>
      details.getByRole('button', { name: '再生設定', exact: true }).click()
    await open()
    await expect(standard).toBeChecked()
    const pitch = settings.getByRole('switch', { name: '音程をキープ' })
    await pitch.uncheck()
    await direct.check()
    await settings.getByRole('button', { name: '再生設定を閉じる' }).click()
    await expect(page.getByText(/端末の音量を下げて/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(standard).toBeChecked()
    await expect(pitch).not.toBeChecked()
    await pitch.check()
    await direct.check()
    await page.keyboard.press('Escape')
    const original = await page.locator('audio').elementHandle()
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        const result = put.call(this, value, key)
        if (this.name === 'settings' && value.key === 'localPlayback') {
          IDBObjectStore.prototype.put = put
          this.transaction.abort()
        }
        return result
      }
    })
    await change.click()
    await expect(settings.getByRole('alert')).toContainText(
      '保存できませんでした',
    )
    expect(await original!.evaluate((el) => el.isConnected)).toBe(true)
    await expect(details).not.toContainText('端末の音量ボタンで調整')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await change.click()
    await expect(settings).toBeHidden()
    await expect(details).toContainText('端末の音量ボタンで調整')
    expect(await original!.evaluate((el) => el.isConnected)).toBe(false)
    await expect(page.locator('audio')).toHaveCount(1)
    await details.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(details).toContainText('105%')
    await expect(page.locator('.remote-shell')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    expect(await paused(page)).toBe(true)
    await openPlayer(page)
    await expect(details).toContainText('105%')
    await open()
    await expect(direct).toBeChecked()
    await expect(settings.getByText(/フェードアウト（標準のみ）/)).toBeVisible()
    await standard.check()
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await change.click()
    await expect(settings).toBeHidden()
    await expect(details).not.toContainText('端末の音量ボタンで調整')
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('phone speed entry requires a double tap and explicit confirmation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-speed-entry-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 375, height: 680 })
    const details = await openPlayer(page)
    const speed = details.getByRole('button', { name: /^再生速度 / })
    await expect(speed).toHaveText('100%')
    await speed.scrollIntoViewIfNeeded()
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const tap = async () => {
      const box = (await speed.boundingBox())!
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      })
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      })
    }
    const dialog = page.getByRole('dialog', { name: '再生速度を入力' })
    await tap()
    await expect(dialog).toBeHidden()
    await tap()
    const input = dialog.getByRole('textbox')
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute('inputmode', 'numeric')
    await input.fill('250')
    await dialog.getByRole('button', { name: 'キャンセル' }).click()
    await expect(speed).toHaveText('100%')
    await tap()
    await tap()
    await expect(input).toHaveValue('100')
    await input.fill('２５０')
    await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 1)
    await expect(dialog).toBeInViewport({ ratio: 1 })
    await dialog.getByRole('button', { name: '250%で確定' }).click()
    await expect(speed).toHaveText('250%')
    await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 2.5)
    await touch.detach()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('local playback supports modes, timers, reservations, actual-play-time fades and persisted independent preferences', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-playback-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.setViewportSize({ width: 1280, height: 1000 })
    const player = page.locator('.remote-player')
    const info = page.getByRole('dialog', { name: '曲の情報', exact: true })
    const infoTrigger = player.getByRole('button', { name: '再生詳細を開く' })
    await infoTrigger.click()
    const next = info.locator('.playback-next')
    const panelButton = (label: string) =>
      info.getByRole('button', { name: `パネルで${label}`, exact: true })
    const selectAndStartInPanel = async (title: string) => {
      await trackTitle(page, title).click()
      await panelButton('再生').click()
    }
    const desktopSettings = async () => {
      await info.getByRole('button', { name: '再生設定', exact: true }).click()
      return page.getByRole('dialog', { name: '再生設定', exact: true })
    }
    await expect(next).toHaveCount(0)
    // Preferences work before selecting a track, and speed remains in 5% steps.
    await info.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(info).toContainText('105%')
    await info.getByRole('button', { name: '速度を100%に戻す' }).click()
    await expect(info).toContainText('100%')
    await page
      .locator('.portable-sidebar')
      .getByRole('button', { name: '音源を追加', exact: true })
      .click()
    for (const [index, name] of [
      '01 First',
      '02 Second',
      '03 Final',
    ].entries()) {
      const data = silence()
      data[data.length - 1] = index + 1
      await importAudioFiles(page, {
        name: `${name}.wav`,
        mimeType: 'audio/wav',
        buffer: data,
      })
      await expect.poll(async () => (await counts(page)).tracks).toBe(index + 1)
    }
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 3曲', exact: true })
      .click()
    const first = page.getByRole('button', {
      name: '01 First 端末から取り込み',
      exact: true,
    })
    let settings = await desktopSettings()
    await settings
      .getByRole('switch', { name: '曲名のクリックは選択だけ', exact: true })
      .check()
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await first.click()
    await expect(next).toHaveText('この曲で停止')
    expect(await paused(page)).toBe(true)
    settings = await desktopSettings()
    await settings
      .getByRole('combobox', { name: '再生モード' })
      .selectOption('continuous')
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
      .fill('1')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(next).toHaveText('次に再生：02 Second')
    await closePlayer(page)
    const desktopLayout = () =>
      player.evaluate((footer) =>
        [
          footer,
          ...footer.querySelectorAll(
            '.remote-mini-track, .remote-transport-area, .remote-adjustments',
          ),
        ].map((element) => {
          const { y, height } = element.getBoundingClientRect()
          return { y, height }
        }),
      )
    const beforeCountdown = await desktopLayout()
    await player.getByRole('button', { name: '再生', exact: true }).click()
    const desktopCountdown = player.getByRole('region', {
      name: '再生開始までのカウントダウン',
    })
    await expect(desktopCountdown).toBeVisible()
    await expect(
      player.getByRole('button', { name: '再生バーから再生設定を開く' }),
    ).toBeEnabled()
    await expect(
      player.getByRole('slider', { name: '再生位置' }),
    ).not.toBeVisible()
    expect(await desktopLayout()).toEqual(beforeCountdown)
    await page.screenshot({ path: '.test-data/portable-desktop-countdown.png' })
    expect(await paused(page)).toBe(true)
    // Cancelling must invalidate the scheduled start.
    await player
      .getByRole('button', { name: '開始待ちを中止', exact: true })
      .click()
    await expect(player.locator('.remote-countdown')).toHaveCount(0)
    await expect(player.getByRole('slider', { name: '再生位置' })).toBeVisible()
    expect(await desktopLayout()).toEqual(beforeCountdown)
    await page.waitForTimeout(2100)
    expect(await paused(page)).toBe(true)
    await player.getByRole('button', { name: '再生', exact: true }).click()
    await player
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    expect(await desktopLayout()).toEqual(beforeCountdown)
    await infoTrigger.click()
    await expect(player).toBeVisible()
    // Volume uses a gain stage; audio.volume remains 1, including during fades.
    const volume = info.getByRole('slider', { name: '音量', exact: true })
    await volume.press('Home')
    await expect(volume).toHaveValue('0')
    await expect(page.locator('.remote-shell')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await volume.press('ArrowRight')
    await expect(volume).toHaveValue('0.01')
    await expect(page.locator('.remote-shell')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await info.getByRole('button', { name: 'ミュート', exact: true }).click()
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).muted),
    ).toBe(true)
    await info
      .getByRole('button', { name: 'ミュート解除', exact: true })
      .click()
    await volume.press('End')
    await finishAudio(page)
    const currentTrack = info.getByRole('heading', { level: 3 })
    await expect(currentTrack).toHaveText('02 Second')
    await expect(next).toHaveText('次に再生：03 Final')
    await expect(info).toContainText('開始まであと')
    await expect.poll(() => paused(page)).toBe(false)
    // Pausing/resuming doesn't re-run the start timer.
    await panelButton('一時停止').click()
    await panelButton('再生').click()
    await expect(info).not.toContainText('開始まであと')
    await expect.poll(() => paused(page)).toBe(false)
    await panelButton('停止').click()
    settings = await desktopSettings()
    await settings
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .uncheck()
    await settings
      .getByRole('switch', { name: '曲間タイマー', exact: true })
      .uncheck()
    await settings
      .getByRole('combobox', { name: '再生モード' })
      .selectOption('repeat-track')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await selectAndStartInPanel('01 First')
    await expect(next).toHaveText('次に再生：01 First')
    await finishAudio(page)
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((a) => (a as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(5)
    expect(await paused(page)).toBe(false)
    await expect(currentTrack).toHaveText('01 First')
    settings = await desktopSettings()
    await settings
      .getByRole('combobox', { name: '再生モード' })
      .selectOption('continuous')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    // A reserved final track wins over continuous playback and then stops.
    await page
      .getByRole('button', { name: '03 Finalの操作', exact: true })
      .click()
    await page
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(next).toHaveText('最後に再生：03 Final')
    await expect(info.getByRole('button', { name: '予約を解除' })).toBeVisible()
    await finishAudio(page)
    await expect(currentTrack).toHaveText('03 Final')
    await expect(next).toHaveText('この曲で停止')
    await expect.poll(() => paused(page)).toBe(false)
    await finishAudio(page)
    await expect.poll(() => paused(page)).toBe(true)
    await expect(currentTrack).toHaveText('03 Final')
    // Album looping returns from the last track to the first one.
    settings = await desktopSettings()
    await settings
      .getByRole('combobox', { name: '再生モード' })
      .selectOption('repeat-album')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await selectAndStartInPanel('03 Final')
    await expect(next).toHaveText('次に再生：01 First')
    await finishAudio(page)
    await expect(currentTrack).toHaveText('01 First')
    // A fade measures wall time actually playing, rather than seek position.
    settings = await desktopSettings()
    await settings
      .getByRole('switch', { name: '指定時間でフェードアウト' })
      .check()
    await settings
      .getByRole('spinbutton', { name: 'フェードアウトまでの再生時間（秒）' })
      .fill('2')
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await selectAndStartInPanel('01 First')
    await expect(info).toContainText('フェードまで')
    await panelButton('一時停止').click()
    const frozen = await info.locator('.remote-play-status').innerText()
    await page.waitForTimeout(2200)
    expect(await info.locator('.remote-play-status').innerText()).toBe(frozen)
    await panelButton('再生').click()
    await expect(currentTrack).toHaveText('02 Second', { timeout: 7000 })
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).currentTime),
    ).toBeLessThan(2)
    // Fade cancellation restores the user's volume and clears the countdown.
    await selectAndStartInPanel('01 First')
    await expect(info).toContainText('フェードまで')
    settings = await desktopSettings()
    await settings
      .getByRole('switch', { name: '指定時間でフェードアウト' })
      .uncheck()
    await settings
      .getByRole('switch', { name: '曲名のクリックは選択だけ' })
      .uncheck()
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(info).not.toContainText('フェードまで')
    await page
      .getByRole('button', { name: '02 Second 端末から取り込み', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await info.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(currentTrack).toHaveText('03 Final')
    await panelButton('一時停止').focus()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(true)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await page.keyboard.press('Shift+Space')
    await expect.poll(() => paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).currentTime),
    ).toBe(0)
    await info.getByRole('button', { name: '速度を5%下げる' }).click()
    await page.screenshot({
      path: '.test-data/portable-local-controls-desktop.png',
    })
    await page.setViewportSize({ width: 430, height: 932 })
    await expect(info).toHaveCount(0)
    await (
      await openPlayer(page)
    )
      .getByRole('button', { name: '再生設定', exact: true })
      .click()
    await expect(
      page.getByRole('dialog', { name: '再生設定', exact: true }),
    ).toBeVisible()
    await page.screenshot({
      path: '.test-data/portable-local-settings-phone.png',
    })
    await page.getByRole('button', { name: '再生設定を閉じる' }).click()
    await closePlayer(page)
    await app.evaluate(({ session }) =>
      session
        .fromPartition('persist:portable-proof')
        .enableNetworkEmulation({ offline: true }),
    )
    await page.reload()
    expect(await paused(page)).toBe(true)
    await expect(await openPlayer(page)).toContainText('95%')
    settings = await localSettings(page)
    await expect(
      settings.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('repeat-album')
    await expect(
      settings.getByRole('switch', { name: '曲名のクリックは選択だけ' }),
    ).not.toBeChecked()
    await expect(
      settings.getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
      }),
    ).toHaveValue('2')
    await expect(
      settings.getByRole('switch', { name: '開始タイマー', exact: true }),
    ).not.toBeChecked()
    await expect(
      settings.getByRole('spinbutton', {
        name: 'フェードアウトまでの再生時間（秒）',
      }),
    ).toHaveValue('2')
    await expect(
      settings.getByRole('switch', { name: '指定時間でフェードアウト' }),
    ).not.toBeChecked()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

// Test streams contain generated QR frames, never the user's actual camera.
async function mockQRCamera(page: Page, value: string) {
  const image = await QRCode.toDataURL(value, { width: 640, margin: 4 })
  await page.evaluate(async (source) => {
    const image = new Image()
    image.src = source
    await image.decode()
    Reflect.set(globalThis, 'qrCameraTracks', [])
    Reflect.set(globalThis, 'qrCameraCalls', 0)
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        Reflect.set(
          globalThis,
          'qrCameraCalls',
          Reflect.get(globalThis, 'qrCameraCalls') + 1,
        )
        Reflect.set(globalThis, 'qrCameraConstraints', constraints)
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 640
        const context = canvas.getContext('2d')!
        const stream = canvas.captureStream(10)
        const track = stream.getVideoTracks()[0]
        const tracks = Reflect.get(
          globalThis,
          'qrCameraTracks',
        ) as MediaStreamTrack[]
        tracks.push(track)
        const draw = () => context.drawImage(image, 0, 0, 640, 640)
        draw()
        const interval = setInterval(draw, 100)
        const stop = track.stop.bind(track)
        track.stop = () => {
          clearInterval(interval)
          stop()
        }
        return stream
      },
    })
  }, image)
}
async function cameraStopped(page: Page) {
  return page.evaluate(() => {
    const tracks = Reflect.get(globalThis, 'qrCameraTracks') as
      MediaStreamTrack[] | undefined
    return (
      !!tracks?.length && tracks.every((track) => track.readyState === 'ended')
    )
  })
}
async function scanButton(page: Page) {
  return (await connectionPage(page)).getByRole('button', {
    name: 'QRコードを読み取る',
    exact: true,
  })
}

test('QR registration scans official and direct PC codes inside the app, rejects unrelated codes and stops capture', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-qr-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    let registrations = 0
    await page.route('**/api/portable/connect', async (route) => {
      registrations++
      await route.abort()
    })
    const connection = `https://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
    for (const value of [portableLaunchUrl(connection), connection]) {
      const button = await scanButton(page)
      await mockQRCamera(page, value)
      await button.click()
      await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
        connection,
      )
      await expect(
        page.getByRole('dialog', { name: 'QRコードを読み取る', exact: true }),
      ).toHaveCount(0)
      await expect(page.getByLabel('端末名', { exact: true })).toBeFocused()
      expect(await cameraStopped(page)).toBe(true)
      expect(page.url()).toBe(PORTABLE)
      expect(registrations).toBe(0)
      expect(
        await page.evaluate(
          () => Reflect.get(globalThis, 'qrCameraConstraints').audio,
        ),
      ).toBe(false)
      await page.getByLabel('初回登録用URL・接続用URL').fill('')
    }
    await mockQRCamera(
      page,
      `https://example.com/#pc=${encodeURIComponent(connection)}`,
    )
    await (await scanButton(page)).click()
    const scanner = page.getByRole('dialog', {
      name: 'QRコードを読み取る',
      exact: true,
    })
    await expect(scanner.getByRole('alert')).toContainText(
      '接続用QRコードではありません',
    )
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue('')
    expect(registrations).toBe(0)
    expect(await cameraStopped(page)).toBe(false)
    for (const width of [320, 430, 820]) {
      await page.setViewportSize({ width, height: 932 })
      expect(
        await scanner.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true)
      await expect(
        scanner.getByRole('button', { name: 'URLを入力する', exact: true }),
      ).toBeInViewport()
      await page.screenshot({
        path: `.test-data/portable-qr-scanner-${width}.png`,
      })
    }
    await page.keyboard.press('Escape')
    await expect(scanner).toHaveCount(0)
    expect(await cameraStopped(page)).toBe(true)
    await expect(await scanButton(page)).toBeFocused()
    expect(page.url()).toBe(PORTABLE)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('QR camera refusal, late permission and background suspension keep URL registration available', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-qr-errors-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    await page.evaluate(() => {
      Reflect.set(globalThis, 'qrCameraCalls', 0)
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          Reflect.set(
            globalThis,
            'qrCameraCalls',
            Reflect.get(globalThis, 'qrCameraCalls') + 1,
          )
          throw new DOMException('denied', 'NotAllowedError')
        },
      })
    })
    const button = await scanButton(page)
    await button.click()
    const scanner = page.getByRole('dialog', {
      name: 'QRコードを読み取る',
      exact: true,
    })
    await expect(scanner.getByRole('alert')).toContainText('カメラの許可を確認')
    expect(
      await page.evaluate(() => Reflect.get(globalThis, 'qrCameraCalls')),
    ).toBe(1)
    await scanner
      .getByRole('button', { name: 'もう一度試す', exact: true })
      .click()
    await expect
      .poll(() => page.evaluate(() => Reflect.get(globalThis, 'qrCameraCalls')))
      .toBe(2)
    await scanner
      .getByRole('button', { name: 'URLを入力する', exact: true })
      .click()
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toBeFocused()
    await expect(scanner).toHaveCount(0)
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: () =>
          new Promise<MediaStream>((resolve) =>
            Reflect.set(globalThis, 'qrResolvePermission', resolve),
          ),
      })
    })
    await button.click()
    await expect(scanner.getByRole('status')).toContainText(
      'カメラの開始を待っています',
    )
    await scanner
      .getByRole('button', { name: 'QR読み取りを閉じる', exact: true })
      .click()
    await page.evaluate(() => {
      const stream = document.createElement('canvas').captureStream()
      Reflect.set(globalThis, 'qrLateTrack', stream.getVideoTracks()[0])
      Reflect.get(globalThis, 'qrResolvePermission')(stream)
    })
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (Reflect.get(globalThis, 'qrLateTrack') as MediaStreamTrack)
              .readyState,
        ),
      )
      .toBe('ended')
    await expect(scanner).toHaveCount(0)
    // An active camera stops in the background and requires an explicit resume.
    await mockQRCamera(page, 'not a connection')
    await button.click()
    await expect(scanner.getByRole('alert')).toContainText(
      '接続用QRコードではありません',
    )
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await expect(scanner.getByRole('status')).toContainText(
      'カメラを停止しました',
    )
    expect(await cameraStopped(page)).toBe(true)
    expect(
      await page.evaluate(() => Reflect.get(globalThis, 'qrCameraCalls')),
    ).toBe(1)
    await scanner
      .getByRole('button', { name: 'カメラを再開', exact: true })
      .click()
    await expect
      .poll(() => page.evaluate(() => Reflect.get(globalThis, 'qrCameraCalls')))
      .toBe(2)
    await expect(scanner.getByRole('alert')).toContainText(
      '接続用QRコードではありません',
    )
    await scanner
      .getByRole('button', { name: 'URLを入力する', exact: true })
      .click()
    expect(await cameraStopped(page)).toBe(true)
    await page
      .getByLabel('初回登録用URL・接続用URL')
      .fill('https://192.168.11.3:52443/')
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

async function qrPhotoInput(page: Page) {
  return (await connectionPage(page)).locator('.portable-photo-qr input')
}

test('QR photos read PNG screenshots and rotated JPEG photos without camera access, preserve registration and reject invalid images', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-qr-photos-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    let registrations = 0
    await page.route('**/api/portable/connect', async (route) => {
      registrations++
      await route.abort()
    })
    await page.evaluate(() => {
      Reflect.set(globalThis, 'qrPhotoCameraCalls', 0)
      Reflect.set(globalThis, 'qrPhotoURLs', { created: 0, revoked: 0 })
      const create = URL.createObjectURL.bind(URL)
      const revoke = URL.revokeObjectURL.bind(URL)
      URL.createObjectURL = (blob) => {
        Reflect.get(globalThis, 'qrPhotoURLs').created++
        return create(blob)
      }
      URL.revokeObjectURL = (url) => {
        Reflect.get(globalThis, 'qrPhotoURLs').revoked++
        revoke(url)
      }
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          Reflect.set(
            globalThis,
            'qrPhotoCameraCalls',
            Reflect.get(globalThis, 'qrPhotoCameraCalls') + 1,
          )
          throw new DOMException(
            'Camera must not be requested',
            'NotAllowedError',
          )
        },
      })
    })
    const connection = `https://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
    const png = {
      name: 'PC-QR.png',
      mimeType: 'image/png',
      buffer: await QRCode.toBuffer(portableLaunchUrl(connection), {
        width: 520,
        margin: 4,
      }),
    }
    const jpeg = {
      name: 'PC-photo.jpg',
      mimeType: 'image/jpeg',
      buffer: await sharp({
        create: {
          width: 1600,
          height: 1200,
          channels: 3,
          background: '#f1f1f1',
        },
      })
        .composite([
          {
            input: await QRCode.toBuffer(connection, { width: 500, margin: 4 }),
            left: 550,
            top: 350,
          },
        ])
        .rotate(90)
        .jpeg({ quality: 95 })
        .toBuffer(),
    }
    await qrPhotoInput(page)
    await page.getByLabel('端末名', { exact: true }).fill('写真のiPhone')
    for (const file of [png, png, jpeg]) {
      const input = await qrPhotoInput(page)
      await page.getByLabel('初回登録用URL・接続用URL').fill('')
      await qrPhotoInput(page)
      const chosen = page.waitForEvent('filechooser')
      await page
        .getByRole('button', { name: '写真から読み取る', exact: true })
        .click()
      await (await chosen).setFiles(file)
      await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
        connection,
      )
      await expect(page.getByLabel('端末名', { exact: true })).toBeFocused()
      await expect(input).toHaveValue('')
      await expect(page.getByLabel('端末名', { exact: true })).toHaveValue(
        '写真のiPhone',
      )
      await expect
        .poll(() =>
          page.evaluate(() => {
            const count = Reflect.get(globalThis, 'qrPhotoURLs')
            return count.created === count.revoked
          }),
        )
        .toBe(true)
      expect(registrations).toBe(0)
      expect(page.url()).toBe(PORTABLE)
    }
    expect(
      await page.evaluate(() => Reflect.get(globalThis, 'qrPhotoCameraCalls')),
    ).toBe(0)
    const cases = [
      {
        file: {
          name: 'blank.png',
          mimeType: 'image/png',
          buffer: await sharp({
            create: { width: 80, height: 80, channels: 3, background: '#fff' },
          })
            .png()
            .toBuffer(),
        },
        message: 'QRコードが見つかりません',
      },
      {
        file: {
          name: 'other-QR.png',
          mimeType: 'image/png',
          buffer: await QRCode.toBuffer('https://example.com/'),
        },
        message: '接続用QRコード',
      },
      {
        file: {
          name: 'damaged.png',
          mimeType: 'image/png',
          buffer: Buffer.from('not an image'),
        },
        message: '画像を開けませんでした',
      },
    ]
    for (const { file, message } of cases) {
      await (await qrPhotoInput(page)).setInputFiles(file)
      await expect(
        page.locator('.portable-photo-qr').getByRole('alert'),
      ).toContainText(message)
      await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
        connection,
      )
      expect(registrations).toBe(0)
    }
    await page.setViewportSize({ width: 320, height: 932 })
    await page
      .getByRole('button', { name: '写真から読み取る', exact: true })
      .scrollIntoViewIfNeeded()
    expect(
      await connectionScreen(page).evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: '.test-data/portable-qr-photo-error-320.png',
    })
    const oversized = path.join(root, 'large-photo.png')
    await writeFile(oversized, Buffer.alloc(20 * 1024 * 1024 + 1))
    await (await qrPhotoInput(page)).setInputFiles(oversized)
    await expect(
      page.locator('.portable-photo-qr').getByRole('alert'),
    ).toContainText('20MiB以下')
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      connection,
    )
    await expect(
      page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
    ).toBeEnabled()
    expect(await counts(page)).toEqual({ tracks: 0, media: 0 })
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('choosing a QR photo stops capture and cancelling or closing discards late image results', async () => {
  const root = await mkdtemp(
    path.join(tmpdir(), 'dance-portable-qr-photo-cancel-'),
  )
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    const connection = `https://192.168.11.3:52443/#pair=${'b'.repeat(64)}`
    const file = {
      name: 'PC-QR.png',
      mimeType: 'image/png',
      buffer: await QRCode.toBuffer(connection, { width: 520 }),
    }
    await mockQRCamera(page, 'not a connection')
    await (await scanButton(page)).click()
    const scanner = page.getByRole('dialog', {
      name: 'QRコードを読み取る',
      exact: true,
    })
    await expect(scanner.getByRole('alert')).toContainText(
      '接続用QRコードではありません',
    )
    const chosen = page.waitForEvent('filechooser')
    await scanner
      .getByRole('button', { name: '写真から読み取る', exact: true })
      .click()
    expect(await cameraStopped(page)).toBe(true)
    await (await chosen).setFiles(file)
    await expect(scanner).toHaveCount(0)
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      connection,
    )
    await expect(page.getByLabel('端末名', { exact: true })).toBeFocused()
    expect(await cameraStopped(page)).toBe(true)
    await page.evaluate(() => {
      Reflect.set(
        globalThis,
        'qrOriginalImageDecode',
        HTMLImageElement.prototype.decode,
      )
      HTMLImageElement.prototype.decode = () =>
        new Promise<void>((resolve) =>
          Reflect.set(globalThis, 'qrPhotoFinishDecode', resolve),
        )
    })
    // The same simulated slow decoder exercises explicit cancel and page close.
    for (const close of [false, true]) {
      await page.getByLabel('初回登録用URL・接続用URL').fill('')
      await (await qrPhotoInput(page)).setInputFiles(file)
      await expect(
        page.getByRole('status').filter({ hasText: '写真を読み取り中' }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'PCへ接続・登録', exact: true }),
      ).toBeDisabled()
      if (close) await closeMenu(page)
      else
        await page
          .getByRole('button', { name: '読み取りを中止', exact: true })
          .click()
      await page.evaluate(() =>
        Reflect.get(globalThis, 'qrPhotoFinishDecode')(),
      )
      if (close) await expect(connectionScreen(page)).toHaveCount(0)
      await qrPhotoInput(page)
      await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue('')
      await expect(
        page.getByRole('button', { name: '写真から読み取る', exact: true }),
      ).toBeEnabled()
    }
    await page.evaluate(() => {
      HTMLImageElement.prototype.decode = Reflect.get(
        globalThis,
        'qrOriginalImageDecode',
      )
    })
    await (await qrPhotoInput(page)).setInputFiles(file)
    await expect(page.getByLabel('初回登録用URL・接続用URL')).toHaveValue(
      connection,
    )
    expect(page.url()).toBe(PORTABLE)
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable preview imports a CD catalog and cover without pairing to the PC', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-preview-cd-catalog-'))
  const app = await launch(path.join(root, 'profile'))
  try {
    await app.evaluate(({ nativeImage }) => {
      const original = globalThis.fetch
      const image = nativeImage
        .createFromBitmap(Buffer.from([30, 80, 140, 255]), {
          width: 1,
          height: 1,
        })
        .toPNG()
      globalThis.fetch = async (input, options) => {
        if (String(input) === 'https://musicmarket.jp/Jacket/1633.jpg')
          return new Response(new Uint8Array(image), {
            headers: { 'Content-Type': 'image/png' },
          })
        if (String(input) === 'https://musicmarket.jp/www_imp_CD/D1633.htm')
          return new Response(
            '<img src="../Jacket/1633.jpg"><table><tr><td>1</td><td>First</td><td>タンゴ</td><td>31</td><td>0:30</td></tr></table>',
            { headers: { 'Content-Type': 'text/html' } },
          )
        return original(input, options)
      }
    })
    const pc = await app.firstWindow()
    await pc.getByRole('button', { name: '設定', exact: true }).click()
    await pc
      .getByRole('button', { name: 'Portable版のテスト画面', exact: true })
      .click()
    const [preview] = await Promise.all([
      app.waitForEvent('window'),
      pc.getByRole('button', { name: '空のテスト画面を開く' }).click(),
    ])
    await expect(networkStatus(preview)).toContainText('PC未接続')
    await importAudioFiles(preview, [
      { name: 'First.wav', mimeType: 'audio/wav', buffer: silence() },
    ])
    await closeMenu(preview)
    await preview.getByRole('button', { name: '端末から取り込み 1曲' }).click()
    await (
      await albumMenu(preview, '端末から取り込み')
    )
      .getByRole('button', { name: 'まとめて編集', exact: true })
      .click()
    await preview
      .getByRole('button', { name: '種目・BPM', exact: true })
      .click()
    await preview
      .getByRole('menuitem', { name: 'CD情報から種目・BPMを取得' })
      .click()
    const catalog = preview.getByRole('dialog', {
      name: 'CD情報から種目・BPMを取得',
    })
    const reference = catalog.getByLabel('フオノのCD品番・曲目ページURL')
    await reference.fill('D1633')
    await catalog.getByRole('button', { name: '曲目と照合' }).click()
    await expect(
      catalog.getByRole('img', { name: 'CDのジャケット画像' }),
    ).toHaveJSProperty('naturalWidth', 1)
    await catalog
      .getByRole('button', { name: 'このジャケット画像を登録' })
      .click()
    await catalog.getByRole('radio', { name: '小節/分 MPM' }).check()
    await expect(catalog.getByText('保存するBPM 124')).toBeVisible()
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)
    await expect(
      preview.locator('.remote-album-heading .remote-cover img'),
    ).toHaveJSProperty('naturalWidth', 1)
    await (
      await trackMenu(preview, 'First')
    )
      .getByRole('button', { name: '曲の情報を編集', exact: true })
      .click()
    const editor = preview.getByRole('dialog', { name: '曲の情報を編集' })
    await expect(editor.getByRole('spinbutton', { name: 'BPM' })).toHaveValue(
      '124',
    )
    await expect(
      editor.getByRole('button', { name: 'タンゴ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')

    const api = new URL('/api/portable/cd-catalog?ref=D1633', preview.url())
    expect((await fetch(api)).status).toBe(403)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('Portable album batch editor saves selected tracks and title suggestions', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-portable-style-batch-'))
  const host = await server()
  const app = await launch(path.join(root, 'profile'))
  try {
    const page = await portable(app)
    const longTitle = 'Third_Waltz-RecuerdosdeAlhambra'
    await page.setViewportSize({ width: 390, height: 844 })
    await importAudioFiles(
      page,
      [
        'First',
        'Second',
        longTitle,
        '04_J',
        '05_Jaaaa',
        '17_ChaChaCha-BonitoYSabroso',
        '22_PasoDoble-EspañaCani',
        '23_Salsa-IWillSurvive',
        'Walking Alone - SW 29',
      ].map((name, index) => {
        const buffer = silence()
        buffer[100] = index
        return { name: `${name}.wav`, mimeType: 'audio/wav', buffer }
      }),
    )
    await closeMenu(page)
    await page
      .getByRole('button', { name: '端末から取り込み 9曲', exact: true })
      .click()
    const edit = async (title: string) => {
      await (
        await trackMenu(page, title)
      )
        .getByRole('button', { name: '曲の情報を編集', exact: true })
        .click()
      return page.getByRole('dialog', { name: '曲の情報を編集', exact: true })
    }
    const editor = await edit('First')
    await editor.getByRole('button', { name: 'タンゴ', exact: true }).click()
    await editor.getByLabel('その他のタグ', { exact: true }).fill('デモ')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).not.toBeVisible()

    const openBatch = async () => {
      const menu = await albumMenu(page, '端末から取り込み')
      await menu
        .getByRole('button', { name: 'まとめて編集', exact: true })
        .click()
    }
    for (const viewport of [
      { width: 1180, height: 820 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(
        page.getByRole('button', { name: 'まとめて編集', exact: true }),
      ).toHaveCount(0)
      await openBatch()
      const batchDialog = page.getByRole('dialog', {
        name: 'まとめて編集',
        exact: true,
      })
      await expect(batchDialog).toBeVisible()
      await batchDialog
        .getByRole('button', { name: 'キャンセル', exact: true })
        .click()
    }
    await openBatch()
    const dialog = page.getByRole('dialog', {
      name: 'まとめて編集',
      exact: true,
    })
    const longTitleCheckbox = dialog.getByRole('checkbox', {
      name: `${longTitle}を選択`,
      exact: true,
    })
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(longTitleCheckbox).toHaveCSS('width', '18px')
      await expect(longTitleCheckbox).toHaveCSS('height', '18px')
      const title = (await dialog
        .getByText(longTitle, { exact: true })
        .boundingBox())!
      const checkbox = (await longTitleCheckbox.boundingBox())!
      expect(title.x).toBeGreaterThan(checkbox.x + checkbox.width)
      expect(title.width).toBeGreaterThan(160)
      expect(title.height).toBeLessThan(64)
    }
    const tools = dialog.getByRole('button', { name: '種目・BPM', exact: true })
    const openTool = async (name: string) => {
      await tools.click()
      const item = dialog.getByRole('menuitem', { name, exact: true })
      await expect(item).toBeInViewport({ ratio: 1 })
      await item.click()
    }
    await expect(dialog.getByRole('status')).toHaveText('0曲を選択中')
    await expect(
      dialog.getByRole('button', { name: '選択を解除' }),
    ).toHaveCount(0)
    const next = dialog.getByRole('button', { name: '種目を選ぶ', exact: true })
    await expect(next).toBeDisabled()
    await expect(
      dialog.getByRole('button', { name: 'チャチャチャ', exact: true }),
    ).toHaveCount(0)
    await dialog
      .getByRole('checkbox', { name: 'Firstを選択', exact: true })
      .check()
    const search = dialog.getByRole('searchbox', { name: '曲名で絞り込む' })
    await search.fill('ＴＨＩＲＤ')
    await expect(dialog.getByRole('checkbox')).toHaveCount(1)
    const selectVisible = dialog.getByRole('button', {
      name: '結果を選択',
    })
    expect((await selectVisible.boundingBox())?.y).toBe(
      (await tools.boundingBox())?.y,
    )
    await selectVisible.click()
    await expect(dialog.getByRole('status')).toHaveText('2曲を選択中')
    await expect(selectVisible).toHaveCSS('height', '44px')
    await dialog.getByRole('button', { name: '選択を解除' }).click()
    await expect(dialog.getByRole('status')).toHaveText('0曲を選択中')
    await dialog.getByRole('button', { name: '検索をクリア' }).click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(dialog.getByRole('checkbox')).toHaveCount(9)
    await dialog
      .getByRole('checkbox', { name: 'Firstを選択', exact: true })
      .check()
    await search.fill('ＴＨＩＲＤ')
    await selectVisible.click()
    await next.click()
    await dialog.getByRole('button', { name: '曲に戻る', exact: true }).click()
    await expect(search).toHaveValue('ＴＨＩＲＤ')
    await expect(dialog.getByRole('status')).toHaveText('2曲を選択中')
    await expect(longTitleCheckbox).toBeChecked()
    await next.click()
    await dialog
      .getByRole('button', { name: 'チャチャチャ', exact: true })
      .click()
    await expect(
      dialog.getByRole('region', { name: '登録内容' }),
    ).toContainText('タンゴ → チャチャチャ')
    await dialog
      .getByRole('button', { name: '種目を上書きして保存', exact: true })
      .click()
    await expect(dialog).not.toBeVisible()

    const saved = await edit('First')
    await expect(
      saved.getByRole('button', { name: 'チャチャチャ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      saved.getByRole('button', { name: 'タンゴ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
    await expect(saved.getByLabel('その他のタグ', { exact: true })).toHaveValue(
      'デモ',
    )
    await saved.getByRole('button', { name: 'キャンセル', exact: true }).click()
    const skipped = await edit('Second')
    await expect(
      skipped.getByRole('button', { name: 'チャチャチャ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
    await skipped
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    const third = await edit(longTitle)
    await expect(
      third.getByRole('button', { name: 'チャチャチャ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await third.getByRole('button', { name: 'キャンセル', exact: true }).click()

    await openBatch()
    await openTool('曲名から種目・MPMを推測')
    const candidate = (title: string) =>
      dialog.getByRole('combobox', { name: `${title}の種目`, exact: true })
    await expect(candidate('First')).toHaveCount(0)
    await expect(candidate('04_J')).toHaveValue('ジャイブ')
    await expect(candidate('05_Jaaaa')).toHaveValue('')
    await expect(candidate('05_Jaaaa')).toHaveAttribute('data-unassigned', '')
    await expect(candidate('04_J')).not.toHaveAttribute('data-unassigned')
    await expect(candidate('17_ChaChaCha-BonitoYSabroso')).toHaveValue(
      'チャチャチャ',
    )
    await expect(candidate('22_PasoDoble-EspañaCani')).toHaveValue('パソドブレ')
    await expect(candidate('23_Salsa-IWillSurvive')).toHaveValue('マンボ')
    const waltz = candidate('Walking Alone - SW 29')
    await expect(waltz).toHaveValue('ワルツ')
    await waltz.selectOption('タンゴ')
    await expect(dialog.getByText('29 MPM（87 BPM）')).toHaveCount(0)
    await waltz.selectOption('ワルツ')
    await expect(dialog.getByText('29 MPM（87 BPM）')).toBeVisible()
    const previewAudio = dialog.locator('audio')
    await dialog.getByRole('button', { name: '05_Jaaaaを試聴' }).click()
    await expect
      .poll(() =>
        previewAudio.evaluate((audio: HTMLAudioElement) => audio.currentTime),
      )
      .toBeGreaterThan(0)
    await expect(previewAudio).toHaveAttribute('src', /^blob:/)
    const firstPreview = await previewAudio.getAttribute('src')
    await dialog.getByRole('button', { name: '04_Jを試聴' }).click()
    await expect(previewAudio).not.toHaveAttribute('src', firstPreview!)
    await expect(previewAudio).toHaveJSProperty('paused', false)
    await expect(page.locator('body > audio')).toHaveJSProperty('paused', true)
    await candidate('17_ChaChaCha-BonitoYSabroso').selectOption('タンゴ')
    await dialog
      .getByRole('button', { name: '候補を保存', exact: true })
      .click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('audio')).toHaveCount(1)
    const waltzDetails = await edit('Walking Alone - SW 29')
    await expect(
      waltzDetails.getByRole('spinbutton', { name: 'BPM' }),
    ).toHaveValue('87')
    await waltzDetails
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    for (const [title, style, assigned] of [
      ['04_J', 'ジャイブ', 'true'],
      ['05_Jaaaa', 'ジャイブ', 'false'],
      ['17_ChaChaCha-BonitoYSabroso', 'タンゴ', 'true'],
      ['22_PasoDoble-EspañaCani', 'パソドブレ', 'true'],
      ['23_Salsa-IWillSurvive', 'マンボ', 'true'],
    ]) {
      const details = await edit(title)
      await expect(
        details.getByRole('button', { name: style, exact: true }),
      ).toHaveAttribute('aria-pressed', assigned)
      await details
        .getByRole('button', { name: 'キャンセル', exact: true })
        .click()
    }
    await openBatch()
    await openTool('CD情報から種目・BPMを取得')
    const catalog = page.getByRole('dialog', {
      name: 'CD情報から種目・BPMを取得',
    })
    const tempoUnit = catalog.getByRole('group', {
      name: '単位の記載がないテンポ',
    })
    const referenceTempo = tempoUnit.getByRole('radio', {
      name: '参考値 表示のみ',
    })
    const measuresPerMinute = tempoUnit.getByRole('radio', {
      name: '小節/分 MPM',
    })
    const beatsPerMinute = tempoUnit.getByRole('radio', { name: '拍/分 BPM' })
    const catalogFile = {
      name: 'catalog.htm',
      mimeType: 'text/html',
      buffer: Buffer.from(
        '<table><tr><td>5</td><td>Jaaaa</td><td>タンゴ</td><td>31</td><td>0:30</td></tr></table>',
      ),
    }
    const chooseCatalogFile = () =>
      catalog
        .getByLabel('フオノの曲目表を読み込む（HTML）')
        .setInputFiles(catalogFile)
    await chooseCatalogFile()
    await expect(catalog.getByRole('status')).toContainText('1曲を保存予定')
    await expect(referenceTempo).toBeChecked()
    const unitButtons = await Promise.all(
      [referenceTempo, measuresPerMinute, beatsPerMinute].map((radio) =>
        radio.boundingBox(),
      ),
    )
    for (const button of unitButtons) {
      expect(button!.y).toBe(unitButtons[0]!.y)
      expect(button!.height).toBeGreaterThanOrEqual(44)
      expect(button!.x + button!.width).toBeLessThanOrEqual(320)
    }
    await expect(
      catalog.getByText('保存するBPM', { exact: false }),
    ).toHaveCount(0)
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)

    await openBatch()
    await openTool('CD情報から種目・BPMを取得')
    await chooseCatalogFile()
    await expect(
      catalog.getByRole('button', { name: 'CD情報を保存' }),
    ).toBeDisabled()
    await beatsPerMinute.check()
    await expect(catalog.getByText('保存するBPM 31')).toBeVisible()
    await measuresPerMinute.check()
    await expect(catalog.getByText('保存するBPM 124')).toBeVisible()
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)

    await app.evaluate(({ nativeImage }) => {
      const original = globalThis.fetch
      const image = nativeImage
        .createFromBitmap(Buffer.from([30, 80, 140, 255]), {
          width: 1,
          height: 1,
        })
        .toPNG()
      globalThis.fetch = async (input, options) => {
        if (String(input) === 'https://musicmarket.jp/Jacket-b/BED-3.jpg')
          return new Response(new Uint8Array(image), {
            headers: { 'Content-Type': 'image/png' },
          })
        if (String(input) !== 'https://musicmarket.jp/www_imp_CD/DBED-3.htm')
          return original(input, options)
        return new Response(
          '<img src="../Jacket-b/BED-3.jpg"><table><tr><td>5</td><td>Jaaaa</td><td>タンゴ</td><td>32</td><td>0:30</td></tr></table>',
          { headers: { 'Content-Type': 'text/html' } },
        )
      }
    })
    const pc = await app.firstWindow()
    await expect(
      pc.getByRole('button', { name: '端末接続', exact: true }),
    ).toBeEnabled()
    const url = await pc.evaluate(async () => {
      await window.libraryApi.startRemote()
      return (await window.libraryApi.setPortableRemoteEnabled(true))
        .portableConnections[0].url
    })
    const link = pcInvitation(url)
    link.hostname = '127.0.0.1'
    await connectionPage(page)
    await page.getByLabel('初回登録用URL・接続用URL').fill(link.href)
    await page
      .getByRole('button', { name: 'PCへ接続・登録', exact: true })
      .click()
    await expect(networkStatus(page)).toContainText('PC接続中')
    await closeMenu(page)
    await openBatch()
    await openTool('CD情報から種目・BPMを取得')
    await catalog.getByLabel('フオノのCD品番・曲目ページURL').fill('BED-3')
    await catalog.getByRole('button', { name: '曲目と照合' }).click()
    await expect(
      catalog.getByRole('img', { name: 'CDのジャケット画像' }),
    ).toHaveJSProperty('naturalWidth', 1)
    await catalog
      .getByRole('button', { name: 'このジャケット画像を登録' })
      .click()
    await expect(
      catalog.getByRole('button', { name: 'ジャケット画像を登録済み' }),
    ).toBeDisabled()
    await measuresPerMinute.check()
    await expect(catalog.getByText('CDのBPM 128')).toBeVisible()
    await catalog
      .getByRole('checkbox', { name: '登録済みのBPMも更新する' })
      .check()
    await expect(catalog.getByText('保存するBPM 128')).toBeVisible()
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)
    await expect(
      page.locator('.remote-album-heading .remote-cover img'),
    ).toHaveJSProperty('naturalWidth', 1)
    const added = await edit('05_Jaaaa')
    await expect(added.getByRole('spinbutton', { name: 'BPM' })).toHaveValue(
      '128',
    )
    await expect(
      added.getByRole('button', { name: 'タンゴ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await app.close()
    await stopServer(host)
    await rm(root, { recursive: true, force: true })
  }
})

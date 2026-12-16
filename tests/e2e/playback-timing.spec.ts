import {
  test,
  expect,
  _electron as electron,
  type Page,
} from '@playwright/test'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  unlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { openNativePlayerInfo } from '../helpers/player-info'
const require = createRequire(import.meta.url)

function tone() {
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
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-timing-ui-'))
  const profile = path.join(root, 'profile')
  const source = path.join(root, 'source')
  await mkdir(profile)
  for (const album of ['Waltz', 'Rumba']) {
    await mkdir(path.join(source, album), { recursive: true })
    for (const name of ['01 First.wav', '02 Second.wav'])
      await writeFile(path.join(source, album, name), tone())
  }
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      volume: 0,
      speed: 110,
      playbackMode: 'single',
      width: 1280,
      height: 860,
    }),
  )
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  const app = await launch()
  const page = await app.firstWindow()
  await expect(
    page.getByRole('heading', { name: 'CD棚を、ここから。' }),
  ).toBeVisible()
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [folder],
    })) as typeof dialog.showOpenDialog
  }, source)
  await page.getByRole('button', { name: '音源を追加', exact: true }).click()
  await page
    .getByRole('dialog', { name: '音源を取り込む', exact: true })
    .getByRole('button', { name: '取り込む', exact: true })
    .click()
  await expect(page.locator('.album-card')).toHaveCount(2)
  const library = (await page.evaluate(() => window.libraryApi.initialize()))
    .library!
  await openNativePlayerInfo(page)
  return { root, profile, app, page, library, launch }
}
async function timing(page: Page, initial: number, gap: number) {
  await page
    .getByRole('button', { name: '再生設定を開く', exact: true })
    .click()
  const dialog = page.getByRole('dialog', {
    name: '再生設定',
    exact: true,
  })
  await dialog
    .getByRole('switch', { name: '開始タイマー', exact: true })
    .setChecked(true)
  await dialog
    .getByRole('switch', { name: '曲間タイマー', exact: true })
    .setChecked(true)
  await dialog
    .getByRole('spinbutton', {
      name: '再生開始までの待ち時間（秒）',
      exact: true,
    })
    .fill(String(initial))
  await dialog
    .getByRole('spinbutton', { name: '曲間の待ち時間（秒）', exact: true })
    .fill(String(gap))
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}
function countdown(page: Page) {
  return page.getByRole('region', {
    name: '再生開始までのカウントダウン',
    exact: true,
  })
}
async function paused(page: Page) {
  return page
    .locator('audio')
    .evaluate((audio) => (audio as HTMLAudioElement).paused)
}
async function finish(page: Page) {
  const audio = page.locator('audio')
  await expect
    .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).readyState))
    .toBeGreaterThanOrEqual(2)
  await expect.poll(() => paused(page)).toBe(false)
  await audio.evaluate(
    (a) =>
      new Promise<void>((resolve) => {
        const audio = a as HTMLAudioElement
        audio.addEventListener('ended', () => resolve(), { once: true })
        audio.currentTime = audio.duration - 0.1
      }),
  )
}
async function menu(page: Page, action: string) {
  await page
    .getByRole('button', { name: '02 Secondのその他の操作', exact: true })
    .click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

test('initial timer counts down before playing, supports immediate start, stop and resume, validates settings and persists only settings on restart', async () => {
  const context = await setup()
  let app = context.app
  try {
    let page = context.page
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 920, height: 640 })
    await page
      .locator('.sidebar')
      .getByRole('button', { name: '設定', exact: true })
      .click()
    const settings = page.getByRole('dialog', { name: '設定', exact: true })
    const playbackShortcut = settings.getByRole('button', {
      name: '再生設定',
      exact: true,
    })
    await playbackShortcut.click()
    const dialog = page.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole('heading', { name: '再生設定' }),
    ).toBeFocused()
    const gapInput = dialog.getByRole('spinbutton', {
      name: '曲間の待ち時間（秒）',
      exact: true,
    })
    await gapInput.fill('3')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(playbackShortcut).toBeFocused()
    await playbackShortcut.click()
    await expect(gapInput).toHaveValue('3')
    for (const viewport of [
      { width: 1280, height: 860 },
      { width: 920, height: 640 },
    ]) {
      await page.setViewportSize(viewport)
      expect(
        await dialog.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          const controls = [...element.querySelectorAll('input, button')].map(
            (control) => control.getBoundingClientRect(),
          )
          return (
            element.scrollHeight <= element.clientHeight + 1 &&
            element.scrollWidth <= element.clientWidth + 1 &&
            bounds.top >= 0 &&
            bounds.left >= 0 &&
            bounds.bottom <= innerHeight &&
            bounds.right <= innerWidth &&
            controls.every(
              (control) =>
                control.top >= bounds.top &&
                control.bottom <= bounds.bottom &&
                control.left >= bounds.left &&
                control.right <= bounds.right,
            )
          )
        }),
      ).toBe(true)
      const cards = await dialog
        .locator('.playback-settings-grid > section')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const bounds = element.getBoundingClientRect()
            return { left: bounds.left, top: bounds.top, bottom: bounds.bottom }
          }),
        )
      expect(cards).toHaveLength(4)
      expect(cards[0].top).toBe(cards[1].top)
      expect(cards[0].left).toBeLessThan(cards[1].left)
      expect(cards[2].top).toBe(cards[3].top)
      expect(cards[2].top).toBeGreaterThan(cards[0].bottom)
      await expect(
        dialog.getByRole('switch', { name: '音程をキープ', exact: true }),
      ).toBeInViewport({ ratio: 1 })
      await page.screenshot({
        path: `test-results/playback-settings-wide-${viewport.width}.png`,
        fullPage: true,
      })
    }
    await dialog
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .setChecked(true)
    await dialog
      .getByRole('switch', { name: '曲間タイマー', exact: true })
      .setChecked(true)
    const input = dialog.getByRole('spinbutton', {
      name: '再生開始までの待ち時間（秒）',
      exact: true,
    })
    const close = dialog.getByRole('button', {
      name: '再生設定を閉じる',
      exact: true,
    })
    for (const invalid of ['', '-1', '121', '1.5']) {
      await input.fill(invalid)
      await close.click()
      await expect(dialog).toBeVisible()
    }
    await input.fill('2')
    await gapInput.fill('1')
    await page.screenshot({
      path: 'test-results/playback-timing-settings.png',
      fullPage: true,
    })
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(playbackShortcut).toBeFocused()
    await settings.getByRole('button', { name: '設定を閉じる' }).click()
    await page
      .getByRole('button', { name: '再生詳細を閉じる', exact: true })
      .click()
    const footer = page.getByRole('contentinfo', { name: '音楽プレーヤー' })
    const footerSettings = footer.getByRole('button', {
      name: '再生バーから再生設定を開く',
      exact: true,
    })
    await expect(footerSettings).toBeInViewport({ ratio: 1 })
    await expect(footerSettings).toHaveText('')
    const footerMode = footer.getByRole('combobox', {
      name: '再生バーのモード',
    })
    await expect(footerMode).toBeEnabled()
    const seekBounds = (await footer.locator('.seek').boundingBox())!
    const modeBounds = (await footer
      .locator('.player-mode-select')
      .boundingBox())!
    const settingsBounds = (await footerSettings.boundingBox())!
    expect(modeBounds.x - seekBounds.x - seekBounds.width).toBeCloseTo(12, 0)
    expect(settingsBounds.x - modeBounds.x - modeBounds.width).toBeCloseTo(6, 0)
    await footerSettings.click()
    await expect(dialog).toBeVisible()
    await expect(input).toHaveValue('2')
    await expect(
      dialog.getByRole('button', { name: 'キャンセル', exact: true }),
    ).toHaveCount(0)
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(footerSettings).toBeFocused()
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    const footerHeight = (await footer.boundingBox())!.height
    expect(footerHeight).toBeLessThan(115)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toContainText('01 First / Waltz')
    expect((await footer.boundingBox())!.height).toBeCloseTo(footerHeight, 0)
    expect(await paused(page)).toBe(true)
    await expect(countdown(page).getByRole('timer')).toHaveText('2')
    await page.screenshot({
      path: 'test-results/playback-countdown.png',
      fullPage: true,
    })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect(
      await page
        .locator('.player')
        .evaluate(
          (element) =>
            element.getBoundingClientRect().bottom <= innerHeight + 1,
        ),
    ).toBe(true)
    await expect(countdown(page).getByRole('timer')).toHaveText('1')
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect(countdown(page)).toBeVisible()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await page
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect(countdown(page)).toContainText('02 Second')
    await countdown(page)
      .getByRole('button', { name: '開始待ちを中止', exact: true })
      .click()
    await page.waitForTimeout(2200)
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).currentTime),
    ).toBe(0)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect(countdown(page)).toBeVisible()
    await page
      .getByRole('button', { name: '開始待ちを中止', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(
              path.join(context.profile, 'preferences.json'),
              'utf8',
            ),
          ).startDelay,
      )
      .toBe(2)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect(countdown(page)).toBeVisible()
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await openNativePlayerInfo(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page.waitForTimeout(2200)
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    const restored = page.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(
      restored.getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('2')
    await expect(
      restored.getByRole('spinbutton', {
        name: '曲間の待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('1')
    await restored
      .getByRole('button', { name: '待ち時間を0秒に戻す', exact: true })
      .click()
    await restored.getByRole('button', { name: '閉じる', exact: true }).click()
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(context.root, { recursive: true, force: true })
  }
})

test('gaps apply to album, loop and playlist transitions and final reservations still stop after one play', async () => {
  const { root, app, page, library } = await setup()
  try {
    const next = page.locator('.player-info .playback-next')
    await expect(next).toHaveCount(0)
    await timing(page, 0, 1)
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    const mode = page.getByRole('combobox', { name: '再生モード', exact: true })
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(next).toHaveText('この曲で停止')
    await mode.selectOption('continuous')
    await expect(next).toHaveText('次に再生：02 Second')
    await finish(page)
    await expect(countdown(page)).toContainText('02 Second / Waltz')
    await expect(next).toHaveText('この曲で停止')
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).playbackRate),
    ).toBe(1.1)
    await mode.selectOption('repeat-track')
    await expect(next).toHaveText('次に再生：02 Second')
    await finish(page)
    await expect(countdown(page)).toContainText('02 Second')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await mode.selectOption('repeat-album')
    await expect(next).toHaveText('次に再生：01 First')
    await finish(page)
    await expect(countdown(page)).toContainText('01 First')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await menu(page, '02 Secondの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(next).toHaveText('最後に再生：02 Second')
    await finish(page)
    await expect(countdown(page)).toContainText('02 Second')
    await expect(next).toHaveText('この曲で停止')
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('最後の曲・再生開始待ち')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await finish(page)
    await page.waitForTimeout(1200)
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    await page.evaluate(async () => {
      const saved = (await window.libraryApi.initialize()).library!
      await window.libraryApi.savePlaylist(null, {
        name: 'Demo set',
        entries: saved.albums.map((a) => ({
          id: crypto.randomUUID(),
          trackId: a.tracks[0].id,
        })),
      })
    })
    await page.getByRole('button', { name: 'CD棚に戻る', exact: true }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await timing(page, 2, 1)
    await page.getByRole('button', { name: /^プレイリスト/ }).click()
    await page.getByRole('button', { name: 'Demo set', exact: true }).click()
    await page
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await expect(next).toHaveText('次に再生：01 First')
    await expect(countdown(page).getByRole('timer')).toHaveText('2')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await finish(page)
    await expect(countdown(page).getByRole('timer')).toHaveText('1')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${library.albums[1].tracks[0].id}`,
    )
    await finish(page)
    await expect(countdown(page)).toHaveCount(0)
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('waiting survives harmless edits but cancels on deletion, missing audio and reload, and changing tracks never starts the old target', async () => {
  const { root, app, page, library } = await setup()
  try {
    await timing(page, 3, 1)
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    const album = library.albums.find((a) => a.title === 'Waltz')!
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await page
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect(countdown(page)).toContainText('02 Second')
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await page.waitForTimeout(3200)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${album.tracks[1].id}`,
    )
    await timing(page, 120, 1)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await page.getByRole('button', { name: 'CD棚に戻る', exact: true }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(countdown(page)).toContainText('01 First / Waltz')
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await unlink(path.join(library.root, album.tracks[0].filePath))
    await page.getByRole('button', { name: 'CD棚に戻る', exact: true }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(countdown(page)).toHaveCount(0)
    expect(await paused(page)).toBe(true)
    await expect(page.getByRole('alert')).toContainText(
      '開始待ちを中止しました',
    )
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await menu(page, '02 Secondを削除')
    await page
      .getByRole('dialog', { name: '曲を削除しますか？', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page.getByRole('button', { name: 'CD棚に戻る', exact: true }).click()
    await page.getByRole('button', { name: 'Rumba', exact: true }).click()
    await timing(page, 2, 0)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toBeVisible()
    await page.reload()
    await openNativePlayerInfo(page)
    await expect(
      page.getByRole('heading', { name: 'Rumba', exact: true }),
    ).toBeVisible()
    await page.waitForTimeout(2200)
    await expect(countdown(page)).toHaveCount(0)
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
    expect(await paused(page)).toBe(true)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('independent timer switches retain seconds and persist, and countdowns never move the player, right controls or library at either window size', async () => {
  const context = await setup()
  let app = context.app
  let page = context.page
  try {
    const switches = async (initial: boolean, gap: boolean) => {
      await page
        .getByRole('button', { name: '再生設定を開く', exact: true })
        .click()
      const dialog = page.getByRole('dialog', {
        name: '再生設定',
        exact: true,
      })
      await dialog
        .getByRole('switch', { name: '開始タイマー', exact: true })
        .setChecked(initial)
      await dialog
        .getByRole('switch', { name: '曲間タイマー', exact: true })
        .setChecked(gap)
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
    }
    const geometry = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [
            '.main-content',
            '.player',
            '.now-playing',
            '.transport',
            '.player-adjustments',
            '.volume-controls',
          ].map((selector) => {
            const r = document.querySelector(selector)!.getBoundingClientRect()
            return [
              selector,
              { top: r.top, left: r.left, height: r.height, width: r.width },
            ]
          }),
        ),
      )
    await timing(page, 2, 1)
    await switches(false, false)
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    let dialog = page.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(
      dialog.getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('2')
    await expect(
      dialog.getByRole('spinbutton', {
        name: '曲間の待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('1')
    await expect(
      dialog.getByRole('switch', { name: '開始タイマー', exact: true }),
    ).not.toBeChecked()
    await expect(
      dialog.getByRole('switch', { name: '曲間タイマー', exact: true }),
    ).not.toBeChecked()
    await page.setViewportSize({ width: 920, height: 640 })
    await page.screenshot({
      path: 'test-results/timing-switches.png',
      fullPage: true,
    })
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.libraryApi.initialize()))
            .preferences.startDelayEnabled,
      )
      .toBe(false)
    await page.reload()
    await openNativePlayerInfo(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    const mode = page.getByRole('combobox', { name: '再生モード', exact: true })
    await mode.selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await finish(page)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second')
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await switches(true, false)
    for (const viewport of [
      { width: 920, height: 640 },
      { width: 1280, height: 860 },
    ]) {
      await page.setViewportSize(viewport)
      const before = await geometry()
      await page
        .getByRole('button', { name: '01 Firstを再生', exact: true })
        .click()
      await expect(countdown(page)).toContainText('01 First / Waltz')
      expect(await geometry()).toEqual(before)
      const banner = await countdown(page).boundingBox()
      const footer = await page.locator('.player').boundingBox()
      const settingsButton = await page
        .getByRole('button', {
          name: '再生バーから再生設定を開く',
          exact: true,
        })
        .boundingBox()
      expect(banner!.x + banner!.width).toBeLessThan(settingsButton!.x)
      const buttons = await countdown(page)
        .locator('.countdown-actions button')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const r = element.getBoundingClientRect()
            return {
              width: r.width,
              height: r.height,
              top: r.top,
              bottom: r.bottom,
            }
          }),
        )
      expect(buttons).toHaveLength(2)
      expect(buttons[0].width).toBe(buttons[1].width)
      expect(buttons[0].height).toBe(30)
      expect(buttons[1].height).toBe(30)
      expect(buttons[0].top).toBe(buttons[1].top)
      expect(buttons[0].bottom).toBeLessThan(banner!.y + banner!.height - 2)
      const info = page.getByRole('complementary', { name: '曲の情報' })
      const panelSettings = info.getByRole('button', {
        name: '再生設定を開く',
        exact: true,
      })
      await expect(panelSettings).toBeInViewport({ ratio: 1 })
      const [timeline, seek, gear] = await Promise.all([
        info.locator('.seek').boundingBox(),
        info.getByRole('slider', { name: 'パネルの再生位置' }).boundingBox(),
        panelSettings.boundingBox(),
      ])
      expect(timeline!.x + timeline!.width).toBeLessThan(gear!.x)
      expect(seek!.y + seek!.height / 2).toBeCloseTo(
        gear!.y + gear!.height / 2,
        0,
      )
      expect(seek!.width).toBeGreaterThan(100)
      expect(banner!.y).toBeGreaterThanOrEqual(footer!.y)
      expect(banner!.y + banner!.height).toBeLessThanOrEqual(
        footer!.y + footer!.height,
      )
      expect(banner!.x).toBeGreaterThanOrEqual(0)
      expect(banner!.x + banner!.width).toBeLessThanOrEqual(viewport.width)
      await page.screenshot({
        path: `test-results/stationary-countdown-${viewport.width}.png`,
        fullPage: true,
      })
      await expect(countdown(page).getByRole('timer')).toHaveText('1')
      expect(await geometry()).toEqual(before)
      await countdown(page)
        .getByRole('button', { name: '今すぐ再生', exact: true })
        .click()
      await expect.poll(() => paused(page)).toBe(false)
      expect(await geometry()).toEqual(before)
      await page.getByRole('button', { name: '停止', exact: true }).click()
    }
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await finish(page)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second')
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    await switches(false, true)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await finish(page)
    await expect(countdown(page)).toContainText('02 Second / Waltz')
    await countdown(page)
      .getByRole('button', { name: '開始待ちを中止', exact: true })
      .click()
    await expect
      .poll(async () => {
        const prefs = JSON.parse(
          await readFile(
            path.join(context.profile, 'preferences.json'),
            'utf8',
          ),
        )
        return [
          prefs.startDelay,
          prefs.trackGap,
          prefs.startDelayEnabled,
          prefs.trackGapEnabled,
        ]
      })
      .toEqual([2, 1, false, true])
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await openNativePlayerInfo(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    dialog = page.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    await expect(
      dialog.getByRole('switch', { name: '開始タイマー', exact: true }),
    ).not.toBeChecked()
    await expect(
      dialog.getByRole('switch', { name: '曲間タイマー', exact: true }),
    ).toBeChecked()
    await expect(
      dialog.getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('2')
    await expect(
      dialog.getByRole('spinbutton', {
        name: '曲間の待ち時間（秒）',
        exact: true,
      }),
    ).toHaveValue('1')
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
  } finally {
    await app.close()
    await rm(context.root, { recursive: true, force: true })
  }
})

async function selectionMode(page: Page, enabled: boolean) {
  await page
    .getByRole('button', { name: '再生設定を開く', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: '再生設定', exact: true })
  await dialog
    .getByRole('switch', { name: '曲名のクリックは選択だけ', exact: true })
    .setChecked(enabled)
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

test('select-only album titles stop the current track, cancel old timers and reservations, wait for explicit playback, and persist across restart', async () => {
  const context = await setup()
  let app = context.app
  let page = context.page
  try {
    await timing(page, 2, 1)
    await selectionMode(page, true)
    await page.setViewportSize({ width: 920, height: 640 })
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    await page.screenshot({
      path: 'test-results/playback-settings-select-only.png',
      fullPage: true,
    })
    await page
      .getByRole('dialog', { name: '再生設定', exact: true })
      .getByRole('button', { name: '閉じる', exact: true })
      .click()
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    await expect(page.locator('.now-playing strong')).toHaveText('01 First')
    await expect(page.locator('.now-playing .eyebrow')).toHaveText(
      '選択中・再生待ち',
    )
    await expect(countdown(page)).toHaveCount(0)
    await page.waitForTimeout(2200)
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((a) => (a as HTMLAudioElement).currentTime),
    ).toBe(0)
    await page.screenshot({
      path: 'test-results/select-only-ready.png',
      fullPage: true,
    })
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await expect(countdown(page)).toBeVisible()
    await page
      .getByRole('button', { name: '02 Secondを選択', exact: true })
      .click()
    await expect(countdown(page)).toHaveCount(0)
    await page.waitForTimeout(2200)
    expect(await paused(page)).toBe(true)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second')
    await page
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    await expect(countdown(page)).toBeVisible()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await page
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await menu(page, '02 Secondの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(page.locator('.workspace > .reservation-status')).toBeVisible()
    await page
      .getByRole('button', { name: '02 Secondを選択', exact: true })
      .click()
    await expect(page.locator('.workspace > .reservation-status')).toHaveCount(
      0,
    )
    expect(await paused(page)).toBe(true)
    await selectionMode(page, false)
    expect(await paused(page)).toBe(true)
    await page
      .locator('.track-title')
      .filter({ has: page.getByText('01 First', { exact: true }) })
      .click()
    await expect(countdown(page)).toBeVisible()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await selectionMode(page, true)
    expect(await paused(page)).toBe(false)
    await page
      .getByRole('button', { name: '02 Secondを選択', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(
              path.join(context.profile, 'preferences.json'),
              'utf8',
            ),
          ).selectOnly,
      )
      .toBe(true)
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await openNativePlayerInfo(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    await expect(
      page
        .getByRole('dialog', { name: '再生設定', exact: true })
        .getByRole('switch', { name: '曲名のクリックは選択だけ', exact: true }),
    ).toBeChecked()
  } finally {
    await app.close()
    await rm(context.root, { recursive: true, force: true })
  }
})

test('select-only is shared by tag results and duplicate playlist entries while play buttons and automatic transitions still start audio', async () => {
  const { root, app, page, library } = await setup()
  try {
    const a = library.albums.find((album) => album.title === 'Waltz')!
    const b = library.albums.find((album) => album.title === 'Rumba')!
    await page.evaluate(
      async ({ a, b }) => {
        const entries = [a.tracks[0], b.tracks[0], a.tracks[0]].map(
          (track) => ({ id: crypto.randomUUID(), trackId: track.id }),
        )
        await window.libraryApi.saveQueue(entries)
        await window.libraryApi.savePlaylist(null, {
          name: 'Select demo',
          entries: entries.map((entry) => ({
            ...entry,
            id: crypto.randomUUID(),
          })),
        })
        await window.libraryApi.updateAlbum(a.id, {
          title: a.title,
          artist: '',
          memo: '',
          tags: ['デモ'],
        })
      },
      { a, b },
    )
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await selectionMode(page, true)
    await page
      .getByRole('combobox', { name: '絞り込みタグを追加', exact: true })
      .selectOption('デモ')
    const results = page.getByRole('region', {
      name: 'タグに一致する曲',
      exact: true,
    })
    await results
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    await results
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await page
      .getByRole('button', { name: '絞り込みをクリア', exact: true })
      .click()
    await page.getByRole('button', { name: /^プレイリスト/ }).click()
    await page.getByRole('button', { name: 'Select demo', exact: true }).click()
    await page
      .getByRole('button', { name: '1番目の曲を選択', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      '次に再生：01 First',
    )
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await finish(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${b.tracks[0].id}`,
    )
    await page
      .getByRole('button', { name: '3番目の曲を選択', exact: true })
      .click()
    expect(await paused(page)).toBe(true)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      'この曲で停止',
    )
    await page
      .getByRole('button', { name: '3番目の曲を再生', exact: true })
      .click()
    await finish(page)
    expect(await paused(page)).toBe(true)
    await page
      .getByRole('button', { name: '2番目の曲を選択', exact: true })
      .click()
    await expect(page.locator('.now-playing strong')).toHaveText('01 First')
    await expect(page.locator('.player-info-album')).toHaveText('Rumba')
    expect(await paused(page)).toBe(true)
    await expect(countdown(page)).toHaveCount(0)
    expect(
      (
        await page.evaluate(() => window.libraryApi.initialize())
      ).library!.queue.map((entry) => entry.trackId),
    ).toEqual([a.tracks[0].id, b.tracks[0].id, a.tracks[0].id])
    await page
      .getByRole('button', { name: '2番目の曲を再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await finish(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${a.tracks[0].id}`,
    )
    await expect.poll(() => paused(page)).toBe(false)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function focusPlaybackBackground(page: Page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur()
  })
}

test('Space pauses and resumes, Shift+Space stops and resets position, both cancel waits and key repeat never causes a native double click', async () => {
  const { root, app, page } = await setup()
  try {
    const info = page.getByRole('complementary', { name: '曲の情報' })
    const infoToggle = page.getByRole('button', {
      name: '再生詳細を開く',
      exact: true,
    })
    const closeInfo = info.getByRole('button', { name: '再生詳細を閉じる' })
    await closeInfo.click()
    await expect(infoToggle).not.toBeFocused()
    await infoToggle.press('Space')
    await expect(info).toHaveCount(0)
    await infoToggle.press('Enter')
    await expect(info).toBeVisible()
    await expect(closeInfo).not.toBeFocused()
    await focusPlaybackBackground(page)
    await page.keyboard.press('Space')
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
    await selectionMode(page, true)
    await timing(page, 2, 2)
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    await page.keyboard.press('Space')
    await expect(countdown(page)).toBeVisible()
    expect(await paused(page)).toBe(true)
    await page.keyboard.press('Space')
    await expect(countdown(page)).toHaveCount(0)
    await page.waitForTimeout(2200)
    expect(await paused(page)).toBe(true)
    await timing(page, 0, 2)
    await page
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await infoToggle.click()
    await expect(info).toHaveCount(0)
    await expect(infoToggle).not.toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(true)
    await expect(info).toHaveCount(0)
    await infoToggle.click()
    await expect(closeInfo).not.toBeFocused()
    await infoToggle.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await expect(info).toBeVisible()
    await page.getByRole('slider', { name: '再生位置', exact: true }).fill('3')
    await page.getByRole('button', { name: '一時停止', exact: true }).focus()
    await page.keyboard.down('Space')
    await expect.poll(() => paused(page)).toBe(true)
    const position = await page
      .locator('audio')
      .evaluate((audio) => (audio as HTMLAudioElement).currentTime)
    expect(position).toBeGreaterThanOrEqual(3)
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    expect(await paused(page)).toBe(true)
    await page.keyboard.up('Space')
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(position)
    await page.getByRole('button', { name: '再生', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(position)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(position)
    await page.keyboard.press('Shift+Space')
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(0)
    await timing(page, 2, 2)
    await focusPlaybackBackground(page)
    await page.keyboard.press('Space')
    await expect(countdown(page)).toBeVisible()
    await countdown(page)
      .getByRole('button', { name: '今すぐ再生', exact: true })
      .click()
    await expect.poll(() => paused(page)).toBe(false)
    await page.getByRole('slider', { name: '再生位置', exact: true }).fill('4')
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(4)
    await page.keyboard.press('Space')
    await expect(countdown(page)).toHaveCount(0)
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(4)
    await page.keyboard.down('Shift')
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    await page.keyboard.up('Space')
    await page.keyboard.up('Shift')
    expect(await paused(page)).toBe(true)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(0)
    await page.keyboard.press('Space')
    await expect(countdown(page)).toBeVisible()
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(0)
    await focusPlaybackBackground(page)
    await page.keyboard.press('Shift+Space')
    await expect(countdown(page)).toHaveCount(0)
    expect(await paused(page)).toBe(true)
    await timing(page, 0, 2)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('continuous')
    await focusPlaybackBackground(page)
    const scroll = await page
      .locator('.main-content')
      .evaluate((element) => element.scrollTop)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    expect(
      await page
        .locator('.main-content')
        .evaluate((element) => element.scrollTop),
    ).toBe(scroll)
    await finish(page)
    await expect(countdown(page)).toContainText('02 Second')
    await page.keyboard.press('Space')
    await expect(countdown(page)).toHaveCount(0)
    await page.waitForTimeout(2200)
    expect(await paused(page)).toBe(true)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second')
    await expect(page.locator('audio')).toHaveCount(1)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('Space and Shift+Space preserve typing, IME, other modifiers, settings, menus and native focused controls, then work after closing them and reloading', async () => {
  const { root, app, page } = await setup()
  try {
    await selectionMode(page, true)
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Firstを選択', exact: true })
      .click()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .focus()
    await page.keyboard.press('Space')
    const settings = page.getByRole('dialog', { name: '再生設定', exact: true })
    await expect(settings).toBeVisible()
    await settings
      .getByRole('switch', { name: '開始タイマー', exact: true })
      .focus()
    await page.keyboard.press('Space')
    await expect(
      settings.getByRole('switch', { name: '開始タイマー', exact: true }),
    ).toBeChecked()
    expect(await paused(page)).toBe(false)
    await settings
      .getByRole('spinbutton', {
        name: '再生開始までの待ち時間（秒）',
        exact: true,
      })
      .focus()
    await page.keyboard.press('Space')
    expect(await paused(page)).toBe(false)
    await settings.getByRole('button', { name: '閉じる', exact: true }).click()
    await page
      .getByRole('button', { name: '02 Secondのその他の操作', exact: true })
      .focus()
    await page.keyboard.press('Space')
    await expect(page.getByRole('menu')).toBeVisible()
    expect(await paused(page)).toBe(false)
    await page.keyboard.press('Space')
    const editor = page.getByRole('dialog', {
      name: '曲の情報を編集',
      exact: true,
    })
    await expect(editor).toBeVisible()
    const title = editor.getByRole('textbox', { name: /^曲名/ })
    await title.focus()
    await page.keyboard.press('End')
    await page.keyboard.press('Space')
    await expect(title).toHaveValue('02 Second ')
    const memo = editor.getByRole('textbox', { name: 'メモ', exact: true })
    await memo.fill('memo')
    await memo.press('Space')
    await expect(memo).toHaveValue('memo ')
    expect(await paused(page)).toBe(false)
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await page.getByRole('slider', { name: '音量', exact: true }).focus()
    await page.keyboard.press('Space')
    expect(await paused(page)).toBe(false)
    await page.getByRole('button', { name: 'ミュート', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect(
      page.getByRole('button', { name: 'ミュート解除', exact: true }),
    ).toBeVisible()
    expect(await paused(page)).toBe(false)
    await page.getByRole('button', { name: '曲を選択', exact: true }).click()
    const checkbox = page.getByRole('checkbox', {
      name: '01 Firstを選択',
      exact: true,
    })
    await checkbox.focus()
    await page.keyboard.press('Space')
    await expect(checkbox).toBeChecked()
    expect(await paused(page)).toBe(false)
    await page.evaluate(() => {
      const element = document.createElement('div')
      element.id = 'keyboard-editing-fixture'
      element.innerHTML =
        '<input aria-label="Keyboard typing"><div contenteditable="true" aria-label="Keyboard rich text"><span tabindex="0">text</span></div><div role="textbox" tabindex="0" aria-label="Keyboard custom field"></div>'
      element.style.position = 'fixed'
      element.style.top = '0'
      element.style.left = '0'
      document.body.append(element)
    })
    const typing = page.getByRole('textbox', {
      name: 'Keyboard typing',
      exact: true,
    })
    await typing.focus()
    await page.keyboard.press('Space')
    await expect(typing).toHaveValue(' ')
    await page.keyboard.press('Shift+Space')
    await expect(typing).toHaveValue('  ')
    expect(await paused(page)).toBe(false)
    await page
      .locator('#keyboard-editing-fixture [contenteditable] span')
      .focus()
    await page.keyboard.press('Space')
    expect(await paused(page)).toBe(false)
    await page
      .getByRole('textbox', { name: 'Keyboard custom field', exact: true })
      .focus()
    await page.keyboard.press('Space')
    expect(await paused(page)).toBe(false)
    await page.evaluate(() =>
      document.querySelector('#keyboard-editing-fixture')!.remove(),
    )
    await focusPlaybackBackground(page)
    await page.evaluate(() => {
      for (const values of [
        { isComposing: true },
        { keyCode: 229 },
        { ctrlKey: true },
        { altKey: true },
        { metaKey: true },
        { shiftKey: true, ctrlKey: true },
        { shiftKey: true, altKey: true },
        { shiftKey: true, metaKey: true },
      ]) {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: ' ',
            code: 'Space',
            bubbles: true,
            cancelable: true,
            ...values,
          }),
        )
      }
      document.body.addEventListener(
        'keydown',
        (event) => event.preventDefault(),
        { once: true },
      )
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(await paused(page)).toBe(false)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(true)
    await page.reload()
    await openNativePlayerInfo(page)
    await expect(
      page.getByRole('heading', { name: 'Waltz', exact: true }),
    ).toBeVisible()
    expect(await paused(page)).toBe(true)
    await page
      .getByRole('button', { name: '02 Secondを選択', exact: true })
      .click()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('audio')).toHaveCount(1)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function fadeSetting(page: Page, enabled: boolean, seconds: number) {
  await page
    .getByRole('button', { name: '再生設定を開く', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: '再生設定', exact: true })
  await dialog
    .getByRole('switch', { name: '指定時間でフェードアウト', exact: true })
    .setChecked(enabled)
  await dialog
    .getByRole('spinbutton', {
      name: 'フェードアウトまでの再生時間（秒）',
      exact: true,
    })
    .fill(String(seconds))
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}
async function effectiveVolume(page: Page) {
  return page
    .locator('audio')
    .evaluate((audio) => (audio as HTMLAudioElement).volume)
}

for (const mode of ['single', 'continuous', 'repeat-track', 'repeat-album']) {
  for (const delayed of [false, true]) {
    test(`fade completion follows ${mode} with timers and select-only ${delayed ? 'on' : 'off'}`, async () => {
      const { root, app, page } = await setup()
      try {
        await fadeSetting(page, true, 1)
        await timing(page, delayed ? 2 : 0, delayed ? 1 : 0)
        if (delayed) {
          await page
            .getByRole('button', { name: '再生設定を開く', exact: true })
            .click()
          const dialog = page.getByRole('dialog', {
            name: '再生設定',
            exact: true,
          })
          await dialog
            .getByRole('switch', { name: '曲名のクリックは選択だけ' })
            .check()
          await dialog
            .getByRole('button', { name: '閉じる', exact: true })
            .click()
        }
        await page
          .getByRole('slider', { name: '音量', exact: true })
          .fill('0.6')
        await page.locator('audio').evaluate((element) => {
          const audio = element as HTMLAudioElement
          const trace: { at: number; volume: number; paused: boolean }[] = []
          Reflect.set(window, 'fadeSilenceTrace', trace)
          const record = () =>
            trace.push({
              at: performance.now(),
              volume: audio.volume,
              paused: audio.paused,
            })
          audio.addEventListener('volumechange', record)
          // Observe resumed playback as well as asynchronous volume events.
          audio.addEventListener('play', record)
        })
        await page.getByRole('button', { name: 'Waltz', exact: true }).click()
        await page
          .getByRole('combobox', { name: '再生モード', exact: true })
          .selectOption(mode)
        const initial = mode === 'repeat-album' ? '02 Second' : '01 First'
        if (delayed) {
          await page
            .getByRole('button', { name: `${initial}を選択`, exact: true })
            .click()
          expect(await paused(page)).toBe(true)
          await expect(countdown(page)).toHaveCount(0)
          await page.getByRole('button', { name: '再生', exact: true }).click()
          await expect(countdown(page)).toBeVisible()
          expect(await effectiveVolume(page)).toBe(0.6)
        } else {
          await page
            .getByRole('button', { name: `${initial}を再生`, exact: true })
            .click()
        }
        await expect.poll(() => paused(page)).toBe(false)
        await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.5)
        if (mode === 'single') {
          await expect(page.locator('.now-playing .eyebrow')).toHaveText(
            'フェードアウト完了・停止中',
            { timeout: 6000 },
          )
          expect(await paused(page)).toBe(true)
        } else {
          const next = mode === 'continuous' ? '02 Second' : '01 First'
          if (delayed) {
            await expect(countdown(page)).toBeVisible({ timeout: 6000 })
            await expect(countdown(page).getByRole('timer')).toHaveText('1')
            expect(await paused(page)).toBe(true)
            expect(await effectiveVolume(page)).toBe(0.6)
          }
          await expect(page.locator('.now-playing strong')).toHaveText(next, {
            timeout: 6000,
          })
          if (mode === 'repeat-track') {
            // The title is unchanged; wait for the old fade to finish and rearm.
            await expect.poll(() => effectiveVolume(page)).toBe(0.6)
          }
          await expect.poll(() => paused(page)).toBe(false)
          expect(await effectiveVolume(page)).toBe(0.6)
        }
        await expect
          .poll(() =>
            page.evaluate(() => {
              const trace = Reflect.get(window, 'fadeSilenceTrace') as {
                at: number
                volume: number
              }[]
              const zero = trace.find((entry) => entry.volume === 0)
              return (
                !!zero &&
                trace.some(
                  (entry) => entry.at > zero.at && entry.volume === 0.6,
                )
              )
            }),
          )
          .toBe(true)
        const trace = await page.evaluate(
          () =>
            Reflect.get(window, 'fadeSilenceTrace') as {
              at: number
              volume: number
              paused: boolean
            }[],
        )
        const zero = trace.find((entry) => entry.volume === 0)!
        const restored = trace.find(
          (entry) => entry.at > zero?.at && entry.volume === 0.6,
        )!
        expect(zero).toBeTruthy()
        expect(zero.paused).toBe(true)
        expect(restored).toBeTruthy()
        expect(restored.at - zero.at).toBeGreaterThanOrEqual(450)
        const source = await page.locator('audio').getAttribute('src')
        await page.locator('audio').evaluate((audio) => {
          audio.dispatchEvent(new Event('ended'))
          audio.dispatchEvent(new Event('ended'))
        })
        await page.getByRole('button', { name: '停止', exact: true }).click()
        await page.waitForTimeout(450)
        expect(await paused(page)).toBe(true)
        expect(await effectiveVolume(page)).toBe(0.6)
        expect(await page.locator('audio').getAttribute('src')).toBe(source)
      } finally {
        await app.close()
        await rm(root, { recursive: true, force: true })
      }
    })
  }
}

test('timed fade measures actual playback, pauses both the wait and fade, restores user volume and advances to the reserved track', async () => {
  const { root, app, page } = await setup()
  try {
    await page.setViewportSize({ width: 920, height: 640 })
    await fadeSetting(page, true, 2)
    await page.getByRole('slider', { name: '音量', exact: true }).fill('0.6')
    await page.getByRole('button', { name: /^再生速度 / }).dblclick()
    const speedInput = page.getByRole('textbox', { name: '再生速度（%）' })
    await speedInput.fill('150')
    await speedInput.press('Enter')
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    const source = await page.locator('audio').getAttribute('src')
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0.2)
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    await page.waitForTimeout(2200)
    expect(await effectiveVolume(page)).toBe(0.6)
    expect(await paused(page)).toBe(true)
    await page.getByRole('button', { name: '再生', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await menu(page, '02 Secondの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await expect(page.locator('.now-playing .eyebrow')).toContainText(
      'フェードアウト中',
    )
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.5)
    await page.screenshot({
      path: 'test-results/timed-fade-active.png',
      fullPage: true,
    })
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    const heldVolume = await effectiveVolume(page)
    expect(heldVolume).toBeGreaterThan(0)
    await page.waitForTimeout(1100)
    expect(await effectiveVolume(page)).toBeCloseTo(heldVolume, 6)
    expect(await paused(page)).toBe(true)
    await page.getByRole('button', { name: '再生', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second', {
      timeout: 6000,
    })
    await expect.poll(() => paused(page)).toBe(false)
    expect(await page.locator('audio').getAttribute('src')).not.toBe(source)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeLessThan(2)
    expect(await effectiveVolume(page)).toBe(0.6)
    await expect(
      page.getByRole('slider', { name: '音量', exact: true }),
    ).toHaveValue('0.6')
    await expect(
      page.getByRole('button', { name: '予約方法を変更', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('予約した曲を再生中')
    await page.waitForTimeout(400)
    expect(await paused(page)).toBe(false)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).preferences
        .volume,
    ).toBe(0.6)
    await page.screenshot({
      path: 'test-results/timed-fade-completed.png',
      fullPage: true,
    })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('timed fade excludes start waits, cancels on off, stop and track change, scales user volume without changing saved volume and persists settings', async () => {
  const context = await setup()
  let app = context.app
  let page = context.page
  try {
    await fadeSetting(page, true, 1)
    await timing(page, 2, 0)
    await page.getByRole('slider', { name: '音量', exact: true }).fill('0.6')
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect(countdown(page)).toBeVisible()
    await page.waitForTimeout(1100)
    expect(await effectiveVolume(page)).toBe(0.6)
    expect(await paused(page)).toBe(true)
    await focusPlaybackBackground(page)
    await page.keyboard.press('Shift+Space')
    await page.waitForTimeout(1200)
    expect(await paused(page)).toBe(true)
    await timing(page, 0, 0)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.55)
    await fadeSetting(page, false, 1)
    expect(await effectiveVolume(page)).toBe(0.6)
    await page.waitForTimeout(3100)
    expect(await paused(page)).toBe(false)
    await fadeSetting(page, true, 1)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.55)
    await fadeSetting(page, true, 10)
    await page
      .getByRole('button', { name: '02 Secondを再生', exact: true })
      .click()
    expect(await effectiveVolume(page)).toBe(0.6)
    const current = await page.locator('audio').getAttribute('src')
    await page.waitForTimeout(3100)
    expect(await paused(page)).toBe(false)
    expect(await effectiveVolume(page)).toBe(0.6)
    expect(await page.locator('audio').getAttribute('src')).toBe(current)
    await focusPlaybackBackground(page)
    await page.keyboard.press('Shift+Space')
    expect(await paused(page)).toBe(true)
    expect(await effectiveVolume(page)).toBe(0.6)
    await page.keyboard.press('Space')
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('.now-playing .eyebrow')).toContainText(
      '後にフェード',
    )
    await fadeSetting(page, true, 1)
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.55)
    await page.getByRole('slider', { name: '音量', exact: true }).fill('0.4')
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.4)
    await page.getByRole('button', { name: 'ミュート', exact: true }).click()
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).muted),
    ).toBe(true)
    await page
      .getByRole('button', { name: 'ミュート解除', exact: true })
      .click()
    await fadeSetting(page, false, 1)
    expect(await effectiveVolume(page)).toBe(0.4)
    await expect
      .poll(async () => {
        const prefs = JSON.parse(
          await readFile(
            path.join(context.profile, 'preferences.json'),
            'utf8',
          ),
        )
        return [prefs.fadeOutEnabled, prefs.fadeOutAfter, prefs.volume]
      })
      .toEqual([false, 1, 0.4])
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await openNativePlayerInfo(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
    await page
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    const dialog = page.getByRole('dialog', { name: '再生設定', exact: true })
    await expect(
      dialog.getByRole('switch', {
        name: '指定時間でフェードアウト',
        exact: true,
      }),
    ).not.toBeChecked()
    await expect(
      dialog.getByRole('spinbutton', {
        name: 'フェードアウトまでの再生時間（秒）',
        exact: true,
      }),
    ).toHaveValue('1')
    await expect(
      page.getByRole('slider', { name: '音量', exact: true }),
    ).toHaveValue('0.4')
    await page.screenshot({
      path: 'test-results/timed-fade-settings.png',
      fullPage: true,
    })
  } finally {
    await app.close()
    await rm(context.root, { recursive: true, force: true })
  }
})

test('timed fade and natural end during fade both advance playlists and honor reservations', async () => {
  const { root, app, page, library } = await setup()
  try {
    await page.evaluate(async () => {
      const library = (await window.libraryApi.initialize()).library!
      const entries = library.albums.map((album) => ({
        id: crypto.randomUUID(),
        trackId: album.tracks[0].id,
      }))
      await window.libraryApi.savePlaylist(null, { name: 'Fade demo', entries })
    })
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await fadeSetting(page, true, 5)
    await page.getByRole('slider', { name: '音量', exact: true }).fill('0.6')
    await page.getByRole('button', { name: /^プレイリスト/ }).click()
    await page.getByRole('button', { name: 'Fade demo', exact: true }).click()
    await page
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await finish(page)
    await expect.poll(() => paused(page)).toBe(false)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${library.albums[1].tracks[0].id}`,
    )
    expect(await effectiveVolume(page)).toBe(0.6)
    await fadeSetting(page, true, 1)
    await page
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${library.token}/track/${library.albums[1].tracks[0].id}`,
      { timeout: 6000 },
    )
    await expect.poll(() => paused(page)).toBe(false)
    expect(await effectiveVolume(page)).toBe(0.6)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    const saved = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(saved.queue).toHaveLength(0)
    expect(
      saved.playlists.find((playlist) => playlist.name === 'Fade demo')!
        .entries,
    ).toHaveLength(2)
    await page.locator('.sidebar .nav-item').filter({ hasText: 'CD棚' }).click()
    await page.getByRole('button', { name: 'Waltz', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Firstを再生', exact: true })
      .click()
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await menu(page, '02 Secondの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await expect.poll(() => effectiveVolume(page)).toBeLessThan(0.55)
    await finish(page)
    await expect(page.locator('.now-playing strong')).toHaveText('02 Second')
    await page.waitForTimeout(400)
    expect(await paused(page)).toBe(false)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBeLessThan(2)
    expect(await effectiveVolume(page)).toBe(0.6)
    await expect(
      page.getByRole('button', { name: '予約方法を変更', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('予約した曲を再生中')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

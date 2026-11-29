import { test, expect, _electron as electron } from '@playwright/test'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  unlink,
  realpath,
} from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolveConfig } from 'electron-vite'
import { createServer } from 'vite'
import type { ElectronApplication, Page } from '@playwright/test'
import { LibraryService } from '../../electron/main/services/library'
import Database from 'better-sqlite3'
const require = createRequire(import.meta.url)

async function clickTrackMenuItem(
  page: Page,
  trackName: string,
  action: string,
) {
  await page
    .getByRole('button', { name: `${trackName}のその他の操作`, exact: true })
    .click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

async function chooseImport(
  app: ElectronApplication,
  page: Page,
  paths: string[],
) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: selected,
    })) as typeof dialog.showOpenDialog
  }, paths)
  await page.getByRole('button', { name: '音源を追加', exact: true }).click()
  await expect(page.locator('.busy-badge')).toHaveCount(0)
}

test('Electron shelf, playback, pitch, seek, persistence and missing files', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-e2e-'))
  const library = path.join(workspace, 'library')
  const userData = path.join(workspace, 'profile')
  await mkdir(userData, { recursive: true })
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', library])
  await writeFile(
    path.join(userData, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 100,
      volume: 0,
      width: 1280,
      height: 860,
    }),
  )
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [library])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const savedTrack = saved.albums.find(
      (a) => a.title === '01 Waltz Practice',
    )!.tracks[0]
    const managedTrack = path.join(saved.root, savedTrack.filePath)
    expect(saved.root).toBe(await realpath(path.join(userData, 'Library')))
    await rm(library, { recursive: true, force: true })
    await expect(
      page.getByRole('button', { name: '01 Waltz Practice' }),
    ).toBeVisible()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await page.screenshot({ path: 'test-results/shelf.png', fullPage: true })
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await expect(
      page.getByRole('button', { name: '再生中のアルバムを開く', exact: true }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await page.waitForTimeout(500)
    await expect
      .poll(async () =>
        Number(
          await page
            .getByRole('slider', { name: '再生位置', exact: true })
            .inputValue(),
        ),
      )
      .toBeGreaterThan(0)
    await page.getByRole('spinbutton', { name: '再生速度（%）' }).fill('120')
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('120')
    await page.getByRole('button', { name: '速度を5%下げる' }).click()
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('115')
    await page.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('120')
    const speedSlider = page.getByRole('slider', {
      name: '速度スライダー',
      exact: true,
    })
    await speedSlider.focus()
    await speedSlider.press('ArrowRight')
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('125')
    await speedSlider.press('ArrowLeft')
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('120')
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(1.2)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).preservesPitch),
    ).toBe(true)
    await expect(page.locator('audio')).toHaveCount(1)
    await page.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(1.2)
    await page.getByRole('button', { name: '前の曲', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const playingSource = await page.locator('audio').getAttribute('src')
    await page
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '02 Rumba Practice' }).click()
    await page
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
      .focus()
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await expect(page.locator('audio')).toHaveCount(1)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    const position = await page
      .locator('audio')
      .evaluate((audio) => (audio as HTMLAudioElement).currentTime)
    await page.waitForTimeout(250)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
    ).toBe(position)
    await expect
      .poll(async () =>
        Number(
          await page
            .getByRole('slider', { name: '再生位置', exact: true })
            .inputValue(),
        ),
      )
      .toBeCloseTo(position, 1)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await expect(
      page.getByRole('slider', { name: '再生位置', exact: true }),
    ).toHaveValue('0')
    await page.getByRole('button', { name: '速度を100%に戻す' }).click()
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('100')
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '02 Short toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible({ timeout: 8000 })
    await expect(
      page.getByRole('slider', { name: '再生位置', exact: true }),
    ).toHaveValue('0')
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await page.getByRole('slider', { name: '再生位置', exact: true }).fill('6')
    await expect
      .poll(async () =>
        Number(
          await page
            .getByRole('slider', { name: '再生位置', exact: true })
            .inputValue(),
        ),
      )
      .toBeGreaterThanOrEqual(6)
    await page.screenshot({ path: 'test-results/detail.png', fullPage: true })
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み' }).click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.locator('.collection-count')).toContainText('6曲')
    await unlink(managedTrack)
    await page.getByRole('button', { name: '再読み込み' }).click()
    await expect(page.locator('.warnings')).toContainText(
      '1曲の音楽ファイルが見つかりません',
    )
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await expect(page.locator('.track-table')).toContainText(
      'ファイルが見つかりません',
    )
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(page.getByRole('alert')).toContainText(
      '音源ファイルが見つかりません',
    )
    await page.getByRole('spinbutton', { name: '再生速度（%）' }).fill('93')
    await page.getByRole('spinbutton', { name: '再生速度（%）' }).press('Tab')
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(path.join(userData, 'preferences.json'), 'utf8'),
          ).speed,
      )
      .toBe(95)
    expect(errors).toEqual([])
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('95')
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('track overflow menus keep rows compact, support keyboard dismissal and stay within the viewport while audio continues', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-track-menu-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    const row = page.locator('.track-table tbody tr').first()
    await expect(row.locator('.track-actions').getByRole('button')).toHaveCount(
      2,
    )
    const trigger = page.getByRole('button', {
      name: '01 Original toneのその他の操作',
      exact: true,
    })
    const menu = page.getByRole('menu', {
      name: '01 Original toneのその他の操作',
      exact: true,
    })
    await trigger.focus()
    await trigger.press('ArrowDown')
    await expect(menu).toBeVisible()
    await expect(
      menu.getByRole('menuitem', {
        name: '01 Original toneの情報を編集',
        exact: true,
      }),
    ).toBeFocused()
    await expect(
      menu.getByRole('menuitem', {
        name: '01 Original toneの再生予約',
        exact: true,
      }),
    ).toBeDisabled()
    await page.keyboard.press('ArrowDown')
    await expect(
      menu.getByRole('menuitem', {
        name: '01 Original toneをキューに追加',
        exact: true,
      }),
    ).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(
      menu.getByRole('menuitem', {
        name: '01 Original toneをFinderで表示',
        exact: true,
      }),
    ).toBeFocused()
    await page.keyboard.press('End')
    await expect(
      menu.getByRole('menuitem', {
        name: '01 Original toneを削除',
        exact: true,
      }),
    ).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(menu).toBeVisible()
    await trigger.click()
    await expect(menu).toBeHidden()
    await trigger.click()
    await page.getByRole('heading', { name: '収録曲', exact: true }).click()
    await expect(menu).toBeHidden()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const sourceUrl = await page.locator('audio').getAttribute('src')
    await page.setViewportSize({ width: 920, height: 640 })
    await trigger.click()
    await expect(menu).toBeVisible()
    const bounds = (await menu.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(920)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(640)
    await page.screenshot({
      path: 'test-results/track-menu.png',
      fullPage: true,
    })
    expect(await page.locator('audio').getAttribute('src')).toBe(sourceUrl)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).paused),
    ).toBe(false)
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    const editor = page.getByRole('dialog', {
      name: '曲の情報を編集',
      exact: true,
    })
    await expect(editor).toBeVisible()
    await expect(page.locator('.track-overflow:popover-open')).toHaveCount(0)
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await page.locator('.main-content').evaluate((element) => {
      element.scrollTop = element.scrollTop > 0 ? 0 : 40
    })
    await expect(menu).toBeHidden()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

async function finishPlayingTrack(page: Page) {
  const audio = page.locator('audio')
  await expect
    .poll(() =>
      audio.evaluate((element) => {
        const media = element as HTMLAudioElement
        return (
          media.readyState >= 2 &&
          !media.paused &&
          Number.isFinite(media.duration)
        )
      }),
    )
    .toBe(true)
  await audio.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        const media = element as HTMLAudioElement
        media.addEventListener('ended', () => resolve(), { once: true })
        media.currentTime = media.duration - 0.1
      }),
  )
}

test('final song reservations replace, cancel and play next without interrupting the current song, then stop regardless of loops', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-final-reserve-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 110,
      playbackMode: 'repeat-track',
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
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const [a, b, c] = saved.albums
    await page.getByRole('button', { name: a.title }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await page.getByRole('slider', { name: '再生位置', exact: true }).fill('3')
    const currentSource = await page.locator('audio').getAttribute('src')
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: b.title }).click()
    await page
      .getByRole('button', { name: '表示中の曲をキューに追加', exact: true })
      .click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    let dialog = page.getByRole('dialog', { name: '再生予約', exact: true })
    await page.screenshot({
      path: 'test-results/reservation-dialog.png',
      fullPage: true,
    })
    await dialog
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    const status = page.locator('.workspace > .reservation-status')
    await expect(status).toContainText('最後の曲として予約')
    await expect(status).toContainText(b.title)
    expect(await page.locator('audio').getAttribute('src')).toBe(currentSource)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).currentTime),
    ).toBeGreaterThanOrEqual(3)
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await status
      .getByRole('button', { name: '予約を変更', exact: true })
      .click()
    dialog = page.getByRole('dialog', { name: '再生予約', exact: true })
    await dialog
      .getByRole('combobox', { name: '予約する曲', exact: true })
      .selectOption(String(c.tracks[1].id))
    await dialog
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(status).toContainText(c.title)
    await status
      .getByRole('button', { name: '再生予約を取り消す', exact: true })
      .click()
    await expect(status).toHaveCount(0)
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: 'test-results/final-reservation.png',
      fullPage: true,
    })
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${b.tracks[1].id}`,
    )
    await expect(status).toContainText('最後の曲を再生中・終了後に停止')
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((element) => (element as HTMLAudioElement).playbackRate),
      )
      .toBe(1.1)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-album')
    await finishPlayingTrack(page)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await page.waitForTimeout(250)
    expect(
      await page.locator('audio').evaluate((element) => ({
        paused: (element as HTMLAudioElement).paused,
        position: (element as HTMLAudioElement).currentTime,
      })),
    ).toEqual({ paused: true, position: 0 })
    await expect(
      page.getByRole('button', { name: '次の曲', exact: true }),
    ).toBeDisabled()
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（2曲）',
        exact: true,
      }),
    ).toBeVisible()
    await expect(page.locator('audio')).toHaveCount(1)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('next reservations insert ahead of queue playback, resume its original order, and allow cancelling the final stop', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-next-reserve-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const [a, b, c] = saved.albums
    for (const album of [a, b]) {
      await page.getByRole('button', { name: album.title }).click()
      await page
        .getByRole('button', { name: '表示中の曲をキューに追加', exact: true })
        .click()
      await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    }
    await page
      .getByRole('button', { name: '再生キューを開く（4曲）', exact: true })
      .click()
    let panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await panel
      .getByRole('button', { name: 'キューを連続再生', exact: true })
      .click()
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await page.getByRole('button', { name: c.title }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの再生予約',
    )
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${c.tracks[0].id}`,
    )
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${a.tracks[1].id}`,
    )
    await page.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${b.tracks[0].id}`,
    )
    await page
      .getByRole('button', { name: '再生キューを開く（4曲）', exact: true })
      .click()
    panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await panel
      .getByRole('button', { name: '1番目の曲の再生予約', exact: true })
      .click()
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(panel.getByRole('status', { name: '再生予約' })).toContainText(
      '最後の曲として予約',
    )
    await panel
      .getByRole('button', { name: '再生予約を取り消す', exact: true })
      .click()
    await expect(panel.getByRole('status', { name: '再生予約' })).toHaveCount(0)
    await panel
      .getByRole('button', { name: 'キューを連続再生', exact: true })
      .click()
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの再生予約',
    )
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${c.tracks[0].id}`,
    )
    await page
      .getByRole('button', { name: 'この曲で終了を取り消す', exact: true })
      .click()
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('予約した曲を再生中')
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${a.tracks[1].id}`,
    )
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（4曲）',
        exact: true,
      }),
    ).toBeVisible()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('unavailable reservations stop safely, single mode still plays the reservation, and reservations do not survive restart', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-reserve-missing-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const [a, b] = saved.albums
    await page.getByRole('button', { name: a.title }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('次に再生')
    const position = await page
      .locator('audio')
      .evaluate((element) => (element as HTMLAudioElement).currentTime)
    await page.waitForTimeout(150)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).currentTime),
    ).toBe(position)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${a.tracks[1].id}`,
    )
    await finishPlayingTrack(page)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: b.title }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの再生予約',
    )
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await unlink(path.join(saved.root, b.tracks[0].filePath))
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('音源が見つかりません')
    await finishPlayingTrack(page)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('alert')).toContainText(
      '予約した音源が削除されたか、見つからないため停止',
    )
    await page.getByRole('button', { name: a.title }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await page.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${a.tracks[1].id}`,
    )
    await finishPlayingTrack(page)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(page.locator('.workspace > .reservation-status')).toBeVisible()
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.locator('.workspace > .reservation-status')).toHaveCount(
      0,
    )
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('queue adds albums and duplicate tracks, reorders by occurrence, persists and clears without affecting album playback', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-queue-edit-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '表示中の曲をキューに追加', exact: true })
      .click()
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（2曲）',
        exact: true,
      }),
    ).toBeEnabled()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをキューに追加',
    )
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（3曲）',
        exact: true,
      }),
    ).toBeEnabled()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '02 Rumba Practice' }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをキューに追加',
    )
    await page
      .getByRole('button', { name: '再生キューを開く（4曲）', exact: true })
      .click()
    let panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    const rows = () => panel.locator('.queue-list > li')
    await expect(rows()).toHaveCount(4)
    await expect(rows().locator('.queue-track strong')).toHaveText([
      '01 Original tone',
      '02 Short tone',
      '01 Original tone',
      '01 Original tone',
    ])
    await expect(rows().nth(3)).toContainText('02 Rumba Practice')
    await panel
      .getByRole('button', { name: '1番目の曲を下へ', exact: true })
      .click()
    await expect(rows().first()).toContainText('02 Short tone')
    await panel
      .getByRole('button', { name: '3番目の曲をキューから外す', exact: true })
      .click()
    await expect(rows()).toHaveCount(3)
    await panel
      .getByRole('button', { name: '3番目の曲を上へ', exact: true })
      .click()
    await expect(rows().nth(1)).toContainText('02 Rumba Practice')
    await panel
      .getByRole('button', {
        name: '01 Original toneをキューの3番目から再生',
        exact: true,
      })
      .click()
    await expect(rows().nth(2)).toHaveAttribute('aria-current', 'true')
    const audioSource = await page.locator('audio').getAttribute('src')
    await panel
      .getByRole('button', { name: '3番目の曲を上へ', exact: true })
      .click()
    await expect(rows().nth(1)).toHaveAttribute('aria-current', 'true')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await panel
      .getByRole('button', { name: 'キューを一時停止', exact: true })
      .click()
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({ path: 'test-results/queue.png', fullPage: true })
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    expect(errors).toEqual([])
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（3曲）',
        exact: true,
      }),
    ).toBeEnabled()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: '再生キューを開く（3曲）', exact: true })
      .click()
    panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await expect(rows().locator('.queue-track strong')).toHaveText([
      '02 Short tone',
      '01 Original tone',
      '01 Original tone',
    ])
    await expect(rows().nth(1)).toContainText('01 Waltz Practice')
    await expect(rows().nth(2)).toContainText('02 Rumba Practice')
    await panel
      .getByRole('button', { name: 'キューを連続再生', exact: true })
      .click()
    await expect(
      panel.getByRole('button', { name: 'キューを一時停止', exact: true }),
    ).toBeVisible()
    await panel
      .getByRole('button', { name: 'キューを空にする', exact: true })
      .click()
    await expect(rows()).toHaveCount(0)
    await expect(panel).toContainText('キューは空です')
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).paused),
    ).toBe(true)
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをキューに追加',
    )
    await page
      .getByRole('button', { name: '再生キューを開く（1曲）', exact: true })
      .click()
    panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await panel
      .getByRole('button', { name: 'キューを空にする', exact: true })
      .click()
    await expect(rows()).toHaveCount(0)
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await expect(page.locator('audio')).toHaveCount(1)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('queue playback crosses albums, skips missing audio, preserves speed and handles loops, single stop and track deletion', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-queue-play-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 110,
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
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const [a, b] = saved.albums
    const aSource = `dance-media://${saved.token}/track/${a.tracks[0].id}`
    const bSource = `dance-media://${saved.token}/track/${b.tracks[0].id}`
    for (const name of [a.title, b.title]) {
      await page.getByRole('button', { name }).click()
      await page
        .getByRole('button', { name: '表示中の曲をキューに追加', exact: true })
        .click()
      await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    }
    await unlink(path.join(saved.root, a.tracks[1].filePath))
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .getByRole('button', { name: '再生キューを開く（4曲）', exact: true })
      .click()
    let panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await expect(panel.locator('.queue-list > li').nth(1)).toContainText(
      'ファイルが見つかりません',
    )
    await panel
      .getByRole('button', { name: 'キューを連続再生', exact: true })
      .click()
    const audio = page.locator('audio')
    const finish = async () => {
      await expect
        .poll(() =>
          audio.evaluate((element) => (element as HTMLAudioElement).readyState),
        )
        .toBeGreaterThanOrEqual(2)
      await audio.evaluate(
        (element) =>
          new Promise<void>((resolve) => {
            const media = element as HTMLAudioElement
            media.addEventListener('ended', () => resolve(), { once: true })
            media.currentTime = media.duration - 0.1
          }),
      )
    }
    await expect(audio).toHaveAttribute('src', aSource)
    await finish()
    await expect(audio).toHaveAttribute('src', bSource)
    await expect(panel.locator('.queue-list > li').nth(2)).toHaveAttribute(
      'aria-current',
      'true',
    )
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).playbackRate),
      )
      .toBe(1.1)
    expect(
      await audio.evaluate(
        (element) => (element as HTMLAudioElement).preservesPitch,
      ),
    ).toBe(true)
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await page.getByRole('button', { name: '前の曲', exact: true }).click()
    await expect(audio).toHaveAttribute('src', aSource)
    await page.getByRole('button', { name: '次の曲', exact: true }).click()
    await expect(audio).toHaveAttribute('src', bSource)
    await page
      .getByRole('button', { name: '再生キューを開く（4曲）', exact: true })
      .click()
    panel = page.getByRole('dialog', { name: '再生キュー', exact: false })
    await panel
      .getByRole('button', {
        name: '02 Short toneをキューの4番目から再生',
        exact: true,
      })
      .click()
    await panel
      .getByRole('combobox', { name: 'キューの再生モード', exact: true })
      .selectOption('repeat-album')
    await finish()
    await expect(audio).toHaveAttribute('src', aSource)
    await expect(panel.locator('.queue-list > li').first()).toHaveAttribute(
      'aria-current',
      'true',
    )
    await panel
      .getByRole('combobox', { name: 'キューの再生モード', exact: true })
      .selectOption('repeat-track')
    await finish()
    await expect(audio).toHaveAttribute('src', aSource)
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(2)
    await panel
      .getByRole('combobox', { name: 'キューの再生モード', exact: true })
      .selectOption('single')
    await finish()
    await expect(
      panel.getByRole('button', { name: 'キューの再生を再開', exact: true }),
    ).toBeVisible()
    expect(
      await audio.evaluate(
        (element) => (element as HTMLAudioElement).currentTime,
      ),
    ).toBe(0)
    await panel
      .getByRole('button', { name: '再生キューを閉じる', exact: true })
      .click()
    await page.getByRole('button', { name: a.title }).click()
    await clickTrackMenuItem(
      page,
      `${a.tracks[0].title}`,
      `${a.tracks[0].title}を削除`,
    )
    await page
      .getByRole('dialog', { name: '曲を削除しますか？', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await expect(
      page.getByRole('button', {
        name: '再生キューを開く（3曲）',
        exact: true,
      }),
    ).toBeEnabled()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album and track tags edit, filter across albums, preserve playback and persist after restart', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-tags-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    let editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('キャンセル')
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(page.locator('.album-information .tag-chip')).toHaveCount(0)
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('デモ、初心者向け、デモ')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(page.locator('.album-information .tag-chip')).toHaveCount(2)
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const playingSource = await page.locator('audio').getAttribute('src')
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('ﾜﾙﾂ, ワルツ')
    await editor
      .getByRole('button', { name: '＋ お気に入り', exact: true })
      .click()
    await page.screenshot({
      path: 'test-results/tag-editor.png',
      fullPage: true,
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      page.locator('.track-table tbody tr').first().locator('.tag-chip'),
    ).toHaveCount(2)
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '02 Rumba Practice' }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('ワルツ、ルンバ')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    const filter = page.getByRole('combobox', {
      name: '絞り込みタグを追加',
      exact: true,
    })
    await filter.selectOption('ワルツ')
    await expect(page.locator('.album-card')).toHaveCount(2)
    await expect(page.locator('.tag-result')).toHaveCount(2)
    await filter.selectOption('デモ')
    await expect(page.locator('.album-card')).toHaveCount(1)
    await expect(page.locator('.tag-result')).toHaveCount(1)
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: 'test-results/tag-filter.png',
      fullPage: true,
    })
    await page
      .getByRole('region', { name: 'タグに一致する曲', exact: true })
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('region', { name: 'タグに一致する曲', exact: true })
      .getByRole('button', { name: '01 Waltz Practice' })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(1)
    await page
      .getByRole('button', { name: '絞り込みをクリア', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await filter.selectOption('ルンバ')
    await filter.selectOption('デモ')
    await expect(page.locator('.album-card')).toHaveCount(0)
    await expect(page.locator('.tag-result')).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: 'タグに一致する曲', exact: true }),
    ).toContainText('一致する曲はありません')
    await page
      .getByRole('button', { name: '絞り込みをクリア', exact: true })
      .click()
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('x'.repeat(31))
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('30文字以内')
    await expect(
      editor.getByRole('textbox', { name: 'タグ', exact: true }),
    ).toHaveValue('x'.repeat(31))
    await editor
      .getByRole('textbox', { name: 'タグ', exact: true })
      .fill('ワルツ, お気に入り')
    await editor
      .getByRole('button', { name: 'タグ「お気に入り」を外す', exact: true })
      .click()
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      page.locator('.track-table tbody tr').first().locator('.tag-chip'),
    ).toHaveText(['ワルツ'])
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(page.locator('.album-card .tag-chip')).toHaveCount(2)
    expect(errors).toEqual([])
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card .tag-chip')).toHaveCount(2)
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await expect(
      page.locator('.track-table tbody tr').first().locator('.tag-chip'),
    ).toHaveText(['ワルツ'])
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor.getByRole('textbox', { name: 'タグ', exact: true }).fill('')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(page.locator('.album-information .tag-chip')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Finder actions use managed copies, preserve playback and handle unavailable files and folders', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-finder-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const saved = await page.evaluate(() => window.libraryApi.rescan())
    const album = saved.albums.find(
      (item) => item.title === '01 Waltz Practice',
    )!
    const managedFile = path.join(saved.root, album.tracks[0].filePath)
    const managedFolder = path.join(saved.root, album.folderPath)
    await app.evaluate(({ shell }) => {
      const calls: { opened: string[]; shown: string[] } = {
        opened: [],
        shown: [],
      }
      Reflect.set(globalThis, 'finderTestCalls', calls)
      // Capture the native handoff without opening Finder during automation.
      shell.openPath = async (file) => {
        calls.opened.push(file)
        return ''
      }
      shell.showItemInFolder = (file) => {
        calls.shown.push(file)
      }
    })
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const playingSource = await page.locator('audio').getAttribute('src')
    await page
      .getByRole('button', { name: '保存先を開く', exact: true })
      .click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをFinderで表示',
    )
    await expect
      .poll(() =>
        app.evaluate(() => Reflect.get(globalThis, 'finderTestCalls')),
      )
      .toEqual({ opened: [managedFolder], shown: [managedFile] })
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await app.evaluate(({ shell }) => {
      shell.openPath = async () => 'OS error'
    })
    await page
      .getByRole('button', { name: '保存先を開く', exact: true })
      .click()
    await expect(page.getByRole('alert')).toContainText(
      '保存先フォルダを開けませんでした',
    )
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await unlink(managedFile)
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをFinderで表示',
    )
    await expect(page.getByRole('alert')).toContainText(
      '音源ファイルが見つからないか、アクセスできません',
    )
    expect(
      await app.evaluate(
        () => Reflect.get(globalThis, 'finderTestCalls').shown,
      ),
    ).toEqual([managedFile])
    const rejected = await page.evaluate(async (id) => {
      await window.libraryApi.deleteTrack(id)
      try {
        await window.libraryApi.showTrackInFolder(id)
        return false
      } catch {
        return true
      }
    }, album.tracks[1].id)
    expect(rejected).toBe(true)
    await rm(managedFolder, { recursive: true })
    await page
      .getByRole('button', { name: '保存先を開く', exact: true })
      .click()
    await expect(page.getByRole('alert')).toContainText(
      '保存先フォルダが見つからないか、アクセスできません',
    )
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('continuous playback, track and album loops, live mode changes and mode persistence', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-modes-e2e-'))
  const library = path.join(workspace, 'library')
  const userData = path.join(workspace, 'profile')
  await mkdir(userData, { recursive: true })
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', library])
  // Existing preferences without a mode must retain their other settings.
  await writeFile(
    path.join(userData, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 110,
      volume: 0,
      width: 1280,
      height: 860,
    }),
  )
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await expect(
      page.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('single')
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('110')
    await chooseImport(app, page, [path.join(library, '01 Waltz Practice')])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    const mode = page.getByRole('combobox', { name: '再生モード' })
    const title = page.locator('.now-playing strong')
    const audio = page.locator('audio')
    const finishTrack = async () => {
      await expect
        .poll(() =>
          audio.evaluate((element) => (element as HTMLAudioElement).readyState),
        )
        .toBeGreaterThanOrEqual(2)
      // Let the real decoder emit ended rather than dispatching a synthetic event.
      await audio.evaluate(
        (element) =>
          new Promise<void>((resolve) => {
            const media = element as HTMLAudioElement
            media.addEventListener('ended', () => resolve(), { once: true })
            media.currentTime = media.duration - 0.1
          }),
      )
    }
    await mode.selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await finishTrack()
    await expect(title).toHaveText('02 Short tone')
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).playbackRate),
      )
      .toBe(1.1)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('slider', { name: '再生位置', exact: true }),
    ).toHaveValue('0')
    await expect(title).toHaveText('02 Short tone')

    await mode.selectOption('repeat-album')
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await finishTrack()
    await expect(title).toHaveText('01 Original tone')
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const source = await audio.getAttribute('src')
    await mode.selectOption('repeat-track')
    expect(await audio.getAttribute('src')).toBe(source)
    await finishTrack()
    await expect(title).toHaveText('01 Original tone')
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(2)
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).playbackRate),
      )
      .toBe(1.1)
    expect(
      await audio.evaluate(
        (element) => (element as HTMLAudioElement).preservesPitch,
      ),
    ).toBe(true)
    await page.getByRole('button', { name: '一時停止', exact: true }).click()
    const paused = await audio.evaluate(
      (element) => (element as HTMLAudioElement).currentTime,
    )
    await page.waitForTimeout(250)
    expect(
      await audio.evaluate(
        (element) => (element as HTMLAudioElement).currentTime,
      ),
    ).toBe(paused)
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.waitForTimeout(250)
    expect(
      await audio.evaluate((element) => ({
        paused: (element as HTMLAudioElement).paused,
        time: (element as HTMLAudioElement).currentTime,
      })),
    ).toEqual({ paused: true, time: 0 })
    await mode.selectOption('single')
    await page.getByRole('button', { name: '再生', exact: true }).click()
    await finishTrack()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    await expect(title).toHaveText('01 Original tone')
    await mode.selectOption('repeat-album')
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(path.join(userData, 'preferences.json'), 'utf8'),
          ).playbackMode,
      )
      .toBe('repeat-album')
    expect(errors).toEqual([])
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(
      page.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('repeat-album')
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('110')
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cover editor drags, zooms, cancels, resets and persists across views and restart without interrupting audio', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-cover-adjust-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const png = Buffer.from(
      await app.evaluate(({ nativeImage }) => {
        const width = 400
        const height = 200
        const bitmap = Buffer.alloc(width * height * 4)
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4
            bitmap[offset] = x < width / 2 ? 180 : 80
            bitmap[offset + 1] = y < height / 2 ? 160 : 80
            bitmap[offset + 2] = x < width / 2 ? 80 : 220
            bitmap[offset + 3] = 255
          }
        return Array.from(
          nativeImage.createFromBitmap(bitmap, { width, height }).toPNG(),
        )
      }),
    )
    await writeFile(path.join(source, '01 Waltz Practice', 'cover.png'), png)
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    const initial = await page.evaluate(() => window.libraryApi.rescan())
    const album = initial.albums.find(
      (item) => item.title === '01 Waltz Practice',
    )!
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const audioSource = await page.locator('audio').getAttribute('src')
    await page
      .getByRole('button', { name: '画像の位置を調整', exact: true })
      .click()
    let editor = page.getByRole('dialog', {
      name: '画像の位置を調整',
      exact: true,
    })
    await expect(editor.getByRole('slider', { name: '拡大率' })).toBeEnabled()
    await editor.getByRole('slider', { name: '拡大率' }).fill('150')
    await editor.getByRole('slider', { name: '左右の位置' }).fill('25')
    await editor.getByRole('slider', { name: '上下の位置' }).fill('75')
    const preview = editor.locator('.cover-adjust-preview')
    await preview.scrollIntoViewIfNeeded()
    const box = (await preview.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      box.x + box.width / 2 + 20,
      box.y + box.height / 2 + 10,
      { steps: 5 },
    )
    await page.mouse.up()
    await expect
      .poll(async () =>
        Number(
          await editor.getByRole('slider', { name: '左右の位置' }).inputValue(),
        ),
      )
      .toBeLessThan(25)
    await expect
      .poll(async () =>
        Number(
          await editor.getByRole('slider', { name: '上下の位置' }).inputValue(),
        ),
      )
      .toBeGreaterThan(75)
    const previewStyle = (await preview.locator('img').getAttribute('style'))!
    await page.screenshot({
      path: 'test-results/cover-adjust.png',
      fullPage: true,
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(page.locator('.cover-zoom img')).toHaveAttribute(
      'style',
      previewStyle,
    )
    await expect(page.locator('.now-playing img')).toHaveAttribute(
      'style',
      previewStyle,
    )
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(await readFile(path.join(initial.root, album.coverPath!))).toEqual(
      png,
    )
    expect(
      await readFile(path.join(source, '01 Waltz Practice', 'cover.png')),
    ).toEqual(png)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page
      .getByRole('button', { name: '画像の位置を調整', exact: true })
      .click()
    editor = page.getByRole('dialog', { name: '画像の位置を調整', exact: true })
    await editor.getByRole('slider', { name: '拡大率' }).fill('200')
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(page.locator('.cover-zoom img')).toHaveAttribute(
      'style',
      previewStyle,
    )
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await expect(
      page
        .locator('.album-card')
        .filter({ hasText: '01 Waltz Practice' })
        .locator('img'),
    ).toHaveAttribute('style', previewStyle)
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(page.locator('.album-card img')).toHaveAttribute(
      'style',
      previewStyle,
    )
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card img')).toHaveAttribute(
      'style',
      previewStyle,
    )
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: 'ジャケットを拡大', exact: true })
      .click()
    await expect(
      page
        .getByRole('dialog', { name: 'ジャケット画像', exact: true })
        .locator('img'),
    ).toHaveAttribute('style', previewStyle)
    await page.keyboard.press('Escape')
    await page
      .getByRole('button', { name: '画像の位置を調整', exact: true })
      .click()
    editor = page.getByRole('dialog', { name: '画像の位置を調整', exact: true })
    await editor
      .getByRole('button', { name: '中央・100%に戻す', exact: true })
      .click()
    await expect(editor.getByRole('slider', { name: '拡大率' })).toHaveValue(
      '100',
    )
    await expect(
      editor.getByRole('slider', { name: '左右の位置' }),
    ).toHaveValue('50')
    await expect(
      editor.getByRole('slider', { name: '上下の位置' }),
    ).toHaveValue('50')
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect(
      await editor.evaluate(
        (element) => element.scrollHeight <= element.clientHeight,
      ),
    ).toBe(true)
    await page.screenshot({
      path: 'test-results/cover-adjust-narrow.png',
      fullPage: true,
    })
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('cover:adjust')
      ipcMain.handle('cover:adjust', () => {
        throw new Error('テスト用の保存失敗')
      })
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('テスト用の保存失敗')
    await expect(editor.getByRole('slider', { name: '拡大率' })).toHaveValue(
      '100',
    )
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(page.locator('.cover-zoom img')).toHaveAttribute(
      'style',
      previewStyle,
    )
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('audio import, automatic cover, image import/drop, validation, duplicate import and narrow layout', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-cover-e2e-'))
  const root = path.join(workspace, 'library')
  const other = path.join(workspace, 'other-library')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile, { recursive: true })
  await mkdir(other, { recursive: true })
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', root])
  const cover = path.join(workspace, 'selected.png')
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    const png = Buffer.from(
      await app.evaluate(({ nativeImage }) =>
        Array.from(
          nativeImage
            .createFromBitmap(Buffer.from([160, 100, 120, 255]), {
              width: 1,
              height: 1,
            })
            .toPNG(),
        ),
      ),
    )
    const replacement = Buffer.from(
      await app.evaluate(({ nativeImage }) =>
        Array.from(
          nativeImage
            .createFromBitmap(
              Buffer.from([20, 220, 30, 255, 20, 220, 30, 255]),
              { width: 2, height: 1 },
            )
            .toPNG(),
        ),
      ),
    )
    await writeFile(cover, replacement)
    await writeFile(path.join(root, '01 Waltz Practice', 'cover.png'), png)
    const choose = async (target: string) =>
      app.evaluate(({ dialog }, selected) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [selected],
        })) as typeof dialog.showOpenDialog
      }, target)
    await choose(root)
    await page
      .getByRole('button', { name: '音源を取り込む', exact: true })
      .click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.locator('.album-card img')).toHaveCount(1)
    expect(
      await page
        .locator('.album-card img')
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    ).toBe(1)
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await expect
      .poll(() =>
        page
          .locator('.now-playing img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(1)
    await choose(cover)
    await page.getByRole('button', { name: '画像を変更', exact: true }).click()
    await expect(page.locator('.busy-badge')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect
      .poll(async () => {
        const snapshot = await page.evaluate(() => window.libraryApi.rescan())
        return snapshot.albums.find((a) => a.title === '01 Waltz Practice')
          ?.coverPath
      })
      .toMatch(/^\.dance-covers\//)
    await expect
      .poll(() =>
        page
          .locator('.cover-zoom img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(2)
    await expect
      .poll(() =>
        page
          .locator('.now-playing img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(2)
    await page
      .getByRole('button', { name: '画像の位置を調整', exact: true })
      .click()
    await expect
      .poll(() =>
        page
          .locator('.cover-adjust-preview img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(2)
    await page.getByRole('button', { name: 'キャンセル', exact: true }).click()
    expect(await readFile(cover)).toEqual(replacement)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await expect
      .poll(() =>
        page
          .locator('.album-card img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(2)
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    expect(
      await readFile(path.join(root, '01 Waltz Practice', 'cover.png')),
    ).toEqual(png)
    await page.getByRole('button', { name: 'ジャケットを拡大' }).click()
    await expect(
      page.getByRole('dialog', { name: 'ジャケット画像' }),
    ).toBeVisible()
    await expect
      .poll(() =>
        page
          .getByRole('dialog', { name: 'ジャケット画像' })
          .locator('img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(2)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const beforeDrop = await page.evaluate(
      async () =>
        (await window.libraryApi.rescan()).albums.find(
          (a) => a.title === '01 Waltz Practice',
        )!.coverPath,
    )
    const data = await page.evaluateHandle((bytes) => {
      const transfer = new DataTransfer()
      transfer.items.add(
        new File([new Uint8Array(bytes)], 'drop.png', { type: 'image/png' }),
      )
      return transfer
    }, Array.from(png))
    await page
      .locator('.cover-drop')
      .dispatchEvent('drop', { dataTransfer: data })
    await expect(page.locator('.busy-badge')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.libraryApi.rescan())).albums.find(
            (a) => a.title === '01 Waltz Practice',
          )!.coverPath,
      )
      .not.toBe(beforeDrop)
    await expect
      .poll(() =>
        page
          .locator('.cover-zoom img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(1)
    await expect
      .poll(() =>
        page
          .locator('.now-playing img')
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBe(1)
    const validation = await page.evaluate(async () => {
      try {
        await window.libraryApi.savePreferences({
          volume: 5,
          speed: 400,
          playbackMode: 'single',
        })
        return false
      } catch {
        return true
      }
    })
    expect(validation).toBe(true)
    for (const type of ['image/jpeg', 'image/webp']) {
      const registered = await page.evaluate(async (mime) => {
        const canvas = document.createElement('canvas')
        canvas.width = 8
        canvas.height = 8
        const context = canvas.getContext('2d')!
        context.fillStyle = '#6d5bd0'
        context.fillRect(0, 0, 8, 8)
        const blob = await new Promise<Blob>((resolve) =>
          canvas.toBlob((value) => resolve(value!), mime),
        )
        if (blob.type !== mime) throw new Error(`Encoder unavailable: ${mime}`)
        const snapshot = await window.libraryApi.rescan()
        const id = snapshot.albums.find(
          (a) => a.title === '01 Waltz Practice',
        )!.id
        return (
          await window.libraryApi.importCover(id, await blob.arrayBuffer())
        ).albums.find((a) => a.id === id)!.coverPath
      }, type)
      expect(registered).toMatch(/^\.dance-covers\//)
    }
    const isolation = await page.evaluate(() => ({
      node: typeof Reflect.get(window, 'require'),
      process: typeof Reflect.get(window, 'process'),
    }))
    expect(isolation).toEqual({ node: 'undefined', process: 'undefined' })
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({ path: 'test-results/narrow.png', fullPage: true })
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await chooseImport(app, page, [other])
    await expect(page.getByRole('alert')).toContainText(
      '取り込める音源がありません',
    )
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await chooseImport(app, page, [root])
    await expect(page.locator('.import-summary')).toContainText(
      '0曲をアプリに保存',
    )
    await expect(page.locator('.import-summary')).toContainText(
      '6曲は取り込み済み',
    )
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(
      (await page.evaluate(() => window.libraryApi.rescan())).albums.length,
    ).toBe(3)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('MP3 and M4A decode and seek in Electron', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-formats-e2e-'))
  const library = path.join(workspace, 'library')
  const album = path.join(library, 'Format Check')
  const profile = path.join(workspace, 'profile')
  await mkdir(album, { recursive: true })
  await mkdir(profile, { recursive: true })
  const ffmpeg = process.env.FFMPEG_PATH || '/opt/homebrew/bin/ffmpeg'
  try {
    for (const extension of ['mp3', 'm4a']) {
      execFileSync(ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=6',
        '-metadata',
        `title=Original ${extension}`,
        '-metadata',
        'track=1',
        path.join(album, `01 tone.${extension}`),
      ])
    }
  } catch {
    await rm(workspace, { recursive: true, force: true })
    test.skip(
      true,
      'MP3/M4A合成テストにはffmpegが必要です（FFMPEG_PATHで指定可能）。',
    )
    return
  }
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      speed: 100,
      volume: 0,
      width: 1100,
      height: 760,
    }),
  )
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [
      path.join(album, '01 tone.mp3'),
      path.join(album, '01 tone.m4a'),
    ])
    await page.getByRole('button', { name: 'Format Check' }).click()
    for (const extension of ['mp3', 'm4a']) {
      await page
        .getByRole('button', {
          name: `Original ${extension}を再生`,
          exact: true,
        })
        .click()
      await expect(
        page.getByRole('button', { name: '一時停止', exact: true }),
      ).toBeVisible()
      await expect
        .poll(() =>
          page
            .locator('audio')
            .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
        )
        .toBeGreaterThan(0)
      await page
        .getByRole('slider', { name: '再生位置', exact: true })
        .fill('3')
      await expect
        .poll(() =>
          page
            .locator('audio')
            .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
        )
        .toBeGreaterThanOrEqual(3)
      await expect(page.getByRole('alert')).toHaveCount(0)
      await page.getByRole('button', { name: '停止', exact: true }).click()
    }
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('development renderer loads with CSP and validated IPC', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-dev-e2e-'))
  const library = path.join(workspace, 'library')
  await mkdir(library)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', library])
  const resolved = await resolveConfig({}, 'serve')
  const renderer = resolved.config?.renderer
  if (!renderer) throw new Error('Renderer configuration is missing')
  const server = await createServer({
    ...renderer,
    server: { ...renderer.server, host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  const address = server.resolvedUrls?.local[0]
  if (!address) throw new Error('Development server did not start')
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: address.replace(/\/$/, ''),
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [selected],
      })) as typeof dialog.showOpenDialog
    }, library)
    await page
      .getByRole('button', { name: '音源を取り込む', exact: true })
      .click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    await app.close()
    await server.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('legacy library migration preserves metadata and plays independently after source removal', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-migrate-e2e-'))
  const original = path.join(workspace, 'original')
  const profile = path.join(workspace, 'profile')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', original])
  const legacy = new LibraryService()
  const before = await legacy.open(original)
  const waltz = before.albums.find((a) => a.title === '01 Waltz Practice')!
  legacy.close()
  const db = new Database(path.join(original, 'library.sqlite'))
  db.prepare(
    "UPDATE albums SET title = 'My saved CD', memo = 'keep my notes' WHERE id = ?",
  ).run(waltz.id)
  db.exec(
    'DROP TABLE track_tags; DROP TABLE album_tags; DROP TABLE tags; DROP TABLE imported_files; DROP TABLE import_sources; PRAGMA user_version = 1;',
  )
  db.close()
  await mkdir(profile)
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: original,
      speed: 95,
      volume: 0,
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
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(
      page.getByRole('button', { name: 'My saved CD', exact: false }),
    ).toBeVisible()
    const snapshot = await page.evaluate(() => window.libraryApi.rescan())
    expect(snapshot.root).toBe(await realpath(path.join(profile, 'Library')))
    const saved = snapshot.albums.find((a) => a.id === waltz.id)!
    expect(saved.memo).toBe('keep my notes')
    expect(saved.tracks[0].id).toBe(waltz.tracks[0].id)
    const sourceDb = new Database(path.join(original, 'library.sqlite'), {
      readonly: true,
    })
    expect(sourceDb.pragma('user_version', { simple: true })).toBe(1)
    sourceDb.close()
    await rm(original, { recursive: true, force: true })
    await page
      .getByRole('button', { name: 'My saved CD', exact: false })
      .click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(
      page.getByRole('button', { name: 'My saved CD', exact: false }),
    ).toBeVisible()
    await expect(
      page.getByRole('spinbutton', { name: '再生速度（%）' }),
    ).toHaveValue('95')
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a stale preload shows restart instructions and disables import instead of throwing', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-stale-preload-'))
  const oldPreload = path.join(workspace, 'old-preload.cjs')
  await writeFile(
    oldPreload,
    `
    const { contextBridge } = require('electron')
    contextBridge.exposeInMainWorld('libraryApi', {
      initialize: async () => { throw new Error('旧APIの初期化は呼ばれないこと') },
      chooseLibrary: async () => null,
      rescan: async () => null,
      chooseCover: async () => null,
      importCover: async () => null,
      savePreferences: async () => {},
    })
  `,
  )
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    await app.firstWindow()
    const nextWindow = app.waitForEvent('window')
    await app.evaluate(async ({ BrowserWindow }, preload) => {
      const window = new BrowserWindow({
        webPreferences: {
          preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      await window.loadFile('out/renderer/index.html')
    }, oldPreload)
    const page = await nextWindow
    await expect(page.getByRole('alert')).toContainText(
      'アプリを完全に終了してから起動し直してください',
    )
    await expect(page.getByRole('alert')).not.toContainText('is not a function')
    await expect(
      page.getByRole('button', { name: '音源を取り込む', exact: true }),
    ).toBeDisabled()
    await expect(
      page.getByRole('button', { name: '音源を追加', exact: true }),
    ).toBeDisabled()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a previous audio folder without library.sqlite initializes successfully and opens the import dialog', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-legacy-folder-e2e-'),
  )
  const original = path.join(workspace, 'audio')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', original])
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: original,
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
  try {
    const page = await app.firstWindow()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.locator('.library-path')).toContainText('Library')
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = (async () => ({
        canceled: true,
        filePaths: [],
      })) as typeof dialog.showOpenDialog
    })
    await page
      .getByRole('button', { name: '音源を取り込む', exact: true })
      .click()
    await expect(page.locator('.busy-badge')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.locator('.album-card')).toHaveCount(3)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album editor saves metadata, keeps playback, handles cancel/errors and persists edits', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-edit-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    let editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await expect(editor).toBeVisible()
    await expect(editor.getByLabel('アルバム名')).toHaveValue(
      '01 Waltz Practice',
    )
    await editor.getByLabel('アルバム名').fill('取り消す名前')
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0)
    const audioSource = await page.locator('audio').getAttribute('src')
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor.getByLabel('アルバム名').fill('   ')
    await expect(
      editor.getByRole('button', { name: '保存する', exact: true }),
    ).toBeDisabled()
    await editor.getByLabel('アルバム名').fill('レッスン用ワルツ')
    await editor.getByLabel('アーティスト名').fill('Dance Orchestra')
    await editor.getByLabel('メモ').fill('初級クラス\nゆっくり練習')
    await page.screenshot({
      path: 'test-results/album-editor.png',
      fullPage: true,
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'レッスン用ワルツ', exact: true }),
    ).toBeVisible()
    await expect(page.locator('.album-information')).toContainText(
      'Dance Orchestra',
    )
    await expect(page.locator('.album-memo')).toHaveText(
      '初級クラス\nゆっくり練習',
    )
    await expect(page.locator('.now-playing')).toContainText('レッスン用ワルツ')
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await page.screenshot({
      path: 'test-results/album-edited.png',
      fullPage: true,
    })
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(
      page.getByRole('button', { name: /レッスン用ワルツ/ }),
    ).toBeVisible()
    await chooseImport(app, page, [source])
    await expect(
      page.getByRole('button', { name: /レッスン用ワルツ/ }),
    ).toBeVisible()
    const invalid = await page.evaluate(async () => {
      const snapshot = await window.libraryApi.rescan()
      const album = snapshot.albums.find((a) => a.title === 'レッスン用ワルツ')!
      try {
        await window.libraryApi.updateAlbum(album.id, {
          title: ' ',
          artist: '',
          memo: '',
        })
        return false
      } catch {
        return true
      }
    })
    expect(invalid).toBe(true)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await page.getByRole('button', { name: /レッスン用ワルツ/ }).click()
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await expect(editor.getByLabel('アーティスト名')).toHaveValue(
      'Dance Orchestra',
    )
    await expect(editor.getByLabel('メモ')).toHaveValue(
      '初級クラス\nゆっくり練習',
    )
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('album:update')
      ipcMain.handle('album:update', () => {
        throw new Error('テスト用の保存エラー')
      })
    })
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor.getByLabel('アルバム名').fill('入力内容を保持')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText(
      'テスト用の保存エラー',
    )
    await expect(editor.getByLabel('アルバム名')).toHaveValue('入力内容を保持')
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'レッスン用ワルツ', exact: true }),
    ).toBeVisible()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('track management edits, adds, confirms deletion, persists trash and restores without changing originals', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-track-management-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const original = path.join(
    source,
    '01 Waltz Practice',
    '01 Original tone.wav',
  )
  const additional = path.join(
    source,
    'Latin',
    '02 Rumba Practice',
    '01 Original tone.wav',
  )
  const originalBytes = await readFile(original)
  const additionalBytes = await readFile(additional)
  await mkdir(profile)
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
  const launch = () =>
    electron.launch({
      executablePath: require('electron'),
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [path.dirname(original)])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    let editor = page.getByRole('dialog', {
      name: '曲の情報を編集',
      exact: true,
    })
    await editor
      .getByLabel('曲名', { exact: false })
      .fill('キャンセルされる曲名')
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '01 Original toneを再生', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0)
    const audioSource = await page.locator('audio').getAttribute('src')
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    editor = page.getByRole('dialog', { name: '曲の情報を編集', exact: true })
    await editor.getByLabel('曲名', { exact: false }).fill('   ')
    await expect(
      editor.getByRole('button', { name: '保存する', exact: true }),
    ).toBeDisabled()
    await editor.getByLabel('曲名', { exact: false }).fill('練習用ワルツ')
    await editor
      .getByLabel('アーティスト名', { exact: true })
      .fill('Dance Band')
    await editor.getByLabel('トラック番号（曲順）', { exact: true }).fill('0')
    await editor
      .getByLabel('メモ', { exact: true })
      .fill('初級クラス\nゆっくり練習')
    await page.screenshot({
      path: 'test-results/track-editor.png',
      fullPage: true,
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(page.locator('.track-table tbody tr').first()).toContainText(
      '練習用ワルツ',
    )
    await expect(page.locator('.track-table .track-memo')).toHaveText(
      '初級クラス\nゆっくり練習',
    )
    await expect(page.locator('.now-playing')).toContainText('練習用ワルツ')
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file],
      })) as typeof dialog.showOpenDialog
    }, additional)
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(3)
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    await expect(page.locator('.import-summary')).toContainText(
      '1曲は取り込み済み',
    )
    await expect(page.locator('.track-table tbody tr')).toHaveCount(3)
    await clickTrackMenuItem(page, '練習用ワルツ', '練習用ワルツを削除')
    let confirmation = page.getByRole('dialog', {
      name: '曲を削除しますか？',
      exact: true,
    })
    await expect(confirmation).toContainText('現在の再生を停止')
    await confirmation
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(3)
    await clickTrackMenuItem(page, '練習用ワルツ', '練習用ワルツを削除')
    confirmation = page.getByRole('dialog', {
      name: '曲を削除しますか？',
      exact: true,
    })
    await confirmation
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(confirmation).toHaveCount(0)
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await expect(page.locator('.now-playing')).toContainText(
      '音楽を選んではじめましょう',
    )
    await page
      .getByRole('button', { name: '削除した曲を表示', exact: true })
      .click()
    let deleted = page.getByRole('dialog', { name: '削除した曲', exact: true })
    await expect(deleted).toContainText('練習用ワルツ')
    await page.screenshot({
      path: 'test-results/deleted-tracks.png',
      fullPage: true,
    })
    await deleted.getByRole('button', { name: '閉じる', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await chooseImport(app, page, [path.dirname(original)])
    await expect(page.locator('.collection-count')).toContainText('2曲')
    expect(await readFile(original)).toEqual(originalBytes)
    expect(await readFile(additional)).toEqual(additionalBytes)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page
      .getByRole('button', { name: '削除した曲を表示', exact: true })
      .click()
    deleted = page.getByRole('dialog', { name: '削除した曲', exact: true })
    await deleted
      .getByRole('button', { name: '練習用ワルツを復元', exact: true })
      .click()
    await expect(deleted).toContainText('削除した曲はありません')
    await deleted.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(3)
    await expect(page.locator('.track-table tbody tr').first()).toContainText(
      '練習用ワルツ',
    )
    await expect(page.locator('.track-table .track-memo')).toHaveText(
      '初級クラス\nゆっくり練習',
    )
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await page.screenshot({
      path: 'test-results/track-management.png',
      fullPage: true,
    })
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

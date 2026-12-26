import { test, expect, _electron as electron } from '@playwright/test'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  unlink,
  realpath,
  readdir,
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
import {
  BlobWriter,
  Uint8ArrayReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import { expectFixedEditorFooter } from '../helpers/editor-footer'
import { openNativePlayerInfo } from '../helpers/player-info'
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
  confirm = true,
) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: selected,
    })) as typeof dialog.showOpenDialog
  }, paths)
  await page.getByRole('button', { name: '音源を追加', exact: true }).click()
  if (confirm) {
    const importDialog = page.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    await importDialog
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    // Wait for the confirmation render before observing the final idle state.
    await expect(importDialog).not.toBeVisible()
  }
  await expect(page.locator('.main-content')).toHaveAttribute(
    'aria-busy',
    'false',
  )
}

test('the album return bar stays above the scrollable track list', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-scroll-'))
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const folder = path.join(source, '01 Waltz Practice')
  const audio = await readFile(path.join(folder, '01 Original tone.wav'))
  await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      writeFile(path.join(folder, `${index + 3} Practice.wav`), audio),
    ),
  )
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('heading', { name: 'CD棚を、ここから。' }),
    ).toBeVisible()
    await chooseImport(app, page, [folder])
    const card = page.getByRole('button', { name: '01 Waltz Practice' })
    await card.click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(14)
    const main = page.locator('.main-content')
    const backBar = page.locator('.album-back-bar')
    for (const width of [920, 1540]) {
      await page.setViewportSize({ width, height: 640 })
      const before = (await backBar.boundingBox())!
      await main.evaluate((element) => {
        element.scrollTop = 380
      })
      expect(
        await main.evaluate((element) => element.scrollTop),
      ).toBeGreaterThan(200)
      expect(await backBar.boundingBox()).toEqual(before)
      expect((await main.boundingBox())!.y).toBeCloseTo(
        before.y + before.height,
      )
      await main.evaluate((element) => {
        element.scrollTop = 0
      })
    }
    await main.evaluate((element) => {
      element.scrollTop = 380
    })
    await backBar.getByRole('button', { name: 'CD棚に戻る' }).click()
    await expect(card).toBeVisible()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album overflow round trips a CSV and previews changes before updating', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-csv-'))
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await chooseImport(app, page, [path.join(source, '01 Waltz Practice')])
    await page
      .getByRole('button', { name: '01 Waltz Practice', exact: true })
      .click()
    const overflow = page.getByRole('button', {
      name: '01 Waltz Practiceのアルバム操作',
    })
    const editAlbum = page.getByRole('button', {
      name: '情報を編集',
      exact: true,
    })
    const info = await openNativePlayerInfo(page)
    for (const width of [920, 1280]) {
      await page.setViewportSize({ width, height: 760 })
      const [edit, more] = await Promise.all([
        editAlbum.boundingBox(),
        overflow.boundingBox(),
      ])
      expect(more!.y).toBeCloseTo(edit!.y, 0)
      expect(more!.x - (edit!.x + edit!.width)).toBeCloseTo(8, 0)
      await expect(overflow).toBeInViewport({ ratio: 1 })
    }
    await info.getByRole('button', { name: '再生詳細を閉じる' }).click()
    const file = path.join(workspace, 'album.csv')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, file)
    await overflow.click()
    await page.getByRole('menuitem', { name: '曲情報をCSVで書き出す' }).click()
    const notifications = page.getByRole('region', {
      name: '通知',
      exact: true,
    })
    await expect(notifications.getByRole('status')).toHaveText(
      '曲情報をCSVで書き出しました。',
    )
    await notifications.getByRole('button', { name: /通知を閉じる/ }).click()
    await expect(notifications.getByRole('status')).toHaveCount(0)
    const csv = await readFile(file, 'utf8')
    const changed = csv
      .replace(
        '"01 Original tone","","1","","","",""',
        '"練習曲","","2","118.5","マンボ","デモ",""',
      )
      .replace(
        '"02 Short tone","","2","","","",""',
        '"02 Short tone","","1","","ワルツ","",""',
      )
    await overflow.click()
    await page.getByRole('menuitem', { name: 'CSVから一括更新' }).click()
    const editor = page.getByRole('dialog', { name: 'CSVから一括更新' })
    const upload = editor.getByLabel('CSVファイル')
    const save = editor.getByRole('button', { name: '一括更新する' })
    await upload.setInputFiles({
      name: 'album.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(changed.replace('ワルツ', 'ワツル')),
    })
    await expect(editor.getByRole('alert')).toContainText('ワツル')
    await expect(save).toBeDisabled()
    await upload.setInputFiles({
      name: 'album.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(changed),
    })
    await expect(editor.getByRole('status')).toHaveText('2曲を更新')
    expect(
      await page.evaluate(
        async () =>
          (await window.libraryApi.initialize()).library!.albums[0].tracks[0]
            .title,
      ),
    ).toBe('01 Original tone')
    await page.evaluate(async () => {
      const first = (await window.libraryApi.initialize()).library!.albums[0]
        .tracks[0]
      await window.libraryApi.updateTrack(first.id, {
        title: first.title,
        artist: first.artist,
        trackNumber: first.trackNumber,
        memo: '確認中に編集',
      })
    })
    await save.click()
    await expect(editor.getByRole('alert')).toContainText(
      '確認後に曲の情報が変わりました',
    )
    await upload.setInputFiles({
      name: 'album.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(changed),
    })
    await expect(editor.getByRole('status')).toHaveText('2曲を更新')
    await save.click()
    await expect(editor).toHaveCount(0)
    const rows = page.locator('.track-table tbody tr .track-tag-name')
    await expect(rows).toHaveText(['02 Short tone', '練習曲'])
    const tracks = await page.evaluate(
      async () =>
        (await window.libraryApi.initialize()).library!.albums[0].tracks,
    )
    expect(tracks.map(({ bpm, tags }) => ({ bpm, tags }))).toEqual([
      { bpm: null, tags: ['ワルツ'] },
      { bpm: 118.5, tags: ['デモ', 'マンボ'] },
    ])
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Electron album search combines dance styles and scopes album playback', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-search-'))
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const folder = path.join(source, '01 Waltz Practice')
  const audioFile = await readFile(path.join(folder, '01 Original tone.wav'))
  audioFile[200] ^= 1
  await writeFile(path.join(folder, '03 Tango tone.wav'), audioFile)
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await chooseImport(app, page, [folder])
    await page.evaluate(async () => {
      await window.libraryApi.savePreferences({
        speed: 100,
        volume: 0,
        playbackMode: 'continuous',
        selectOnly: true,
      })
      const album = (await window.libraryApi.initialize()).library!.albums[0]
      for (const track of album.tracks.filter(
        (item) => item.trackNumber !== 2,
      )) {
        await window.libraryApi.updateTrack(track.id, {
          title: track.title,
          artist: track.trackNumber === 1 ? '' : '練習バンド',
          memo: track.memo,
          trackNumber: track.trackNumber,
          tags: track.trackNumber === 1 ? ['Waltz'] : ['タンゴ', 'Mambo'],
          bpm: track.trackNumber === 1 ? 81 : 116,
        })
      }
    })
    await page.reload()
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    const search = page.getByRole('button', {
      name: '曲名・種目・テンポで絞り込む',
      exact: true,
    })
    const dialog = page.getByRole('dialog', { name: 'アルバム内を絞り込む' })
    const apply = dialog.getByRole('button', { name: '適用', exact: true })
    const rows = page.locator('.track-table tbody tr')
    await page.setViewportSize({ width: 920, height: 640 })
    const first = rows.filter({ hasText: '01 Original tone' })
    await expect(first.getByText('—', { exact: true })).toHaveCount(0)
    await expect(rows.filter({ hasText: '03 Tango tone' })).toContainText(
      '練習バンド',
    )
    const [rowBounds, titleBounds, tagBounds] = await Promise.all([
      first.boundingBox(),
      first.locator('.track-tag-name').boundingBox(),
      first.locator('.tag-chip').boundingBox(),
    ])
    expect(rowBounds!.height).toBeLessThanOrEqual(48)
    expect(titleBounds!.x + titleBounds!.width).toBeLessThan(tagBounds!.x)
    expect(titleBounds!.y + titleBounds!.height / 2).toBeCloseTo(
      tagBounds!.y + tagBounds!.height / 2,
      0,
    )
    await search.click()
    await dialog
      .getByRole('group', { name: 'スタンダード', exact: true })
      .getByRole('checkbox', { name: 'ワルツ', exact: true })
      .check()
    await dialog
      .getByRole('group', { name: 'パーティダンス', exact: true })
      .getByRole('checkbox', { name: 'マンボ', exact: true })
      .check()
    await dialog.getByRole('searchbox').fill('ｔａｎｇｏ')
    await apply.click()
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('03 Tango tone')
    await search.click()
    await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2)
    await dialog.getByRole('searchbox').fill('')
    await apply.click()
    await expect(search.getByText('2種目')).toBeVisible()
    await expect(rows).toHaveCount(2)

    const mode = page.getByRole('combobox', { name: '再生バーのモード' })
    const play = page.getByRole('button', { name: '再生', exact: true })
    const title = page.locator('.now-playing strong')
    const finishTrack = async () => {
      await expect(
        page.getByRole('button', { name: '一時停止', exact: true }),
      ).toBeVisible()
      await page.locator('audio').evaluate((element) => {
        const audio = element as HTMLAudioElement
        audio.currentTime = audio.duration - 0.1
      })
    }
    await mode.selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Original toneを選択', exact: true })
      .click()
    await play.click()
    await finishTrack()
    await expect(title).toHaveText('03 Tango tone')
    await finishTrack()
    await expect(play).toBeVisible()
    await expect(title).toHaveText('03 Tango tone')

    await mode.selectOption('repeat-album')
    await page
      .getByRole('button', { name: '03 Tango toneを再生', exact: true })
      .click()
    await finishTrack()
    await expect(title).toHaveText('01 Original tone')
    await search.click()
    await dialog.getByRole('button', { name: 'クリア', exact: true }).click()
    await apply.click()
    await expect(rows).toHaveCount(3)

    await search.click()
    await dialog.getByRole('checkbox', { name: 'ワルツ', exact: true }).check()
    await dialog.getByRole('combobox', { name: '単位' }).selectOption('mpm')
    const lower = dialog.getByRole('textbox', { name: '下限' })
    const upper = dialog.getByRole('textbox', { name: '上限' })
    await lower.fill('２７')
    await upper.fill('26')
    await apply.click()
    await expect(dialog.getByRole('alert')).toHaveText(
      '上限は下限以上にしてください。',
    )
    await upper.fill('29')
    await apply.click()
    await expect(search.getByText('27〜29 MPM')).toBeVisible()
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('01 Original tone')
    await mode.selectOption('continuous')
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await finishTrack()
    await expect(play).toBeVisible()
    await expect(title).toHaveText('01 Original tone')
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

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
    const footer = page.getByRole('contentinfo', { name: '音楽プレーヤー' })
    const openPlayingAlbum = footer.getByRole('button', {
      name: '再生中のアルバムを開く',
      exact: true,
    })
    const info = page.getByRole('complementary', { name: '曲の情報' })
    await expect(openPlayingAlbum).toBeDisabled()
    await expect(info).toHaveCount(0)
    await expect(footer.getByRole('slider', { name: '音量' })).toHaveCount(0)
    await openNativePlayerInfo(page)
    const bottomSeek = footer.getByRole('slider', {
      name: '再生位置',
      exact: true,
    })
    const [infoBounds, footerBounds, libraryBounds, triggerBounds, seekBounds] =
      await Promise.all([
        info.boundingBox(),
        footer.boundingBox(),
        page.locator('.main-content').boundingBox(),
        footer
          .getByRole('button', { name: '再生詳細を開く', exact: true })
          .boundingBox(),
        bottomSeek.boundingBox(),
      ])
    expect(infoBounds!.y + infoBounds!.height).toBeCloseTo(footerBounds!.y, 0)
    expect(libraryBounds!.x + libraryBounds!.width).toBeLessThanOrEqual(
      infoBounds!.x,
    )
    expect(footerBounds!.height).toBeLessThan(70)
    expect(seekBounds!.width).toBeLessThan(380)
    expect(
      footerBounds!.x +
        footerBounds!.width -
        triggerBounds!.x -
        triggerBounds!.width,
    ).toBeLessThan(30)
    const sidebar = page.getByRole('complementary', {
      name: 'ライブラリのサイドバー',
    })
    const collapseSidebar = page.getByRole('button', {
      name: 'サイドバーを折りたたむ',
    })
    const expandSidebar = page.getByRole('button', {
      name: 'サイドバーを広げる',
    })
    await expect(collapseSidebar).toHaveAttribute('aria-expanded', 'true')
    const expandedSidebarWidth = (await sidebar.boundingBox())!.width
    await collapseSidebar.press('Enter')
    await expect(expandSidebar).toBeFocused()
    await expect(expandSidebar).toHaveAttribute('aria-expanded', 'false')
    await expect(sidebar).toHaveCSS('width', '64px')
    for (const name of [
      'CD棚',
      'プレイリスト',
      'グループ',
      '音源を追加',
      '設定',
      'アプリのバージョン・更新',
    ]) {
      await expect(
        sidebar.getByRole('button', { name, exact: true }),
      ).toBeVisible()
    }
    expect(
      (await page.locator('.main-content').boundingBox())!.width,
    ).toBeGreaterThan(libraryBounds!.width)
    expect(await info.boundingBox()).toEqual(infoBounds)
    expect(await footer.boundingBox()).toEqual(footerBounds)
    await page.screenshot({
      path: 'test-results/desktop-sidebar-collapsed.png',
    })
    await expandSidebar.click()
    expect((await sidebar.boundingBox())!.width).toBe(expandedSidebarWidth)
    await expect(
      info.getByRole('button', { name: '再生中のアルバムを開く' }),
    ).toHaveCount(0)
    const emptyTitle = info.getByRole('heading', {
      name: '曲を選択してください',
    })
    await expect(emptyTitle).toBeVisible()
    await expect(info.getByText('DANCE MUSIC', { exact: true })).toBeVisible()
    await expect(
      info.getByRole('button', { name: 'パネルで再生' }),
    ).toBeDisabled()
    await expect(
      info.getByRole('slider', { name: 'パネルの再生位置' }),
    ).toBeDisabled()
    await expect(info.getByRole('slider', { name: '音量' })).toBeEnabled()
    await page.screenshot({
      path: 'test-results/desktop-player-info-empty.png',
    })
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(emptyTitle).toHaveCount(0)
    await expect(
      info.getByRole('heading', { name: '01 Original tone' }),
    ).toBeVisible()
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
    await info
      .getByRole('button', { name: 'パネルで一時停止', exact: true })
      .click()
    await expect(
      footer.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    const infoSeek = info.getByRole('slider', { name: 'パネルの再生位置' })
    await infoSeek.fill('1')
    await expect(bottomSeek).toHaveValue('1')
    await info
      .getByRole('button', { name: 'パネルで再生', exact: true })
      .click()
    await expect(
      info.getByRole('button', { name: 'パネルで一時停止', exact: true }),
    ).not.toBeFocused()
    await expect(
      footer.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await info
      .getByRole('button', { name: 'パネルで停止', exact: true })
      .click()
    await expect(bottomSeek).toHaveValue('0')
    const speedValue = info.getByRole('button', { name: /^再生速度 / })
    await expect(speedValue).toHaveAttribute(
      'title',
      'ダブルクリックで速度を入力',
    )
    await speedValue.click()
    const speedDialog = page.getByRole('dialog', { name: '再生速度を入力' })
    await expect(speedDialog).toBeHidden()
    await speedValue.dblclick()
    const speedInput = speedDialog.getByRole('textbox')
    await expect(speedInput).toBeFocused()
    await speedInput.fill('120')
    await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 1)
    await speedInput.press('Escape')
    await expect(speedDialog).toBeHidden()
    await expect(speedValue).toHaveText('100%')
    await speedValue.press('Enter')
    await expect(speedInput).toHaveValue('100')
    await speedInput.fill('120')
    await speedInput.press('Enter')
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '120%',
    )
    await page.getByRole('button', { name: '速度を5%下げる' }).click()
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '115%',
    )
    await page.getByRole('button', { name: '速度を5%上げる' }).click()
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '120%',
    )
    await expect(
      info.getByRole('slider', { name: '速度スライダー', exact: true }),
    ).toHaveCount(0)
    await expect(info.getByRole('slider', { name: '音量' })).toBeVisible()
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
    await info
      .getByRole('button', { name: '再生設定を開く', exact: true })
      .click()
    const pitchSettings = page.getByRole('dialog', {
      name: '再生設定',
      exact: true,
    })
    const keepPitch = pitchSettings.getByRole('switch', {
      name: '音程をキープ',
      exact: true,
    })
    await expect(keepPitch).toBeChecked()
    await keepPitch.uncheck()
    await pitchSettings
      .getByRole('button', { name: '閉じる', exact: true })
      .click()
    await expect(page.locator('audio')).toHaveJSProperty(
      'preservesPitch',
      false,
    )
    await expect(info.getByText('音程も変更', { exact: true })).toBeVisible()
    await page
      .getByRole('button', { name: '02 Short toneを再生', exact: true })
      .click()
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).playbackRate),
      )
      .toBe(1.2)
    await expect(page.locator('audio')).toHaveJSProperty(
      'preservesPitch',
      false,
    )
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const playingSource = await page.locator('audio').getAttribute('src')
    await openPlayingAlbum.locator('.cover').click()
    await expect(openPlayingAlbum).not.toBeFocused()
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await expect(info).toBeVisible()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '02 Rumba Practice' }).click()
    await info
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
      .focus()
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await expect(info).toBeVisible()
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
    await openPlayingAlbum.press('Enter')
    await expect(
      page.getByRole('heading', { name: '01 Waltz Practice', exact: true }),
    ).toBeVisible()
    await expect(
      footer.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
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
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await expect(
      page.getByRole('slider', { name: '再生位置', exact: true }),
    ).toHaveValue('0')
    await openNativePlayerInfo(page)
    await page.getByRole('button', { name: '速度を100%に戻す' }).click()
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '100%',
    )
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
    const rescan = page.getByRole('button', { name: '再読み込み', exact: true })
    await rescan.click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.locator('.collection-count')).toContainText('6曲')
    await unlink(managedTrack)
    await rescan.click()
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
    await speedValue.dblclick()
    await speedInput.fill('93')
    await speedInput.press('Tab')
    await expect(speedDialog).toBeVisible()
    await speedDialog.getByRole('button', { name: '95%で確定' }).click()
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(path.join(userData, 'preferences.json'), 'utf8'),
          ).speed,
      )
      .toBe(95)
    expect(errors).toEqual([])
    await collapseSidebar.click()
    await expect(expandSidebar).toBeVisible()
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(
      page.getByRole('button', { name: 'サイドバーを広げる' }),
    ).toHaveAttribute('aria-expanded', 'false')
    const restoredSidebar = page.getByRole('complementary', {
      name: 'ライブラリのサイドバー',
    })
    await expect(restoredSidebar).toHaveCSS('width', '64px')
    await restoredSidebar
      .getByRole('button', { name: 'プレイリスト', exact: true })
      .click()
    await expect(
      page.getByRole('region', { name: 'プレイリスト', exact: true }),
    ).toBeVisible()
    await openNativePlayerInfo(page)
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '95%',
    )
    await expect(page.locator('audio')).toHaveJSProperty(
      'preservesPitch',
      false,
    )
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('playlists edit order and names, add tracks from menus, persist and delete independently of audio', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-playlist-edit-e2e-'),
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
    await openNativePlayerInfo(page)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    const audioSource = await page.locator('audio').getAttribute('src')
    await page.evaluate(
      async (tracks) => {
        await window.libraryApi.savePlaylist(null, {
          name: '初級クラス',
          entries: tracks.map((track) => ({
            id: crypto.randomUUID(),
            trackId: track.id,
          })),
        })
      },
      [...a.tracks, b.tracks[0]],
    )
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    await page.getByRole('button', { name: '初級クラス', exact: true }).click()
    let editor = page.getByRole('dialog', {
      name: 'プレイリストを作成',
      exact: true,
    })
    let panel = page.getByRole('region', { name: 'プレイリスト', exact: true })
    const rows = () => panel.locator('.playlist-entries tbody > tr')
    await expect(rows()).toHaveCount(3)
    await panel
      .getByRole('button', { name: '1番目のプレイリスト曲の操作', exact: true })
      .click()
    await panel
      .getByRole('menuitem', { name: '1番目の曲を下へ移動', exact: true })
      .click()
    await expect(rows().first()).toContainText('02 Short tone')
    await panel
      .getByRole('button', { name: '3番目のプレイリスト曲の操作', exact: true })
      .click()
    await panel
      .getByRole('menuitem', {
        name: '3番目の曲をプレイリストから外す',
        exact: true,
      })
      .click()
    await expect(rows()).toHaveCount(2)
    await panel.getByRole('button', { name: '曲を追加', exact: true }).click()
    let add = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await add
      .getByRole('region', { name: '曲を探すアルバム', exact: true })
      .getByRole('button', { name: b.title, exact: true })
      .click()
    await add
      .getByRole('checkbox', {
        name: `${b.tracks[0].title}（${b.title}）を選択`,
        exact: true,
      })
      .check()
    await add
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    await expect(rows()).toHaveCount(3)
    await expect(rows().nth(2)).toContainText(b.title)
    await panel
      .getByRole('button', { name: 'プレイリスト名を変更', exact: true })
      .click()
    editor = page.getByRole('dialog', {
      name: 'プレイリスト名を変更',
      exact: true,
    })
    await editor
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('デモ用')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      panel.getByRole('heading', { name: 'デモ用', exact: true }),
    ).toBeVisible()
    const legacyQueue = await page.evaluate(
      async () => (await window.libraryApi.initialize()).library!.queue,
    )
    expect(legacyQueue).toHaveLength(0)
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).paused),
    ).toBe(false)
    await panel
      .getByRole('button', { name: 'プレイリスト一覧に戻る', exact: true })
      .click()
    await panel.getByRole('button', { name: '新しく作る', exact: true }).click()
    editor = page.getByRole('dialog', {
      name: 'プレイリストを作成',
      exact: true,
    })
    await editor
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('デモ用')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText(
      '同じ名前のプレイリスト',
    )
    await expect(
      editor.getByRole('textbox', { name: 'プレイリスト名', exact: true }),
    ).toHaveValue('デモ用')
    await editor
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('練習用')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      panel.getByRole('heading', { name: '練習用', exact: true }),
    ).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'プレイリストを再生', exact: true }),
    ).toBeDisabled()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'CD棚', exact: false })
      .click()
    await page.getByRole('button', { name: b.title, exact: true }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをプレイリストに追加',
    )
    add = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await add.getByRole('radio', { name: '練習用', exact: true }).check()
    await add
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    await expect(
      panel.getByRole('heading', { name: '練習用', exact: true }),
    ).toBeVisible()
    await expect(rows()).toHaveCount(1)
    await panel
      .getByRole('button', { name: 'プレイリスト一覧に戻る', exact: true })
      .click()
    await panel.getByRole('button', { name: 'デモ用', exact: true }).click()
    await expect(
      panel.getByRole('button', { name: 'キューに追加', exact: true }),
    ).toHaveCount(0)
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: 'test-results/playlists.png',
      fullPage: true,
    })
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    panel = page.getByRole('region', { name: 'プレイリスト', exact: true })
    await panel.getByRole('button', { name: 'デモ用', exact: true }).click()
    await expect(rows().locator('.track-title strong')).toHaveText([
      '02 Short tone',
      '01 Original tone',
      '01 Original tone',
    ])
    await panel
      .getByRole('button', { name: 'プレイリストを削除', exact: true })
      .click()
    let confirm = page.getByRole('dialog', {
      name: 'プレイリストを削除しますか？',
      exact: true,
    })
    await confirm
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(rows()).toHaveCount(3)
    await panel
      .getByRole('button', { name: 'プレイリストを削除', exact: true })
      .click()
    confirm = page.getByRole('dialog', {
      name: 'プレイリストを削除しますか？',
      exact: true,
    })
    await confirm.getByRole('button', { name: '削除する', exact: true }).click()
    await expect(panel.locator('.album-grid .album-card')).toHaveCount(1)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .queue,
    ).toEqual(legacyQueue)
    expect(await readFile(path.join(saved.root, a.tracks[0].filePath))).toEqual(
      await readFile(
        path.join(source, '01 Waltz Practice', '01 Original tone.wav'),
      ),
    )
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('playlist creation from a track, playback replacement and live reservations remain independent of saved playlist edits and deletion', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-playlist-play-e2e-'),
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
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneをプレイリストに追加',
    )
    let add = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await add
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('デモ用')
    await add
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    let panel = page.getByRole('region', { name: 'プレイリスト', exact: true })
    await panel.getByRole('button', { name: '曲を追加', exact: true }).click()
    add = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await add
      .getByRole('checkbox', {
        name: '01 Original tone（01 Waltz Practice）を選択',
        exact: true,
      })
      .check()
    await add
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    await expect(panel.locator('.playlist-entries tbody > tr')).toHaveCount(2)
    await panel
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await expect(
      panel.getByRole('heading', { name: 'デモ用', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    const queue = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!.queue
    expect(queue).toHaveLength(0)
    const audioSource = await page.locator('audio').getAttribute('src')
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'CD棚', exact: false })
      .click()
    await page
      .getByRole('button', { name: '01 Waltz Practice', exact: true })
      .click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    panel = page.getByRole('region', { name: 'プレイリスト', exact: true })
    await panel.getByRole('button', { name: 'デモ用', exact: true }).click()
    await panel
      .getByRole('button', { name: 'プレイリスト名を変更', exact: true })
      .click()
    const editor = page.getByRole('dialog', {
      name: 'プレイリスト名を変更',
      exact: true,
    })
    await editor
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('本番用')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await panel
      .getByRole('button', { name: 'プレイリスト一覧に戻る', exact: true })
      .click()
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('最後の曲として予約')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    await panel.getByRole('button', { name: '本番用', exact: true }).click()
    await page
      .getByRole('region', { name: 'プレイリスト', exact: true })
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await expect(page.locator('.workspace > .reservation-status')).toHaveCount(
      0,
    )
    const loaded = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!.queue
    expect(loaded).toEqual(queue)
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    panel = page.getByRole('region', { name: 'プレイリスト', exact: true })
    await panel.getByRole('button', { name: '本番用', exact: true }).click()
    await panel
      .getByRole('button', { name: 'プレイリストを削除', exact: true })
      .click()
    await page
      .getByRole('dialog', {
        name: 'プレイリストを削除しますか？',
        exact: true,
      })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(panel).toContainText('プレイリストはまだありません')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(
      await page
        .locator('audio')
        .evaluate((element) => (element as HTMLAudioElement).paused),
    ).toBe(false)
    await finishPlayingTrack(page)
    await expect(page.locator('.now-playing strong')).toHaveText(
      '01 Original tone',
    )
    await openNativePlayerInfo(page)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      'この曲で停止',
    )
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((element) => (element as HTMLAudioElement).playbackRate),
      )
      .toBe(1.1)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album-style playlist pages and bulk album selection preserve playback, selections on cancel and source track order', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-playlist-bulk-e2e-'),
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
    const library = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    const [a, b, c] = library.albums
    await page.getByRole('button', { name: a.title, exact: true }).click()
    await page
      .getByRole('button', { name: `${a.tracks[0].title}を再生`, exact: true })
      .click()
    await openNativePlayerInfo(page)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    const audioSource = await page.locator('audio').getAttribute('src')
    await page.setViewportSize({ width: 920, height: 640 })
    await page.getByRole('button', { name: '曲を選択', exact: true }).click()
    const selection = page.getByRole('group', {
      name: 'アルバムの曲を選択',
      exact: true,
    })
    await expect(
      selection.getByRole('button', {
        name: 'プレイリストに追加',
        exact: true,
      }),
    ).toBeDisabled()
    await page
      .getByRole('checkbox', {
        name: `${a.tracks[1].title}を選択`,
        exact: true,
      })
      .check()
    await expect(selection).toContainText('1曲を選択中')
    await selection
      .getByRole('button', { name: '表示中の曲をすべて選択', exact: true })
      .click()
    await expect(selection).toContainText('2曲を選択中')
    await selection
      .getByRole('button', { name: '選択を解除', exact: true })
      .click()
    // Select in reverse click order; the saved list should retain the album's track order.
    await page
      .getByRole('checkbox', {
        name: `${a.tracks[1].title}を選択`,
        exact: true,
      })
      .check()
    await page
      .getByRole('checkbox', {
        name: `${a.tracks[0].title}を選択`,
        exact: true,
      })
      .check()
    await page.screenshot({
      path: 'test-results/album-selection.png',
      fullPage: true,
    })
    await selection
      .getByRole('button', { name: 'プレイリストに追加', exact: true })
      .click()
    let picker = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await expect(picker).toContainText('2曲を選択中')
    await expect(picker.getByRole('checkbox')).toHaveCount(0)
    await picker
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(selection).toContainText('2曲を選択中')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await selection
      .getByRole('button', { name: 'プレイリストに追加', exact: true })
      .click()
    picker = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await picker
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('パーティー用')
    await page.screenshot({
      path: 'test-results/playlist-bulk-picker.png',
      fullPage: true,
    })
    await picker
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    const panel = page.getByRole('region', {
      name: 'プレイリスト',
      exact: true,
    })
    await expect(
      panel.getByRole('heading', { name: 'パーティー用', exact: true }),
    ).toBeVisible()
    await expect(panel.locator('.album-detail')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const readList = async () =>
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists[0]
    expect((await readList()).entries.map((entry) => entry.trackId)).toEqual(
      a.tracks.map((track) => track.id),
    )
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .queue,
    ).toHaveLength(0)
    await panel.getByRole('button', { name: '曲を追加', exact: true }).click()
    picker = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await expect(
      picker.getByRole('button', { name: /^\d+曲を追加$/, exact: true }),
    ).toBeDisabled()
    await picker
      .getByRole('region', { name: '曲を探すアルバム', exact: true })
      .getByRole('button', { name: b.title, exact: true })
      .click()
    await picker
      .getByRole('button', { name: '表示中の曲をすべて選択', exact: true })
      .click()
    await picker
      .getByRole('region', { name: '曲を探すアルバム', exact: true })
      .getByRole('button', { name: c.title, exact: true })
      .click()
    await picker
      .getByRole('button', { name: '表示中の曲をすべて選択', exact: true })
      .click()
    await expect(picker).toContainText('4曲を選択中')
    await picker
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    await expect(panel.locator('.playlist-entries tbody > tr')).toHaveCount(6)
    expect((await readList()).entries.map((entry) => entry.trackId)).toEqual(
      [...a.tracks, ...b.tracks, ...c.tracks].map((track) => track.id),
    )
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).paused),
    ).toBe(false)
    await page.screenshot({
      path: 'test-results/playlist-detail.png',
      fullPage: true,
    })
    await panel
      .getByRole('button', { name: 'プレイリスト一覧に戻る', exact: true })
      .click()
    await expect(
      panel.getByRole('heading', {
        name: 'わたしのプレイリスト.',
        exact: true,
      }),
    ).toBeVisible()
    await expect(panel.locator('.album-grid .album-card')).toHaveCount(1)
    await page.screenshot({
      path: 'test-results/playlist-shelf.png',
      fullPage: true,
    })
    await panel
      .getByRole('button', { name: 'パーティー用', exact: true })
      .click()
    await panel
      .getByRole('button', { name: '3番目の曲を再生', exact: true })
      .click()
    await expect(page.locator('.player-info-album')).toHaveText(b.title)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      `次に再生：${b.tracks[1].title}`,
    )
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      new RegExp(`/track/${b.tracks[0].id}$`),
    )
    await page
      .getByRole('complementary', { name: '曲の情報', exact: true })
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: b.title, exact: true }),
    ).toBeVisible()
    expect(await page.getByRole('checkbox').count()).toBe(0)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('playlist track menus share library actions and reservations while removal only changes the saved playlist', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-playlist-actions-e2e-'),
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
    const saved = await page.evaluate(async () => {
      const library = (await window.libraryApi.initialize()).library!
      const [a, b, c] = library.albums
      return window.libraryApi.savePlaylist(null, {
        name: '演奏用',
        entries: [
          a.tracks[0],
          b.tracks[0],
          b.tracks[0],
          c.tracks[0],
          a.tracks[1],
        ].map((track) => ({ id: crypto.randomUUID(), trackId: track.id })),
      })
    })
    const [a, b, c] = saved.albums
    const initialEntries = saved.playlists[0].entries
    const bFile = path.join(saved.root, b.tracks[0].filePath)
    const bAudio = await readFile(bFile)
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    const panel = page.getByRole('region', {
      name: 'プレイリスト',
      exact: true,
    })
    await panel.getByRole('button', { name: '演奏用', exact: true }).click()
    const openMenu = async (index: number) => {
      await panel
        .getByRole('button', {
          name: `${index}番目のプレイリスト曲の操作`,
          exact: true,
        })
        .click()
      return panel.getByRole('menu', {
        name: `${index}番目のプレイリスト曲の操作`,
        exact: true,
      })
    }
    const action = async (index: number, name: string) => {
      const menu = await openMenu(index)
      await menu.getByRole('menuitem', { name, exact: true }).click()
    }
    let menu = await openMenu(1)
    await expect(
      menu.getByRole('menuitem', {
        name: `${a.tracks[0].title}の再生予約`,
        exact: true,
      }),
    ).toBeDisabled()
    await expect(
      menu.getByRole('menuitem', {
        name: `${a.tracks[0].title}を削除`,
        exact: true,
      }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await panel
      .getByRole('button', { name: '1番目の曲を再生', exact: true })
      .click()
    await openNativePlayerInfo(page)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    const audioSource = await page.locator('audio').getAttribute('src')
    await action(2, `${b.tracks[0].title}の情報を編集`)
    const editor = page.getByRole('dialog', {
      name: '曲の情報を編集',
      exact: true,
    })
    await editor
      .getByRole('textbox', { name: '曲名', exact: false })
      .fill('予約曲')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      panel.locator('.playlist-entries tbody > tr').nth(1),
    ).toContainText('予約曲')
    await expect(
      panel.locator('.playlist-entries tbody > tr').nth(2),
    ).toContainText('予約曲')
    let snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.playlists[0].entries).toEqual(initialEntries)
    expect(snapshot.albums[1].tracks[0].title).toBe('予約曲')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await app.evaluate(({ shell }) => {
      Reflect.set(globalThis, 'playlistFinderCalls', [] as string[])
      shell.showItemInFolder = (file) =>
        Reflect.get(globalThis, 'playlistFinderCalls').push(file)
    })
    await action(2, '予約曲をFinderで表示')
    await expect
      .poll(() =>
        app.evaluate(() => Reflect.get(globalThis, 'playlistFinderCalls')),
      )
      .toEqual([bFile])
    await action(2, '予約曲をプレイリストに追加')
    const add = page.getByRole('dialog', {
      name: /に曲を追加$/,
      exact: true,
    })
    await add
      .getByRole('radio', { name: '新しいプレイリストを作成', exact: true })
      .check()
    await add
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('予備用')
    await add
      .getByRole('button', { name: /^\d+曲を追加$/, exact: true })
      .click()
    await expect(
      panel.getByRole('heading', { name: '予備用', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await panel
      .getByRole('button', { name: 'プレイリスト一覧に戻る', exact: true })
      .click()
    await panel.getByRole('button', { name: '演奏用', exact: true }).click()
    await action(2, '予約曲の再生予約')
    let reservation = page.getByRole('dialog', {
      name: '再生予約',
      exact: true,
    })
    const target = reservation.getByRole('group', { name: '予約する曲' })
    await expect(target.getByText('予約曲', { exact: true })).toBeVisible()
    await expect(target.getByText(b.title, { exact: true })).toBeVisible()
    await reservation
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('次に再生')
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${b.tracks[0].id}`,
    )
    await action(4, `${c.tracks[0].title}の再生予約`)
    reservation = page.getByRole('dialog', { name: '再生予約', exact: true })
    await reservation
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${c.tracks[0].id}`,
    )
    await finishPlayingTrack(page)
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio) => (audio as HTMLAudioElement).paused),
      )
      .toBe(true)
    await action(3, '3番目の曲をプレイリストから外す')
    snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(
      snapshot.playlists.find((item) => item.name === '演奏用')!.entries,
    ).toEqual(initialEntries.filter((_, index) => index !== 2))
    expect(snapshot.albums[1].tracks[0].deletedAt).toBeNull()
    expect(await readFile(bFile)).toEqual(bAudio)
    // Saved entries for missing/deleted tracks retain only the applicable actions.
    await unlink(path.join(saved.root, a.tracks[1].filePath))
    await page.evaluate(
      (id) => window.libraryApi.deleteTrack(id),
      b.tracks[0].id,
    )
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'CD棚', exact: false })
      .click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    await panel.getByRole('button', { name: '演奏用', exact: true }).click()
    for (const [index, title, deleted] of [
      [2, '予約曲', true],
      [4, a.tracks[1].title, false],
    ] as const) {
      menu = await openMenu(index)
      await expect(
        menu.getByRole('menuitem', {
          name: `${title}をプレイリストに追加`,
          exact: true,
        }),
      ).toBeDisabled()
      await expect(
        menu.getByRole('menuitem', { name: `${title}の再生予約`, exact: true }),
      ).toBeDisabled()
      await expect(
        menu.getByRole('menuitem', {
          name: `${title}をFinderで表示`,
          exact: true,
        }),
      ).toBeDisabled()
      if (deleted)
        await expect(
          menu.getByRole('menuitem', {
            name: `${title}の情報を編集`,
            exact: true,
          }),
        ).toBeDisabled()
      else
        await expect(
          menu.getByRole('menuitem', {
            name: `${title}の情報を編集`,
            exact: true,
          }),
        ).toBeEnabled()
      await expect(
        menu.getByRole('menuitem', {
          name: `${index}番目の曲をプレイリストから外す`,
          exact: true,
        }),
      ).toBeEnabled()
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 920, height: 640 })
    menu = await openMenu(1)
    const bounds = await menu.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(640)
    await page.screenshot({
      path: 'test-results/playlist-track-menu.png',
      fullPage: true,
    })
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('drag handles reorder playlist occurrences, keep playback and reservations, roll back failed saves and persist after restart', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-drag-order-e2e-'))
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
      height: 1100,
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
    const saved = await page.evaluate(async () => {
      const library = (await window.libraryApi.initialize()).library!
      const [a, b] = library.albums
      const tracks = [a.tracks[0], a.tracks[1], a.tracks[0], b.tracks[0]]
      await window.libraryApi.saveQueue(
        tracks.map((track) => ({ id: crypto.randomUUID(), trackId: track.id })),
      )
      return window.libraryApi.savePlaylist(null, {
        name: 'ドラッグ用',
        entries: tracks.map((track) => ({
          id: crypto.randomUUID(),
          trackId: track.id,
        })),
      })
    })
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    const q = saved.queue
    const p = saved.playlists[0].entries
    const drag = async (
      rows: ReturnType<typeof page.locator>,
      from: number,
      to: number,
      edge: 'before' | 'after',
    ) => {
      const target = rows.nth(to)
      await target.scrollIntoViewIfNeeded()
      await rows.nth(from).locator('.reorder-handle').scrollIntoViewIfNeeded()
      const box = (await target.boundingBox())!
      await rows
        .nth(from)
        .locator('.reorder-handle')
        .dragTo(target, {
          targetPosition: { x: 50, y: edge === 'before' ? 3 : box.height - 3 },
        })
      await expect(page.locator('.main-content')).toHaveAttribute(
        'aria-busy',
        'false',
      )
    }
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    const playlist = page.getByRole('region', {
      name: 'プレイリスト',
      exact: true,
    })
    await playlist
      .getByRole('button', { name: 'ドラッグ用', exact: true })
      .click()
    const playlistRows = () => playlist.locator('.playlist-entries tbody > tr')
    await playlist
      .getByRole('button', { name: '1番目の曲を再生', exact: true })
      .click()
    await openNativePlayerInfo(page)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    const audioSource = await page.locator('audio').getAttribute('src')
    await playlist
      .getByRole('button', { name: '4番目のプレイリスト曲の操作', exact: true })
      .click()
    await playlist
      .getByRole('menuitem', {
        name: '01 Original toneの再生予約',
        exact: true,
      })
      .click()
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await drag(playlistRows(), 0, 3, 'after')
    await expect
      .poll(() =>
        playlistRows().evaluateAll((rows) =>
          rows.map((row) => row.getAttribute('data-reorder-id')),
        ),
      )
      .toEqual([p[1].id, p[2].id, p[3].id, p[0].id])
    await drag(playlistRows(), 3, 0, 'before')
    await drag(playlistRows(), 2, 0, 'before')
    const playlistOrder = [p[2], p[0], p[1], p[3]]
    let snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.playlists[0].entries).toEqual(playlistOrder)
    expect(snapshot.queue).toEqual(q)
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await expect(
      page.locator('.workspace > .reservation-status'),
    ).toContainText('最後の曲として予約')
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('playlist:save')
      ipcMain.handle('playlist:save', () => {
        throw new Error('並べ替えの保存失敗')
      })
    })
    await drag(playlistRows(), 0, 3, 'after')
    await expect(playlist.getByRole('alert')).toContainText(
      '並べ替えの保存失敗',
    )
    await expect
      .poll(() =>
        playlistRows().evaluateAll((rows) =>
          rows.map((row) => row.getAttribute('data-reorder-id')),
        ),
      )
      .toEqual(playlistOrder.map((entry) => entry.id))
    await page.setViewportSize({ width: 920, height: 640 })
    await page.screenshot({
      path: 'test-results/playlist-drag-order.png',
      fullPage: true,
    })
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.queue).toEqual(q)
    expect(snapshot.playlists[0].entries).toEqual(playlistOrder)
    expect(snapshot.albums.flatMap((album) => album.tracks)).toHaveLength(6)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('long drag lists auto-scroll, cancel with Escape and preserve playlist playback when dropping beyond the visible rows', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-drag-scroll-e2e-'))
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
      width: 920,
      height: 640,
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
    const seeded = await page.evaluate(async () => {
      const library = (await window.libraryApi.initialize()).library!
      const tracks = library.albums.flatMap((album) => album.tracks)
      const entries = Array.from({ length: 60 }, (_, index) => ({
        id: crypto.randomUUID(),
        trackId: tracks[index % tracks.length].id,
      }))
      await window.libraryApi.saveQueue(entries)
      return window.libraryApi.savePlaylist(null, {
        name: '長いリスト',
        entries,
      })
    })
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    const playlist = page.getByRole('region', {
      name: 'プレイリスト',
      exact: true,
    })
    await playlist
      .getByRole('button', { name: '長いリスト', exact: true })
      .click()
    const rows = playlist.locator('.playlist-entries tbody > tr')
    const main = page.locator('.main-content')
    await rows.first().locator('.reorder-handle').scrollIntoViewIfNeeded()
    const beginDrag = async (handle: ReturnType<typeof page.locator>) => {
      const bounds = (await handle.boundingBox())!
      await page.mouse.move(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      )
      await page.mouse.down()
      await page.mouse.move(
        bounds.x + bounds.width / 2 + 8,
        bounds.y + bounds.height / 2 + 8,
        { steps: 3 },
      )
    }
    const beforeScroll = await main.evaluate((element) => element.scrollTop)
    await beginDrag(rows.first().locator('.reorder-handle'))
    const mainBox = (await main.boundingBox())!
    await page.mouse.move(mainBox.x + 80, mainBox.y + mainBox.height - 8, {
      steps: 5,
    })
    await expect
      .poll(() => main.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(beforeScroll + 120)
    await expect(playlist.locator('[data-reorder-edge]')).toHaveCount(1)
    await page.screenshot({
      path: 'test-results/playlist-drag-scroll.png',
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(playlist.locator('[data-reorder-dragging]')).toHaveCount(0)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists[0].entries,
    ).toEqual(seeded.playlists[0].entries)
    await playlist
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    const audioSource = await page.locator('audio').getAttribute('src')
    await rows.first().locator('.reorder-handle').scrollIntoViewIfNeeded()
    await beginDrag(rows.first().locator('.reorder-handle'))
    await page.mouse.move(mainBox.x + 80, mainBox.y + mainBox.height - 8, {
      steps: 5,
    })
    await expect
      .poll(() =>
        rows.evaluateAll((items) =>
          items.findIndex((item) => item.hasAttribute('data-reorder-edge')),
        ),
      )
      .toBeGreaterThan(2)
    await page.mouse.up()
    await expect
      .poll(async () =>
        (
          await page.evaluate(() => window.libraryApi.initialize())
        ).library!.playlists[0].entries.findIndex(
          (entry) => entry.id === seeded.playlists[0].entries[0].id,
        ),
      )
      .toBeGreaterThan(2)
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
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
        name: '01 Original toneをプレイリストに追加',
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
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    const dialog = page.getByRole('dialog', { name: '再生予約', exact: true })
    const target = dialog.getByRole('group', { name: '予約する曲' })
    await expect(
      target.getByText(b.tracks[1].title, { exact: true }),
    ).toBeVisible()
    await expect(target.getByText(b.title, { exact: true })).toBeVisible()
    await expect(dialog.locator('select, input')).toHaveCount(0)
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
      .getByRole('button', { name: '予約方法を変更', exact: true })
      .click()
    await expect(target.getByText(b.title, { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: '次に再生', exact: true }).click()
    await expect(status).toContainText('次に再生')
    await expect(status).toContainText(b.title)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: c.title }).click()
    await clickTrackMenuItem(page, '02 Short tone', '02 Short toneの再生予約')
    await expect(target.getByText(c.title, { exact: true })).toBeVisible()
    await dialog
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(status).toContainText(c.title)
    await status
      .getByRole('button', { name: '再生予約を取り消す', exact: true })
      .click()
    await expect(status).toHaveCount(0)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: b.title }).click()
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
    await openNativePlayerInfo(page)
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
    await expect(page.locator('audio')).toHaveCount(1)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('next reservations insert ahead of playlist playback, resume its original order, and allow cancelling the final stop', async () => {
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
    await page.evaluate(
      async (tracks) => {
        await window.libraryApi.savePlaylist(null, {
          name: '予約テスト',
          entries: tracks.map((track) => ({
            id: crypto.randomUUID(),
            trackId: track.id,
          })),
        })
      },
      [...a.tracks, ...b.tracks],
    )
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    const playPlaylist = async () => {
      await page
        .locator('.sidebar')
        .getByRole('button', { name: 'プレイリスト', exact: false })
        .click()
      await page
        .getByRole('button', { name: '予約テスト', exact: true })
        .click()
      await page
        .getByRole('button', { name: 'プレイリストを再生', exact: true })
        .click()
    }
    const openAlbum = async () => {
      await page
        .locator('.sidebar')
        .getByRole('button', { name: 'CD棚', exact: false })
        .click()
      await page.getByRole('button', { name: c.title }).click()
    }
    await playPlaylist()
    await openAlbum()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの再生予約',
    )
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '次に再生', exact: true })
      .click()
    await openNativePlayerInfo(page)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      `次に再生：${c.tracks[0].title}`,
    )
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
    await finishPlayingTrack(page)
    await expect(page.locator('audio')).toHaveAttribute(
      'src',
      `dance-media://${saved.token}/track/${b.tracks[0].id}`,
    )
    await playPlaylist()
    await openAlbum()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの再生予約',
    )
    await page
      .getByRole('dialog', { name: '再生予約', exact: true })
      .getByRole('button', { name: '最後の曲として予約', exact: true })
      .click()
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      `最後に再生：${c.tracks[0].title}`,
    )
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

test('playlist playback crosses albums, skips missing audio, preserves speed and handles loops, single stop and track deletion', async () => {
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
    await page.evaluate(
      async (tracks) => {
        await window.libraryApi.savePlaylist(null, {
          name: '連続再生テスト',
          entries: tracks.map((track) => ({
            id: crypto.randomUUID(),
            trackId: track.id,
          })),
        })
      },
      [...a.tracks, ...b.tracks],
    )
    await unlink(path.join(saved.root, a.tracks[1].filePath))
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'プレイリスト', exact: false })
      .click()
    await page
      .getByRole('button', { name: '連続再生テスト', exact: true })
      .click()
    const panel = page.getByRole('region', {
      name: 'プレイリスト',
      exact: true,
    })
    await expect(
      panel
        .locator('.playlist-entries tr')
        .filter({ hasText: 'ファイルが見つかりません' }),
    ).toHaveCount(1)
    await panel
      .getByRole('button', { name: 'プレイリストを再生', exact: true })
      .click()
    await openNativePlayerInfo(page)
    await expect(page.locator('.player-info .playback-next')).toHaveText(
      `次に再生：${b.tracks[0].title}`,
    )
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
      .getByRole('button', { name: '4番目の曲を再生', exact: true })
      .click()
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-album')
    await finish()
    await expect(audio).toHaveAttribute('src', aSource)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await finish()
    await expect(audio).toHaveAttribute('src', aSource)
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(2)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('single')
    await finish()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeVisible()
    expect(
      await audio.evaluate(
        (element) => (element as HTMLAudioElement).currentTime,
      ),
    ).toBe(0)
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'CD棚', exact: false })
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
    await page.setViewportSize({ width: 920, height: 640 })
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    let editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await expectFixedEditorFooter(editor)
    await editor
      .getByRole('textbox', { name: 'その他のタグ', exact: true })
      .fill('キャンセル')
    await editor
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(page.locator('.album-information .tag-chip')).toHaveCount(0)
    await page.getByRole('button', { name: '情報を編集', exact: true }).click()
    editor = page.getByRole('dialog', { name: 'アルバム情報を編集' })
    await editor
      .getByRole('textbox', { name: 'その他のタグ', exact: true })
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
    await expectFixedEditorFooter(editor)
    await editor.getByRole('spinbutton', { name: 'BPM' }).fill('92.5')
    const otherTagInput = editor.getByRole('textbox', {
      name: 'その他のタグ',
      exact: true,
    })
    await otherTagInput.fill('ﾜﾙﾂ, ワルツ, 練習, 本番, お気')
    const styles = editor.getByRole('group', {
      name: 'ダンス種目',
      exact: true,
    })
    for (const [group, count] of [
      ['スタンダード', 5],
      ['ラテン', 5],
      ['パーティダンス', 4],
    ] as const) {
      await expect(
        styles
          .getByRole('group', { name: group, exact: true })
          .getByRole('button'),
      ).toHaveCount(count)
    }
    await expect(
      editor
        .getByRole('group', { name: 'ダンス種目' })
        .getByRole('button', { name: 'ワルツ', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    const suggestions = editor.getByRole('group', { name: 'その他のタグ候補' })
    await expect(suggestions.getByRole('button')).toHaveCount(1)
    await expect(
      editor.getByRole('button', { name: 'タグ「お気」を外す' }),
    ).toHaveCount(0)
    await suggestions
      .getByRole('button', { name: '＋ お気に入り', exact: true })
      .click()
    await expect(otherTagInput).toHaveValue(
      'ワルツ, ワルツ, 練習, 本番, お気に入り',
    )
    await page.screenshot({
      path: 'test-results/tag-editor.png',
      fullPage: true,
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      page.locator('.track-table tbody tr').first().locator('.tag-chip'),
    ).toHaveCount(4)
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    const setTagPriority = async (enabled: boolean) => {
      await page.getByRole('button', { name: '設定', exact: true }).click()
      await page.getByRole('button', { name: '表示設定', exact: true }).click()
      const settings = page.getByRole('dialog', {
        name: '表示設定',
        exact: true,
      })
      const toggle = settings.getByRole('switch', { name: 'タグを優先' })
      await toggle.click()
      await expect(toggle).toBeChecked({ checked: enabled })
      await settings.getByRole('button', { name: '設定を閉じる' }).click()
    }
    const info = await openNativePlayerInfo(page)
    const footerTrack = page
      .getByRole('contentinfo', { name: '音楽プレーヤー' })
      .getByRole('button', { name: '再生中のアルバムを開く', exact: true })
    await expect(
      info.getByRole('heading', { name: '01 Original tone' }),
    ).toBeVisible()
    await expect(info.locator('.track-bpm')).toHaveText('92.5 BPM')
    await expect(footerTrack.locator('strong')).toHaveText('01 Original tone')
    await setTagPriority(true)
    await expect(
      info.getByRole('heading', { name: 'ワルツ', exact: true }),
    ).toBeVisible()
    await expect(info.locator('.player-info-original-title')).toHaveText(
      '01 Original tone',
    )
    await expect(info.locator('.player-info-original-title')).toHaveCSS(
      'text-overflow',
      'ellipsis',
    )
    const playerTags = info.getByRole('group', { name: /^タグ / })
    await expect(playerTags).toBeVisible()
    for (const tag of ['練習', '本番', 'お気に入り'])
      await expect(playerTags).toHaveAttribute('aria-label', new RegExp(tag))
    await expect(info.locator('.tag-chip')).toHaveCount(0)
    await expect(info.locator('.track-bpm')).toHaveText('92.5 BPM')
    await expect(footerTrack.locator('strong')).toHaveText('ワルツ')
    await expect(footerTrack.locator('small')).toHaveText('01 Original tone')
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await info.getByRole('button', { name: '再生詳細を閉じる' }).click()
    const tagged = page.locator('.track-table tbody tr').first()
    const untagged = page.locator('.track-table tbody tr').nth(1)
    await expect(tagged.locator('.track-title strong')).toHaveText('ワルツ')
    await expect(tagged.locator('.time-column .track-bpm')).toHaveText(
      '92.5 BPM',
    )
    await expect(untagged.locator('.track-bpm')).toHaveCount(0)
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: '表示設定', exact: true }).click()
    const displaySettings = page.getByRole('dialog', {
      name: '表示設定',
      exact: true,
    })
    const mpm = displaySettings.getByRole('radio', { name: 'MPM 小節/分' })
    await mpm.click()
    await expect(mpm).toBeChecked()
    await displaySettings.getByRole('button', { name: '設定を閉じる' }).click()
    await expect(tagged.locator('.time-column .track-bpm')).toHaveText(
      '30.8 MPM',
    )
    const baselines = await tagged.locator('.time-column').evaluate((cell) => {
      function measureBaseline(text: Element) {
        const marker = document.createElement('span')
        marker.style.display = 'inline-block'
        text.append(marker)
        const baseline = marker.getBoundingClientRect().bottom
        marker.remove()
        return baseline
      }
      return {
        tempo: measureBaseline(cell.querySelector('.track-bpm > span')!),
        duration: measureBaseline(cell),
      }
    })
    expect(baselines.tempo).toBeCloseTo(baselines.duration, 0)
    await openNativePlayerInfo(page)
    await expect(info.locator('.track-bpm')).toHaveText('30.8 MPM')
    const slower = info.getByRole('button', { name: '速度を5%下げる' })
    await slower.click()
    await slower.click()
    await expect(info.locator('.track-bpm')).toHaveText('30.8 → 27.8 MPM')
    await expect(tagged.locator('.time-column .track-bpm')).toHaveText(
      '30.8 MPM',
    )
    const speedValue = info.getByRole('button', { name: /^再生速度 / })
    await speedValue.dblclick()
    const speedInput = page.getByRole('textbox', { name: '再生速度（%）' })
    await speedInput.fill('245')
    await speedInput.press('Enter')
    const faster = info.getByRole('button', { name: '速度を5%上げる' })
    await faster.click()
    await expect(speedValue).toHaveText('250%')
    await expect(faster).toBeDisabled()
    await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 2.5)
    await expect(info.locator('.track-bpm')).toHaveText('30.8 → 77.1 MPM')
    await speedValue.dblclick()
    await speedInput.fill('300')
    await speedInput.press('Enter')
    await expect(speedInput).toBeVisible()
    await expect(
      page.getByRole('button', { name: '確定', exact: true }),
    ).toBeDisabled()
    await speedInput.press('Escape')
    await expect(speedValue).toHaveText('250%')
    await info.getByRole('button', { name: '速度を100%に戻す' }).click()
    await expect(info.locator('.track-bpm')).toHaveText('30.8 MPM')
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await info.getByRole('button', { name: '再生詳細を閉じる' }).click()
    await expect(tagged.locator('.track-tag-name')).toHaveText(
      '01 Original tone',
    )
    await expect(tagged.locator('.track-other-tag')).toHaveCount(0)
    await expect(tagged.locator('.track-tag-summary')).toHaveText('タグ3件')
    await expect(untagged.locator('.track-tag-summary')).toHaveCount(0)
    const [taggedBounds, untaggedBounds, titleBounds, summaryBounds] =
      await Promise.all([
        tagged.boundingBox(),
        untagged.boundingBox(),
        tagged.locator('.track-tag-name').boundingBox(),
        tagged.locator('.track-tag-summary').boundingBox(),
      ])
    expect(taggedBounds!.height).toBeCloseTo(untaggedBounds!.height, 0)
    expect(titleBounds!.x + titleBounds!.width).toBeLessThan(summaryBounds!.x)
    expect(titleBounds!.y + titleBounds!.height / 2).toBeCloseTo(
      summaryBounds!.y + summaryBounds!.height / 2,
      0,
    )
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneのその他のタグを表示',
    )
    const trackTags = page.getByRole('dialog', {
      name: 'その他のタグ',
      exact: true,
    })
    const fullTags = trackTags.getByRole('list', { name: 'その他のタグ一覧' })
    await expect(fullTags.getByRole('listitem')).toHaveCount(3)
    for (const tag of ['練習', '本番', 'お気に入り'])
      await expect(fullTags.getByText(tag, { exact: true })).toBeVisible()
    await trackTags
      .getByRole('button', { name: 'その他のタグを閉じる' })
      .click()
    await expect(tagged.locator('.time-column')).toHaveCSS('font-size', '15px')
    await expect(untagged).not.toHaveClass(/track-tag-priority/)
    await expect(untagged.locator('.time-column')).toHaveCSS(
      'font-size',
      '11px',
    )
    expect(await page.locator('audio').getAttribute('src')).toBe(playingSource)
    await setTagPriority(false)
    await expect(footerTrack.locator('strong')).toHaveText('01 Original tone')
    await expect(footerTrack.locator('small')).toHaveCount(0)
    await expect(tagged.locator('.track-bpm')).toHaveCount(0)
    await expect(tagged.locator('.track-tag-summary')).toHaveCount(0)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await page.getByRole('button', { name: '02 Rumba Practice' }).click()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    const danceOptions = editor.getByRole('group', { name: 'ダンス種目' })
    await danceOptions
      .getByRole('button', { name: 'ワルツ', exact: true })
      .click()
    await danceOptions
      .getByRole('button', { name: 'ルンバ', exact: true })
      .click()
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    const filter = page.getByRole('combobox', {
      name: '絞り込みタグを追加',
      exact: true,
    })
    const styleFilter = page.getByRole('combobox', {
      name: '絞り込み種目を追加',
      exact: true,
    })
    await expect(filter.locator('option[value="ワルツ"]')).toHaveCount(0)
    await expect(styleFilter.locator('option[value="デモ"]')).toHaveCount(0)
    await expect(
      styleFilter.locator(
        'optgroup[label="スタンダード"] option[value="ワルツ"]',
      ),
    ).toHaveCount(1)
    await styleFilter.selectOption('ワルツ')
    await expect(page.locator('.album-card')).toHaveCount(2)
    await expect(page.locator('.tag-result')).toHaveCount(2)
    await filter.selectOption('デモ')
    await expect(page.locator('.album-card')).toHaveCount(1)
    await expect(page.locator('.tag-result')).toHaveCount(1)
    await page.reload()
    await expect(
      page
        .getByRole('group', { name: 'ダンス種目', exact: true })
        .getByRole('button', { name: '絞り込み「ワルツ」を解除' }),
    ).toBeVisible()
    await expect(
      page
        .getByRole('group', { name: 'その他のタグ', exact: true })
        .getByRole('button', { name: '絞り込み「デモ」を解除' }),
    ).toBeVisible()
    await expect(page.locator('.album-card')).toHaveCount(1)
    await page.setViewportSize({ width: 920, height: 640 })
    await setTagPriority(true)
    const result = page.locator('.tag-result')
    await expect(result.locator('.track-tag-summary')).toHaveText('タグ3件')
    await expect(result.locator('.tag-album-link > span')).toHaveCSS(
      'white-space',
      'nowrap',
    )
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
    await setTagPriority(false)
    const albumSearch = page.getByRole('button', {
      name: '曲名・種目・テンポで絞り込む',
      exact: true,
    })
    await expect(albumSearch.getByText('1種目', { exact: true })).toBeVisible()
    await expect(
      albumSearch.getByText('タグ1件', { exact: true }),
    ).toBeVisible()
    await albumSearch.click()
    const searchDialog = page.getByRole('dialog', {
      name: 'アルバム内を絞り込む',
    })
    await searchDialog
      .getByRole('button', { name: 'クリア', exact: true })
      .click()
    await searchDialog
      .getByRole('button', { name: '適用', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await styleFilter.selectOption('ルンバ')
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
      .getByRole('textbox', { name: 'その他のタグ', exact: true })
      .fill('x'.repeat(31))
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('30文字以内')
    await expect(
      editor.getByRole('textbox', { name: 'その他のタグ', exact: true }),
    ).toHaveValue('x'.repeat(31))
    await editor
      .getByRole('textbox', { name: 'その他のタグ', exact: true })
      .fill('お気に入り')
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
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
    const management = page.getByRole('dialog', {
      name: 'ライブラリ管理',
      exact: true,
    })
    const otherSuggestions = management.getByRole('switch', {
      name: 'その他のタグ候補を表示',
    })
    await expect(otherSuggestions).toBeChecked()
    await otherSuggestions.click()
    await expect(otherSuggestions).not.toBeChecked()
    await management.getByRole('button', { name: '設定を閉じる' }).click()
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
    await expect(
      editor.getByRole('group', { name: 'ダンス種目' }),
    ).toBeVisible()
    await expect(
      editor.getByRole('group', { name: 'その他のタグ候補' }),
    ).toHaveCount(0)
    await expect(
      editor.getByRole('textbox', { name: 'その他のタグ' }),
    ).toHaveValue(/デモ/)
    await editor
      .getByRole('textbox', { name: 'その他のタグ', exact: true })
      .fill('')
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
    await openNativePlayerInfo(page)
    await expect(
      page.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('single')
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '110%',
    )
    await chooseImport(app, page, [path.join(library, '01 Waltz Practice')])
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    const mode = page.getByRole('combobox', { name: '再生モード' })
    const footerMode = page.getByRole('combobox', { name: '再生バーのモード' })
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
    await footerMode.selectOption('continuous')
    await expect(mode).toHaveValue('continuous')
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
    await expect(footerMode).toHaveValue('repeat-album')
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
    await openNativePlayerInfo(page)
    await expect(
      page.getByRole('combobox', { name: '再生モード' }),
    ).toHaveValue('repeat-album')
    await expect(
      page.getByRole('combobox', { name: '再生バーのモード' }),
    ).toHaveValue('repeat-album')
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '110%',
    )
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cover editor rotates, drags, accepts numeric input, fine tunes and resets each field, persisting across views and restart without interrupting audio', async () => {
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
    for (const [label, value] of [
      ['拡大率', '150.5'],
      ['左右の位置', '23.4'],
      ['上下の位置', '76.5'],
      ['傾き', '-12.3'],
    ]) {
      await editor
        .getByRole('spinbutton', { name: `${label}を数値で入力`, exact: true })
        .fill(value)
      await expect(
        editor.getByRole('slider', { name: label, exact: true }),
      ).toHaveValue(value)
    }
    const rotationInput = editor.getByRole('spinbutton', {
      name: '傾きを数値で入力',
      exact: true,
    })
    await rotationInput.fill('')
    await expect(
      editor.getByRole('slider', { name: '傾き', exact: true }),
    ).toHaveValue('-12.3')
    await rotationInput.press('Tab')
    await expect(rotationInput).toHaveValue('-12.3')
    await rotationInput.fill('-5.5')
    await rotationInput.press('Enter')
    await expect(editor).toBeVisible()
    await expect(editor.locator('.cover-adjust-preview img')).toHaveAttribute(
      'style',
      /rotate\(-5.5deg\)/,
    )
    const zoomInput = editor.getByRole('spinbutton', {
      name: '拡大率を数値で入力',
      exact: true,
    })
    await zoomInput.fill('999')
    await expect(
      editor.getByRole('slider', { name: '拡大率', exact: true }),
    ).toHaveValue('150.5')
    await zoomInput.press('Tab')
    await expect(zoomInput).toHaveValue('300')
    await expect(
      editor.getByRole('slider', { name: '拡大率', exact: true }),
    ).toHaveValue('300')
    const xInput = editor.getByRole('spinbutton', {
      name: '左右の位置を数値で入力',
      exact: true,
    })
    await xInput.fill('-20')
    await xInput.press('Tab')
    await expect(xInput).toHaveValue('0')
    await zoomInput.fill('')
    await zoomInput.pressSequentially('175.5')
    await expect(zoomInput).toHaveValue('175.5')
    await expect(
      editor.getByRole('slider', { name: '拡大率', exact: true }),
    ).toHaveValue('175.5')
    await editor
      .getByRole('button', { name: 'すべてリセット', exact: true })
      .click()

    for (const [label, start, next] of [
      ['拡大率', '100', '101'],
      ['左右の位置', '50', '51'],
      ['上下の位置', '50', '51'],
      ['傾き', '0', '0.1'],
    ]) {
      await editor
        .getByRole('button', { name: `${label}を増やす`, exact: true })
        .click()
      await expect(
        editor.getByRole('slider', { name: label, exact: true }),
      ).toHaveValue(next)
      await expect(
        editor.getByRole('spinbutton', {
          name: `${label}を数値で入力`,
          exact: true,
        }),
      ).toHaveValue(next)
      await editor
        .getByRole('button', { name: `${label}を減らす`, exact: true })
        .click()
      await expect(
        editor.getByRole('slider', { name: label, exact: true }),
      ).toHaveValue(start)
    }
    await expect(
      editor.getByRole('button', { name: '拡大率を減らす', exact: true }),
    ).toBeDisabled()
    for (const [label, maximum] of [
      ['拡大率', '300'],
      ['左右の位置', '100'],
      ['上下の位置', '100'],
      ['傾き', '180'],
    ]) {
      await editor
        .getByRole('slider', { name: label, exact: true })
        .fill(maximum)
      await expect(
        editor.getByRole('button', { name: `${label}を増やす`, exact: true }),
      ).toBeDisabled()
    }
    const values = [
      ['拡大率', '150', '100'],
      ['左右の位置', '25', '50'],
      ['上下の位置', '75', '50'],
      ['傾き', '12.3', '0'],
    ]
    for (const [label, value] of values)
      await editor.getByRole('slider', { name: label, exact: true }).fill(value)
    for (const [label, value, initial] of values) {
      await editor
        .getByRole('button', { name: `${label}をリセット`, exact: true })
        .click()
      for (const [other, expected] of values)
        await expect(
          editor.getByRole('slider', { name: other, exact: true }),
        ).toHaveValue(other === label ? initial : expected)
      for (const [other, expected] of values)
        await expect(
          editor.getByRole('spinbutton', {
            name: `${other}を数値で入力`,
            exact: true,
          }),
        ).toHaveValue(other === label ? initial : expected)
      await editor.getByRole('slider', { name: label, exact: true }).fill(value)
    }
    await editor.getByRole('slider', { name: '傾き', exact: true }).fill('0')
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
    await editor.getByRole('slider', { name: '傾き', exact: true }).fill('12.3')
    await editor
      .getByRole('slider', { name: '拡大率', exact: true })
      .fill('200')
    await editor
      .getByRole('slider', { name: '左右の位置', exact: true })
      .fill('50')
    await editor
      .getByRole('slider', { name: '上下の位置', exact: true })
      .fill('50')
    const beforeRotationDrag = (await preview.locator('img').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      box.x + box.width / 2 + 20,
      box.y + box.height / 2 + 10,
      { steps: 5 },
    )
    await page.mouse.up()
    const afterRotationDrag = (await preview.locator('img').boundingBox())!
    expect(afterRotationDrag.x - beforeRotationDrag.x).toBeCloseTo(20, 0)
    expect(afterRotationDrag.y - beforeRotationDrag.y).toBeCloseTo(10, 0)
    for (const label of ['左右の位置', '上下の位置'])
      await expect(
        editor.getByRole('spinbutton', {
          name: `${label}を数値で入力`,
          exact: true,
        }),
      ).toHaveValue(
        await editor
          .getByRole('slider', { name: label, exact: true })
          .inputValue(),
      )
    await editor
      .getByRole('spinbutton', { name: '傾きを数値で入力', exact: true })
      .fill('12.4')
    await editor
      .getByRole('spinbutton', { name: '傾きを数値で入力', exact: true })
      .press('Tab')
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
      .getByRole('button', { name: 'すべてリセット', exact: true })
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
    await expect(
      editor.getByRole('slider', { name: '傾き', exact: true }),
    ).toHaveValue('0')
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
    await editor
      .getByRole('spinbutton', { name: '傾きを数値で入力', exact: true })
      .fill('-5.5')
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('cover:adjust')
      ipcMain.handle('cover:adjust', () => {
        throw new Error('テスト用の保存失敗')
      })
    })
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('テスト用の保存失敗')
    await expect(
      editor.getByRole('slider', { name: '傾き', exact: true }),
    ).toHaveValue('-5.5')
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

test('audio import reports byte and file progress, cancels atomically during copy and retries for folders and album additions without interrupting playback', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-import-progress-e2e-'),
  )
  const source = path.join(workspace, 'source')
  const extra = path.join(workspace, 'extra')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  await mkdir(extra)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const first = await readFile(
    path.join(source, 'Latin', '02 Rumba Practice', '01 Original tone.wav'),
  )
  const large = Buffer.alloc(8 * 1024 * 1024 + 44)
  first.copy(large, 0, 0, 44)
  large.writeUInt32LE(large.length - 8, 4)
  large.writeUInt32LE(large.length - 44, 40)
  await writeFile(path.join(extra, '01 First.wav'), first)
  await writeFile(path.join(extra, '02 Large.wav'), large)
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
    const before = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    const album = before.albums[0]
    await page.getByRole('button', { name: album.title, exact: true }).click()
    await page
      .getByRole('button', {
        name: `${album.tracks[0].title}を再生`,
        exact: true,
      })
      .click()
    await openNativePlayerInfo(page)
    await page
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    const audioSource = await page.locator('audio').getAttribute('src')
    const existing = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    await app.evaluate(() => {
      // Slow only the destination writes in this isolated test process so a real
      // mid-file cancellation can be exercised without production delays.
      const fs = process.getBuiltinModule('fs') as typeof import('node:fs')
      const original = fs.createWriteStream
      fs.createWriteStream = (
        ...args: Parameters<typeof fs.createWriteStream>
      ) => {
        const stream = original(...args)
        const write = stream._write.bind(stream)
        stream._write = (chunk, encoding, callback) => {
          write(chunk, encoding, (error) => {
            setTimeout(() => callback(error), 20)
          })
        }
        return stream
      }
      process.getBuiltinModule('module')!.syncBuiltinESMExports()
    })
    await page.evaluate(() => {
      Reflect.set(window, 'importEvents', [] as unknown[])
      window.libraryApi.onImportProgress((progress) =>
        Reflect.get(window, 'importEvents').push(progress),
      )
    })
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [selected],
      })) as typeof dialog.showOpenDialog
    }, extra)
    await page
      .locator('.sidebar')
      .getByRole('button', { name: '音源を追加', exact: true })
      .click()
    await page
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    const panel = page.getByRole('region', {
      name: '音源の取り込み',
      exact: true,
    })
    await expect(panel).toBeVisible()
    await expect
      .poll(async () => {
        const progress = await page.evaluate(() =>
          window.libraryApi.getImportProgress(),
        )
        return (
          !!progress &&
          progress.phase === 'copying' &&
          progress.processedFiles >= 1 &&
          progress.copiedBytes > first.length &&
          progress.copiedBytes < progress.totalBytes
        )
      })
      .toBe(true)
    await expect(panel).toContainText('02 Large.wav')
    await expect(panel).toContainText('処理済み 1 / 2曲')
    const active = await page.evaluate(() =>
      window.libraryApi.getImportProgress(),
    )
    await page.setViewportSize({ width: 920, height: 640 })
    await page.screenshot({
      path: 'test-results/import-progress.png',
      fullPage: true,
    })
    await panel
      .getByRole('button', { name: '取り込みを中止', exact: true })
      .click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('取り込みを中止しました')
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library,
    ).toEqual(existing)
    expect(
      await page.evaluate(
        (id) => window.libraryApi.cancelImport(id),
        active!.id,
      ),
    ).toBe(false)
    expect(await readdir(path.join(existing.root, '.dance-imports'))).toEqual(
      [],
    )
    expect(await readFile(path.join(extra, '02 Large.wav'))).toEqual(large)
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).paused),
    ).toBe(false)
    // Retrying the same source succeeds with no skipped or half-imported files.
    await chooseImport(app, page, [extra])
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('2曲をアプリに保存しました。0曲')
    let snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.albums.flatMap((item) => item.tracks)).toHaveLength(8)
    expect(snapshot.queue).toEqual(existing.queue)
    const added = snapshot.albums.find((item) => item.title === 'extra')!
    expect(
      await readFile(path.join(snapshot.root, added.tracks[1].filePath)),
    ).toEqual(large)
    const current = snapshot.albums.find((item) => item.id === album.id)!
    // Album-specific "曲を追加" exposes the same cancellable progress.
    await app.evaluate(
      ({ dialog }, selected) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [selected],
        })) as typeof dialog.showOpenDialog
      },
      path.join(extra, '02 Large.wav'),
    )
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    await expect(panel).toBeVisible()
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.libraryApi.getImportProgress()))
            ?.copiedBytes ?? 0,
      )
      .toBeGreaterThan(0)
    await panel
      .getByRole('button', { name: '取り込みを中止', exact: true })
      .click()
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.albums.find((item) => item.id === album.id)).toEqual(
      current,
    )
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('1曲をアプリに保存しました。0曲')
    snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(
      snapshot.albums.find((item) => item.id === album.id)!.tracks,
    ).toHaveLength(3)
    expect(await readdir(path.join(existing.root, '.dance-imports'))).toEqual(
      [],
    )
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    const events = (await page.evaluate(() =>
      Reflect.get(window, 'importEvents'),
    )) as ({ phase: string; canCancel: boolean } | null)[]
    expect(
      events.some((event) => event?.phase === 'cancelling' && !event.canCancel),
    ).toBe(true)
    expect(
      events.some((event) => event?.phase === 'committing' && !event.canCancel),
    ).toBe(true)
    expect(events.at(-1)).toBeNull()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
  } finally {
    const forceExit = setTimeout(() => app.process().kill('SIGKILL'), 5000)
    try {
      await app.close()
    } finally {
      clearTimeout(forceExit)
    }
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Electron imports ordinary audio ZIPs through the CD shelf and adds songs to an existing album', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-electron-audio-zip-'),
  )
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const folder = path.join(source, '01 Waltz Practice')
  async function writeZip(filename: string, song: string) {
    const file = path.join(workspace, filename)
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
    await writer.add(
      `Disc 1/${song}`,
      new Uint8ArrayReader(await readFile(path.join(folder, song))),
    )
    await writeFile(
      file,
      Buffer.from(await (await writer.close()).arrayBuffer()),
    )
    return file
  }
  const mainZip = await writeZip('練習曲.ZIP', '01 Original tone.wav')
  const extraZip = await writeZip('追加.zip', '02 Short tone.wav')
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await chooseImport(app, page, [mainZip], false)
    const preview = page.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    await expect(preview.getByLabel('アルバム名')).toHaveValue('練習曲')
    await expect(preview.getByText('練習曲.ZIP · 1曲')).toBeVisible()
    await preview.getByLabel('アルバム名').fill('教室用')
    await preview.getByRole('button', { name: '取り込む', exact: true }).click()
    await page.getByRole('button', { name: '教室用' }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(1)
    await app.evaluate(({ dialog }, zip) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [zip],
      })
    }, extraZip)
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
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
    await page
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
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
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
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
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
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
    await chooseImport(app, page, [other], false)
    await expect(page.getByRole('alert')).toContainText(
      '取り込める音源がありません',
    )
    await expect(
      page.getByRole('button', { name: '一時停止', exact: true }),
    ).toBeVisible()
    await chooseImport(app, page, [root])
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('0曲をアプリに保存')
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('6曲は取り込み済み')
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
    await page.getByRole('button', { name: '01 tone', exact: true }).click()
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

test('development renderer loads with CSP and validated IPC and can resume after Fast Refresh', async () => {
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
    await page
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.getByRole('button', { name: '01 Waltz Practice' }).click()
    await page.getByRole('button', { name: '01 Original toneを再生' }).click()
    const footer = page.getByRole('contentinfo', { name: '音楽プレーヤー' })
    const audio = page.locator('audio')
    const currentTime = () =>
      audio.evaluate((element: HTMLAudioElement) => element.currentTime)
    await expect.poll(currentTime).toBeGreaterThan(0)
    await footer.getByRole('button', { name: '一時停止', exact: true }).click()
    const seek = footer.getByRole('slider', { name: '再生位置' })
    await seek.fill('1')
    await expect.poll(currentTime).toBe(1)
    await audio.evaluate((element) =>
      element.setAttribute('data-before-refresh', ''),
    )
    const module = await server.moduleGraph.getModuleByUrl('/src/App.tsx')
    await server.reloadModule(module!)
    await expect(audio).toHaveCount(1)
    await expect(page.locator('audio[data-before-refresh]')).toHaveCount(0)
    await expect(
      footer.getByText('01 Original tone', { exact: true }),
    ).toBeVisible()
    await expect.poll(currentTime).toBe(1)
    expect(
      await audio.evaluate((element: HTMLAudioElement) => element.paused),
    ).toBe(true)
    const play = footer.getByRole('button', { name: '再生', exact: true })
    await play.click()
    await expect.poll(currentTime).toBeGreaterThan(1)
    await expect(
      footer.getByRole('button', { name: '一時停止', exact: true }),
    ).not.toBeFocused()
    await clickTrackMenuItem(
      page,
      '01 Original tone',
      '01 Original toneの情報を編集',
    )
    const editor = page.getByRole('dialog', { name: '曲の情報を編集' })
    await editor.getByRole('textbox', { name: 'メモ' }).fill('更新後に編集')
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: '通知' }).getByRole('status'),
    ).toHaveText('曲の情報を保存しました。')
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
    await openNativePlayerInfo(page)
    await expect(page.getByRole('button', { name: /^再生速度 / })).toHaveText(
      '95%',
    )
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
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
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

test('album overflow confirms permanent deletion and stops playback of the removed album', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-album-delete-e2e-'),
  )
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const title = '01 Waltz Practice'
  const other = '02 Rumba Practice'
  const original = path.join(source, title, '01 Original tone.wav')
  const originalBytes = await readFile(original)
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await chooseImport(app, page, [source])
    const albumCard = page.getByRole('button', { name: title, exact: true })
    await albumCard.click()
    const menu = page.getByRole('button', {
      name: `${title}のアルバム操作`,
      exact: true,
    })
    const confirm = page.getByRole('dialog', {
      name: 'アルバムを完全に削除しますか？',
      exact: true,
    })
    const openConfirmation = async () => {
      await menu.click()
      await page
        .getByRole('menuitem', { name: 'アルバムを削除', exact: true })
        .click()
    }
    await openConfirmation()
    await expect(confirm).toContainText(`「${title}」 2曲`)
    await expect(confirm).toContainText('取り込み元のファイルは残ります')
    await confirm
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    const pause = page.getByRole('button', { name: '一時停止', exact: true })
    await expect(pause).toBeVisible()
    await openConfirmation()
    await expect(confirm).toContainText('このアルバムの再生を停止します')
    await confirm
      .getByRole('button', { name: '完全に削除する', exact: true })
      .click()
    await expect(confirm).toBeHidden()
    await expect(albumCard).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: other, exact: true }),
    ).toBeVisible()
    await expect(pause).toHaveCount(0)
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await expect(albumCard).toHaveCount(0)
    expect(await readFile(original)).toEqual(originalBytes)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('track management edits, adds, restores and permanently deletes managed audio without changing originals', async () => {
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
    await editor.getByLabel('曲順', { exact: true }).fill('0')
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
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('1曲は取り込み済み')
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
      '曲を選択してください',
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
    const snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    const target = snapshot.albums[0].tracks.find(
      (track) => track.title === '練習用ワルツ',
    )!
    const copy = path.join(snapshot.root, target.filePath)
    await clickTrackMenuItem(page, '練習用ワルツ', '練習用ワルツを削除')
    await page
      .getByRole('dialog', { name: '曲を削除しますか？', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await page
      .getByRole('button', { name: '削除した曲を表示', exact: true })
      .click()
    const permanentlyDelete = deleted.getByRole('button', {
      name: '練習用ワルツを完全に削除',
      exact: true,
    })
    await permanentlyDelete.click()
    const purge = page.getByRole('dialog', {
      name: '曲を完全に削除しますか？',
      exact: true,
    })
    await expect(purge).toContainText('練習用ワルツ')
    await purge.getByRole('button', { name: 'キャンセル', exact: true }).click()
    await expect(
      deleted.getByRole('button', { name: '練習用ワルツを復元', exact: true }),
    ).toBeVisible()
    expect(await readFile(copy)).toEqual(originalBytes)
    await permanentlyDelete.click()
    await purge
      .getByRole('button', { name: '完全に削除する', exact: true })
      .click()
    await expect(deleted).toContainText('削除した曲はありません')
    await expect(purge).toHaveCount(0)
    await expect(
      deleted.getByRole('button', { name: '練習用ワルツを復元', exact: true }),
    ).toHaveCount(0)
    await expect(readFile(copy)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(original)).toEqual(originalBytes)
    expect(await readFile(additional)).toEqual(additionalBytes)

    await deleted.getByRole('button', { name: '閉じる', exact: true }).click()
    const remaining = (
      await page.evaluate(() => window.libraryApi.initialize())
    ).library!.albums[0].tracks
    expect(remaining).toHaveLength(2)
    for (const track of remaining) {
      await clickTrackMenuItem(page, track.title, `${track.title}を削除`)
      await page
        .getByRole('dialog', { name: '曲を削除しますか？', exact: true })
        .getByRole('button', { name: '削除する', exact: true })
        .click()
    }
    await page.getByRole('button', { name: '削除した曲を表示' }).click()
    const purgeAll = deleted.getByRole('button', { name: 'すべて完全に削除…' })
    await purgeAll.click()
    const bulkConfirmation = page.getByRole('dialog', {
      name: '削除した曲をすべて完全に削除しますか？',
      exact: true,
    })
    await expect(bulkConfirmation).toContainText(
      '「01 Waltz Practice」の削除済み 2曲',
    )
    await bulkConfirmation.getByRole('button', { name: 'キャンセル' }).click()
    await expect(deleted.getByRole('listitem')).toHaveCount(2)
    await purgeAll.click()
    await bulkConfirmation
      .getByRole('button', { name: '完全に削除する', exact: true })
      .click()
    await expect(deleted).toContainText('削除した曲はありません')
    await expect(purgeAll).toHaveCount(0)
    for (const track of remaining)
      await expect(
        readFile(path.join(snapshot.root, track.filePath)),
      ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(additional)).toEqual(additionalBytes)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album batch editor registers a dance style for a selected range and reviews title suggestions', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-style-batch-e2e-'))
  const source = path.join(workspace, 'source')
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const album = path.join(source, '01 Waltz Practice')
  const audio = await readFile(path.join(album, '01 Original tone.wav'))
  for (let number = 3; number <= 14; number++) {
    const copy = Buffer.from(audio)
    copy[100] = number
    const suggestions = [
      '04_Jaaaa',
      '05_J',
      '06_VienneseWaltz-Libiamo',
      '07_R',
      '08 Roar - QS51',
      '09 Mystic Waltz - SW 29',
    ]
    const name =
      suggestions[number - 4] ?? `${String(number).padStart(2, '0')} Practice`
    await writeFile(path.join(album, `${name}.wav`), copy)
  }
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${path.join(workspace, 'profile')}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await chooseImport(app, page, [album])
    const loadTracks = () =>
      page.evaluate(
        async () =>
          (await window.libraryApi.initialize()).library!.albums[0].tracks,
      )
    const [first, second, third, fourth, , sixth] = await loadTracks()
    await page.evaluate(
      (track) =>
        window.libraryApi.updateTrack(track.id, {
          title: track.title,
          artist: track.artist,
          trackNumber: track.trackNumber,
          memo: '編集メモ',
          bpm: 104.3,
          tags: ['Tango', 'デモ'],
        }),
      second,
    )
    await page.reload()
    await page
      .getByRole('button', { name: '01 Waltz Practice', exact: true })
      .click()
    const albumMenu = page.getByRole('button', {
      name: '01 Waltz Practiceのアルバム操作',
      exact: true,
    })
    const openBatch = async () => {
      await albumMenu.click()
      await page
        .getByRole('menuitem', { name: 'まとめて編集', exact: true })
        .click()
    }
    await expect(
      page.getByRole('button', { name: 'まとめて編集', exact: true }),
    ).toHaveCount(0)
    await openBatch()
    const dialog = page.getByRole('dialog', {
      name: 'まとめて編集',
      exact: true,
    })
    const checkbox = (title: string) =>
      dialog.getByRole('checkbox', { name: `${title}を選択`, exact: true })
    const tools = dialog.getByRole('button', { name: '種目・BPM', exact: true })
    const openTool = async (name: string) => {
      await tools.click()
      await dialog.getByRole('menuitem', { name, exact: true }).click()
    }
    await expect(dialog.getByRole('menu')).toHaveCount(0)
    await tools.press('ArrowDown')
    await expect(
      dialog.getByRole('menuitem', { name: '曲名から種目・MPMを推測' }),
    ).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog.getByRole('menu')).toHaveCount(0)
    await expect(tools).toBeFocused()
    await expect(checkbox(sixth.title)).toBeInViewport()
    const trackList = dialog.getByRole('list', { name: '対象の曲' })
    await expect(trackList.getByText('タンゴ', { exact: true })).toBeVisible()
    await expect(trackList.getByText('種目未登録').first()).toBeVisible()
    const selectRangeAndStyle = async () => {
      await expect(dialog.getByRole('status')).toHaveText('0曲を選択中')
      const next = dialog.getByRole('button', {
        name: '種目を選ぶ',
        exact: true,
      })
      await expect(next).toBeDisabled()
      await checkbox(first.title).click()
      await checkbox(third.title).click({ modifiers: ['Shift'] })
      await expect(checkbox(second.title)).toBeChecked()
      await expect(checkbox(fourth.title)).not.toBeChecked()
      await expect(dialog.getByRole('status')).toHaveText('3曲を選択中')
      await next.click()
      await dialog.getByRole('button', { name: 'ワルツ', exact: true }).click()
    }
    await selectRangeAndStyle()
    await expect(
      dialog.getByRole('region', { name: '登録内容' }),
    ).toContainText('タンゴ → ワルツ')
    await dialog.getByRole('button', { name: '曲に戻る', exact: true }).click()
    await expect(checkbox(second.title)).toBeChecked()
    await expect(checkbox(fourth.title)).not.toBeChecked()
    await dialog
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect((await loadTracks())[1].tags).toContain('Tango')
    await openBatch()
    await selectRangeAndStyle()
    await dialog
      .getByRole('button', { name: '種目を上書きして保存', exact: true })
      .click()
    await expect(dialog).not.toBeVisible()
    const notifications = page.getByRole('region', {
      name: '通知',
      exact: true,
    })
    const toast = notifications.getByRole('status')
    await expect(toast).toHaveText('3曲に「ワルツ」を登録しました。')
    const footer = page.getByRole('contentinfo', { name: '音楽プレーヤー' })
    const bar = (await footer.boundingBox())!
    const popup = (await notifications.boundingBox())!
    expect(bar.x + bar.width - (popup.x + popup.width)).toBeCloseTo(12, 0)
    expect(bar.y - (popup.y + popup.height)).toBeCloseTo(12, 0)
    const saved = await loadTracks()
    expect(saved[0].tags).toEqual(['ワルツ'])
    expect(saved[1].tags).toEqual(expect.arrayContaining(['ワルツ', 'デモ']))
    expect(saved[1].tags).not.toContain('Tango')
    expect(saved[1]).toMatchObject({ memo: '編集メモ', bpm: 104.3 })
    expect(saved[2].tags).toEqual(['ワルツ'])
    expect(saved[3].tags).toEqual([])
    await expect(toast).toHaveCount(0, { timeout: 5500 })

    await openBatch()
    await openTool('曲名から種目・MPMを推測')
    const candidate = (title: string) =>
      dialog.getByRole('combobox', { name: `${title}の種目`, exact: true })
    await expect(candidate(first.title)).toHaveCount(0)
    await expect(candidate('04_Jaaaa')).toHaveValue('')
    await expect(candidate('05_J')).toHaveValue('ジャイブ')
    const missingStyle = candidate('04_Jaaaa')
    const background = (element: Element) =>
      getComputedStyle(element).backgroundColor
    const unassignedColor = await missingStyle.evaluate(background)
    const assignedColor = await candidate('05_J').evaluate(background)
    expect(unassignedColor).not.toBe(assignedColor)
    await missingStyle.selectOption('タンゴ')
    await expect(missingStyle).toHaveCSS('background-color', assignedColor)
    await missingStyle.selectOption('')
    await expect(missingStyle).toHaveCSS('background-color', unassignedColor)
    await expect(candidate('06_VienneseWaltz-Libiamo')).toHaveValue(
      'ヴェニーズワルツ',
    )
    await expect(candidate('07_R')).toHaveValue('ルンバ')
    await expect(dialog.getByRole('status')).toHaveText('5曲を登録予定')
    expect(
      (await loadTracks()).slice(3).every(({ tags }) => !tags.length),
    ).toBe(true)
    const previewAudio = dialog.locator('audio')
    await dialog.getByRole('button', { name: '04_Jaaaaを試聴' }).click()
    await expect
      .poll(() =>
        previewAudio.evaluate((audio: HTMLAudioElement) => audio.currentTime),
      )
      .toBeGreaterThan(0)
    await expect(previewAudio).toHaveAttribute('src', /\/track\/\d+$/)
    await dialog.getByRole('button', { name: '04_Jaaaaの試聴を停止' }).click()
    await expect(previewAudio).not.toHaveAttribute('src')
    await candidate('06_VienneseWaltz-Libiamo').selectOption('タンゴ')
    await candidate('07_R').selectOption('')
    await expect(candidate('08 Roar - QS51')).toHaveValue('クイックステップ')
    await expect(dialog.getByText('51 MPM（204 BPM）')).toBeVisible()
    const tempo = dialog.getByRole('checkbox', {
      name: '09 Mystic Waltz - SW 29の29 MPMを保存',
    })
    await tempo.uncheck()
    await dialog
      .getByRole('button', { name: '候補を保存', exact: true })
      .click()
    await expect(dialog).toHaveCount(0)
    await expect(toast).toHaveText('4曲の登録内容を保存しました。')
    const suggestedTracks = await loadTracks()
    expect(suggestedTracks[7]).toMatchObject({
      tags: ['クイックステップ'],
      bpm: 204,
    })
    expect(suggestedTracks[8].tags).toEqual(['ワルツ'])
    expect(suggestedTracks[8].bpm == null).toBe(true)
    await openBatch()
    await openTool('曲名から種目・MPMを推測')
    await expect(candidate('08 Roar - QS51')).toHaveCount(0)
    await expect(tempo).toBeChecked()
    await candidate('07_R').selectOption('')
    await expect(dialog.getByRole('status')).toHaveText('1曲を登録予定')
    await dialog.getByRole('button', { name: '候補を保存' }).click()
    await expect(dialog).toHaveCount(0)
    expect((await loadTracks())[8]).toMatchObject({ tags: ['ワルツ'], bpm: 87 })
    expect((await loadTracks()).slice(3, 7).map(({ tags }) => tags)).toEqual([
      [],
      ['ジャイブ'],
      ['タンゴ'],
      [],
    ])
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
          '<img src="../Jacket-b/BED-3.jpg"><table><tr><td>1</td><td>Original tone</td><td>ワルツ</td><td>29 MPM</td></tr><tr><td>2</td><td>Short tone</td><td>タンゴ</td><td>129 BPM</td></tr><tr><td>4</td><td>Jaaaa</td><td>ジャイブ</td><td>42</td></tr></table>',
          { headers: { 'Content-Type': 'text/html; charset=UTF-8' } },
        )
      }
    })
    await openBatch()
    await openTool('CD情報から種目・BPMを取得')
    const catalog = page.getByRole('dialog', {
      name: 'CD情報から種目・BPMを取得',
    })
    await catalog.getByLabel('フオノのCD品番・曲目ページURL').fill('BED-3')
    await catalog.getByRole('button', { name: '曲目と照合' }).click()
    await expect(
      catalog.getByRole('img', { name: 'CDのジャケット画像' }),
    ).toHaveJSProperty('naturalWidth', 1)
    const loadCoverPath = () =>
      page.evaluate(
        async () =>
          (await window.libraryApi.initialize()).library!.albums[0].coverPath,
      )
    expect(await loadCoverPath()).toBeNull()
    await catalog
      .getByRole('button', { name: 'このジャケット画像を登録' })
      .click()
    await expect(
      catalog.getByRole('button', { name: 'ジャケット画像を登録済み' }),
    ).toBeDisabled()
    expect(await loadCoverPath()).toMatch(/^\.dance-covers\/.+\.png$/)
    await expect(catalog.getByText('保存するBPM 87')).toBeVisible()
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
    await expect(referenceTempo).toBeChecked()
    await referenceTempo.press('ArrowRight')
    await expect(measuresPerMinute).toBeChecked()
    await measuresPerMinute.press('ArrowRight')
    await expect(beatsPerMinute).toBeChecked()
    await expect(
      catalog.getByText('保存するBPM 42', { exact: true }),
    ).toBeVisible()
    await referenceTempo.check()
    await expect(
      catalog.getByText('保存するBPM 42', { exact: true }),
    ).toHaveCount(0)
    await expect(
      catalog.getByText('掲載テンポ 42 （単位の記載なし）'),
    ).toBeVisible()
    await expect(catalog.getByText('CDのBPM 129')).toBeVisible()
    await expect(
      catalog.getByRole('checkbox', { name: 'Short toneのCD情報を保存' }),
    ).toBeDisabled()
    await expect(catalog.getByRole('status')).toContainText('2曲を保存予定')
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)
    const catalogSaved = await loadTracks()
    expect(catalogSaved[0]).toMatchObject({ bpm: 87, tags: ['ワルツ'] })
    expect(catalogSaved[1]).toMatchObject({ bpm: 104.3 })
    expect(catalogSaved[3].bpm ?? null).toBeNull()
    expect(catalogSaved[3].tags).toEqual(['ジャイブ'])

    await openBatch()
    await openTool('CD情報から種目・BPMを取得')
    await catalog.getByLabel('フオノのCD品番・曲目ページURL').fill('BED-3')
    await catalog.getByRole('button', { name: '曲目と照合' }).click()
    await catalog
      .getByRole('checkbox', { name: '登録済みのBPMも更新する' })
      .check()
    await expect(catalog.getByText('保存するBPM 129')).toBeVisible()
    await catalog.getByRole('button', { name: 'CD情報を保存' }).click()
    await expect(catalog).toHaveCount(0)
    const updated = (await loadTracks())[1]
    expect(updated.bpm).toBe(129)
    expect(updated.tags).toEqual(catalogSaved[1].tags)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

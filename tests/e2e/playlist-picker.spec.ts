import {
  test,
  expect,
  _electron as electron,
  type Locator,
} from '@playwright/test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { LibraryService } from '../../electron/main/services/library'
const require = createRequire(import.meta.url)

async function checkLayout(dialog: Locator) {
  const bounds = await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const albums = element
      .querySelector('.playlist-album-picker')!
      .getBoundingClientRect()
    const tracks = element
      .querySelector('.playlist-track-picker')!
      .getBoundingClientRect()
    const footer = element
      .querySelector('.playlist-add-footer')!
      .getBoundingClientRect()
    return {
      contained:
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= innerHeight &&
        rect.right <= innerWidth,
      noOuterScroll:
        element.scrollHeight <= element.clientHeight + 1 &&
        element.scrollWidth <= element.clientWidth + 1,
      twoColumns: albums.right < tracks.left,
      listHeight: Math.min(albums.height, tracks.height),
      footerVisible: footer.top >= tracks.bottom && footer.bottom < rect.bottom,
    }
  })
  expect(bounds.contained).toBe(true)
  expect(bounds.noOuterScroll).toBe(true)
  expect(bounds.twoColumns).toBe(true)
  expect(bounds.listHeight).toBeGreaterThan(180)
  expect(bounds.footerVisible).toBe(true)
}

test('playlist picker searches many albums, retains selections, fixes the destination only for direct additions and keeps footer controls visible', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-playlist-picker-'))
  const profile = path.join(workspace, 'profile')
  const root = path.join(profile, 'Library')
  const service = new LibraryService()
  const wav = Buffer.alloc(44 + 1600)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(1600, 40)
  try {
    for (let i = 1; i <= 18; i++) {
      const folder = path.join(
        root,
        `${String(i).padStart(2, '0')} Party Album`,
      )
      await mkdir(folder, { recursive: true })
      for (let j = 1; j <= 24; j++)
        await writeFile(
          path.join(folder, `${String(j).padStart(2, '0')} Demo.wav`),
          wav,
        )
    }
    await service.open(root)
    await service.savePlaylist(null, { name: 'パーティ用', entries: [] })
    for (let i = 1; i <= 7; i++)
      await service.savePlaylist(null, { name: `レッスン ${i}`, entries: [] })
  } finally {
    service.close()
  }
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: null,
      volume: 0,
      speed: 100,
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
    await expect(page.locator('.album-card')).toHaveCount(18)
    const before = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    await page
      .locator('.sidebar')
      .getByRole('button', { name: /^プレイリスト/ })
      .click()
    await page.getByRole('button', { name: 'パーティ用', exact: true }).click()
    await page.getByRole('button', { name: '曲を追加', exact: true }).click()
    let dialog = page.getByRole('dialog', {
      name: '「パーティ用」に曲を追加',
      exact: true,
    })
    await expect(
      dialog.getByRole('radiogroup', { name: '追加先のプレイリスト' }),
    ).toHaveCount(0)
    const search = dialog.getByRole('searchbox', { name: 'アルバム名を検索' })
    await checkLayout(dialog)
    const firstTrack = dialog.getByRole('checkbox', {
      name: '01 Demo（01 Party Album）を選択',
      exact: true,
    })
    await firstTrack.check()
    await search.fill('ｐａｒｔｙ １８')
    await expect(dialog.locator('.playlist-album-choice')).toHaveCount(2)
    await expect(dialog.getByRole('checkbox')).toHaveCount(24)
    await dialog
      .getByRole('checkbox', {
        name: '01 Demo（18 Party Album）を選択',
        exact: true,
      })
      .check()
    await expect(dialog.locator('.playlist-add-footer')).toContainText(
      '2曲を選択中',
    )
    await search.press('Enter')
    await expect(dialog).toBeVisible()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists[0].entries,
    ).toHaveLength(0)
    await search.fill('一致しない名前')
    await expect(dialog).toContainText('一致するアルバムがありません')
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(
      dialog.getByRole('button', { name: '2曲を追加', exact: true }),
    ).toBeEnabled()
    await dialog
      .getByRole('button', { name: 'アルバム検索をクリア', exact: true })
      .click()
    await expect(dialog.getByRole('checkbox')).toHaveCount(432)
    await expect(firstTrack).toBeChecked()
    await expect(
      dialog.getByRole('checkbox', {
        name: '01 Demo（18 Party Album）を選択',
        exact: true,
      }),
    ).toBeChecked()
    await page.screenshot({ path: 'test-results/playlist-picker-wide.png' })
    await page.setViewportSize({ width: 920, height: 640 })
    await checkLayout(dialog)
    const footerBefore = await dialog
      .locator('.playlist-add-footer')
      .boundingBox()
    await dialog.locator('.playlist-track-picker').evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await dialog.locator('.playlist-album-picker').evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    expect(await dialog.locator('.playlist-add-footer').boundingBox()).toEqual(
      footerBefore,
    )
    await page.screenshot({ path: 'test-results/playlist-picker-narrow.png' })
    await dialog.getByRole('button', { name: '2曲を追加', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const saved = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(
      saved.playlists
        .find((playlist) => playlist.name === 'パーティ用')
        ?.entries.map((entry) => entry.trackId),
    ).toEqual([before.albums[0].tracks[0].id, before.albums[17].tracks[0].id])
    await page
      .locator('.sidebar')
      .getByRole('button', { name: /^CD棚/ })
      .click()
    await page
      .getByRole('button', { name: '01 Party Album', exact: true })
      .click()
    await page
      .getByRole('button', { name: '01 Demoのその他の操作', exact: true })
      .click()
    await page
      .getByRole('menuitem', {
        name: '01 Demoをプレイリストに追加',
        exact: true,
      })
      .click()
    dialog = page.getByRole('dialog', {
      name: 'プレイリストに曲を追加',
      exact: true,
    })
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(
      dialog.getByRole('searchbox', { name: 'アルバム名を検索' }),
    ).toHaveCount(0)
    await expect(dialog).toContainText('01 Demo')
    const destinations = dialog.getByRole('radiogroup', {
      name: '追加先のプレイリスト',
    })
    await expect(
      destinations.getByRole('radio', { name: 'パーティ用', exact: true }),
    ).toBeVisible()
    await dialog
      .getByRole('searchbox', { name: 'プレイリスト名を検索' })
      .fill('レッスン ７')
    await expect(destinations.getByRole('radio')).toHaveCount(2)
    await destinations
      .getByRole('radio', { name: 'レッスン 7', exact: true })
      .check()
    await expect(
      dialog.getByRole('button', { name: '1曲を追加', exact: true }),
    ).toBeEnabled()
    await destinations
      .getByRole('radio', { name: '新しいプレイリストを作成', exact: true })
      .check()
    await dialog
      .getByRole('textbox', { name: 'プレイリスト名', exact: true })
      .fill('予備用')
    await expect(
      dialog.getByRole('button', { name: '1曲を追加', exact: true }),
    ).toBeInViewport()
    await page.screenshot({
      path: 'test-results/playlist-picker-new-target.png',
    })
    await dialog
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists,
    ).toEqual(saved.playlists)
    expect(await page.locator('audio').getAttribute('src')).toBeNull()
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

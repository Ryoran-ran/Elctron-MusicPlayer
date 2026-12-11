import {
  test,
  expect,
  _electron as electron,
  type Page,
  type Locator,
} from '@playwright/test'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { openNativePlayerInfo } from '../helpers/player-info'
const require = createRequire(import.meta.url)

async function openGroups(page: Page) {
  await page
    .locator('.sidebar')
    .getByRole('button', { name: /^グループ/ })
    .click()
}
async function setup(extraAlbums = 0) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-groups-e2e-'))
  const source = path.join(workspace, 'source')
  const profile = path.join(workspace, 'profile')
  await mkdir(profile)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const fixture = await readFile(
    path.join(source, '01 Waltz Practice', '01 Original tone.wav'),
  )
  for (let index = 1; index <= extraAlbums; index++) {
    const folder = path.join(
      source,
      `${String(index).padStart(2, '0')} Lesson CD`,
    )
    await mkdir(folder)
    await writeFile(path.join(folder, '01 Demo.wav'), fixture)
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
  await expect(page.locator('.album-card')).toHaveCount(3 + extraAlbums)
  const library = (await page.evaluate(() => window.libraryApi.initialize()))
    .library!
  return { workspace, app, page, launch, library }
}

async function checkPickerLayout(dialog: Locator) {
  const result = await dialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const lists = Array.from(
      element.querySelectorAll('.group-album-picker'),
    ).map((list) => list.getBoundingClientRect())
    const footer = element
      .querySelector('.group-picker-footer')!
      .getBoundingClientRect()
    return {
      contained:
        bounds.left >= 0 &&
        bounds.top >= 0 &&
        bounds.right <= innerWidth &&
        bounds.bottom <= innerHeight,
      wide: bounds.width >= Math.min(980, innerWidth - 48) - 1,
      noOuterScroll:
        element.scrollHeight <= element.clientHeight + 1 &&
        element.scrollWidth <= element.clientWidth + 1,
      twoColumns: lists[0].right < lists[1].left,
      listHeight: Math.min(...lists.map((list) => list.height)),
      footerVisible:
        footer.top >= Math.max(...lists.map((list) => list.bottom)) &&
        footer.bottom < bounds.bottom,
    }
  })
  expect(result.contained).toBe(true)
  expect(result.wide).toBe(true)
  expect(result.noOuterScroll).toBe(true)
  expect(result.twoColumns).toBe(true)
  expect(result.listHeight).toBeGreaterThan(150)
  expect(result.footerVisible).toBe(true)
}

test('group picker searches and preserves hidden selections, selects only results, previews removal and fixes footer at both sizes', async () => {
  const { workspace, app, page, library } = await setup(20)
  try {
    await openGroups(page)
    await page
      .getByRole('button', { name: 'グループを作成', exact: true })
      .click()
    let dialog = page.getByRole('dialog', {
      name: 'グループを作成',
      exact: true,
    })
    await dialog
      .getByRole('textbox', { name: 'グループ名', exact: true })
      .fill('検索テスト')
    await dialog
      .getByRole('checkbox', { name: '01 Waltz Practice', exact: true })
      .check()
    const search = dialog.getByRole('searchbox', {
      name: 'アルバム名を検索',
      exact: true,
    })
    await search.fill('ＬＥＳＳＯＮ　１１')
    await expect(dialog.getByRole('checkbox')).toHaveCount(1)
    await dialog
      .getByRole('button', { name: '表示中をすべて選択', exact: true })
      .click()
    await expect(dialog.locator('.group-picker-footer')).toContainText(
      '2枚を選択中',
    )
    await expect(
      dialog.getByRole('region', { name: '選択中のアルバム', exact: true }),
    ).toContainText('01 Waltz Practice')
    await search.press('Enter')
    await expect(dialog).toBeVisible()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .groups,
    ).toHaveLength(0)
    await search.fill('一致しない検索')
    await expect(dialog).toContainText('一致するアルバムがありません')
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(
      dialog.locator('.group-selected-albums .group-album-option'),
    ).toHaveCount(2)
    await dialog
      .getByRole('button', { name: 'アルバム検索をクリア', exact: true })
      .click()
    await expect(dialog.getByRole('checkbox')).toHaveCount(23)
    await expect(
      dialog.getByRole('checkbox', { name: '11 Lesson CD', exact: true }),
    ).toBeChecked()
    await dialog
      .getByRole('button', {
        name: '01 Waltz Practiceを選択から外す',
        exact: true,
      })
      .click()
    await expect(
      dialog.getByRole('checkbox', { name: '01 Waltz Practice', exact: true }),
    ).not.toBeChecked()
    await search.fill('lesson')
    await dialog
      .getByRole('button', { name: '表示中をすべて選択', exact: true })
      .click()
    await expect(dialog.locator('.group-picker-footer')).toContainText(
      '20枚を選択中',
    )
    await checkPickerLayout(dialog)
    await page.screenshot({ path: 'test-results/group-picker-wide.png' })
    await page.setViewportSize({ width: 920, height: 640 })
    await checkPickerLayout(dialog)
    const footer = await dialog.locator('.group-picker-footer').boundingBox()
    for (const list of await dialog.locator('.group-album-picker').all())
      await list.evaluate((element) => {
        element.scrollTop = element.scrollHeight
      })
    expect(await dialog.locator('.group-picker-footer').boundingBox()).toEqual(
      footer,
    )
    await page.screenshot({ path: 'test-results/group-picker-narrow.png' })
    await dialog.getByRole('button', { name: '作成する', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    let snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    const group = snapshot.groups[0]
    expect(group.albumIds).toHaveLength(20)
    expect(snapshot.albums).toEqual(library.albums)
    await page
      .getByRole('button', { name: 'アルバムを追加・整理', exact: true })
      .click()
    dialog = page.getByRole('dialog', {
      name: 'アルバムを追加・整理',
      exact: true,
    })
    await checkPickerLayout(dialog)
    await dialog
      .getByRole('button', { name: '選択を解除', exact: true })
      .click()
    await dialog
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .groups[0],
    ).toEqual(group)
    await page
      .getByRole('button', { name: 'アルバムを追加・整理', exact: true })
      .click()
    dialog = page.getByRole('dialog', {
      name: 'アルバムを追加・整理',
      exact: true,
    })
    await dialog
      .getByRole('searchbox', { name: 'アルバム名を検索', exact: true })
      .fill('11 Lesson')
    await dialog
      .getByRole('checkbox', { name: '11 Lesson CD', exact: true })
      .uncheck()
    await page.screenshot({ path: 'test-results/group-picker-edit.png' })
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.groups[0].albumIds).toHaveLength(19)
    expect(snapshot.groups[0].albumIds).not.toContain(
      library.albums.find((album) => album.title === '11 Lesson CD')!.id,
    )
    expect(snapshot.albums).toEqual(library.albums)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
async function createGroup(page: Page, name: string, albums: string[]) {
  await openGroups(page)
  await page
    .getByRole('button', { name: 'グループを作成', exact: true })
    .click()
  const dialog = page.getByRole('dialog', {
    name: 'グループを作成',
    exact: true,
  })
  await dialog
    .getByRole('textbox', { name: 'グループ名', exact: true })
    .fill(name)
  for (const album of albums)
    await dialog.getByRole('checkbox', { name: album, exact: true }).check()
  await dialog.getByRole('button', { name: '作成する', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
}

test('group UI creates shared album shelves, filters by album and track tags, returns from albums, removes references and persists without interrupting playback', async () => {
  const context = await setup()
  let app = context.app
  try {
    let page = context.page
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const waltz = context.library.albums.find(
      (album) => album.title === '01 Waltz Practice',
    )!
    const rumba = context.library.albums.find(
      (album) => album.title === '02 Rumba Practice',
    )!
    await page.evaluate(
      async ({ waltz, rumba }) => {
        await window.libraryApi.updateAlbum(waltz.id, {
          title: waltz.title,
          artist: '',
          memo: '',
          tags: ['デモ'],
        })
        const track = rumba.tracks[0]
        await window.libraryApi.updateTrack(track.id, {
          title: track.title,
          artist: '',
          trackNumber: track.trackNumber,
          memo: '',
          tags: ['ルンバ'],
        })
      },
      { waltz, rumba },
    )
    await page.reload()
    await page.getByRole('button', { name: waltz.title, exact: true }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    const playerInfo = await openNativePlayerInfo(page)
    await playerInfo
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await playerInfo.getByRole('button', { name: '再生詳細を閉じる' }).click()
    const audioSource = await page.locator('audio').getAttribute('src')
    await createGroup(page, 'パーティ用', [waltz.title, rumba.title])
    await expect(page.locator('.group-album-card')).toHaveCount(2)
    await page.screenshot({ path: 'test-results/group-albums.png' })
    await page
      .getByRole('combobox', { name: '絞り込みタグを追加' })
      .selectOption('ルンバ')
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await page.getByRole('button', { name: rumba.title, exact: true }).click()
    await expect(page.locator('.breadcrumb')).toContainText('パーティ用')
    await expect(page.locator('.track-table tbody tr')).toHaveCount(1)
    await page
      .getByRole('button', { name: 'グループに戻る', exact: true })
      .click()
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await page
      .getByRole('button', { name: '絞り込みをクリア', exact: true })
      .click()
    await page
      .getByRole('combobox', { name: '絞り込みタグを追加' })
      .selectOption('デモ')
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await expect(
      page.getByRole('button', { name: waltz.title, exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '絞り込みをクリア', exact: true })
      .click()
    await createGroup(page, 'レッスン用', [waltz.title])
    await openGroups(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page.getByRole('button', { name: 'パーティ用', exact: true }).click()
    await page
      .getByRole('button', {
        name: `${rumba.title}のグループ操作`,
        exact: true,
      })
      .click()
    await page
      .getByRole('menuitem', {
        name: `${rumba.title}をグループから外す`,
        exact: true,
      })
      .click()
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await page.setViewportSize({ width: 920, height: 640 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({ path: 'test-results/group-narrow.png' })
    await expect(page.locator('audio')).toHaveAttribute('src', audioSource!)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).paused),
    ).toBe(false)
    const snapshot = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(snapshot.groups.map((group) => group.albumIds)).toEqual([
      [waltz.id],
      [waltz.id],
    ])
    expect(snapshot.albums).toHaveLength(3)
    expect(errors).toEqual([])
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await openGroups(page)
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page.getByRole('button', { name: 'パーティ用', exact: true }).click()
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await page
      .getByRole('button', { name: 'アルバムを追加・整理', exact: true })
      .click()
    const editor = page.getByRole('dialog', {
      name: 'アルバムを追加・整理',
      exact: true,
    })
    await editor
      .getByRole('checkbox', { name: rumba.title, exact: true })
      .check()
    await editor.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(page.locator('.group-album-card')).toHaveCount(2)
  } finally {
    await app.close()
    await rm(context.workspace, { recursive: true, force: true })
  }
})

test('group UI keeps drafts on duplicate errors, cancels edits and confirms group deletion while retaining albums, queue, playlists and audio', async () => {
  const { workspace, app, page, library } = await setup()
  try {
    const [album, other] = library.albums
    await page.evaluate(
      async ({ album, other }) => {
        const entries = [
          { id: crypto.randomUUID(), trackId: album.tracks[0].id },
        ]
        await window.libraryApi.saveQueue(entries)
        await window.libraryApi.savePlaylist(null, {
          name: '保存済み',
          entries,
        })
        await window.libraryApi.saveGroup(null, {
          name: 'A',
          albumIds: [album.id],
        })
        await window.libraryApi.saveGroup(null, {
          name: 'B',
          albumIds: [album.id, other.id],
        })
      },
      { album, other },
    )
    await page.reload()
    const before = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    const original = await readFile(
      path.join(before.root, album.tracks[0].filePath),
    )
    await page.getByRole('button', { name: album.title, exact: true }).click()
    await page
      .getByRole('button', {
        name: `${album.tracks[0].title}を再生`,
        exact: true,
      })
      .click()
    const playerInfo = await openNativePlayerInfo(page)
    await playerInfo
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await playerInfo.getByRole('button', { name: '再生詳細を閉じる' }).click()
    const audioSource = await page.locator('audio').getAttribute('src')
    await openGroups(page)
    await page.getByRole('button', { name: 'A', exact: true }).click()
    await page
      .getByRole('button', { name: 'グループの操作', exact: true })
      .click()
    await page
      .getByRole('menuitem', { name: 'グループ名を変更', exact: true })
      .click()
    let dialog = page.getByRole('dialog', {
      name: 'グループ名を変更',
      exact: true,
    })
    await dialog
      .getByRole('textbox', { name: 'グループ名', exact: true })
      .fill('B')
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('同じ名前のグループ')
    await expect(
      dialog.getByRole('textbox', { name: 'グループ名', exact: true }),
    ).toHaveValue('B')
    await dialog
      .getByRole('textbox', { name: 'グループ名', exact: true })
      .fill('A 更新')
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'A 更新', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'アルバムを追加・整理', exact: true })
      .click()
    dialog = page.getByRole('dialog', {
      name: 'アルバムを追加・整理',
      exact: true,
    })
    await dialog
      .getByRole('button', { name: '選択を解除', exact: true })
      .click()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.group-album-card')).toHaveCount(1)
    await page
      .getByRole('button', { name: 'グループの操作', exact: true })
      .click()
    await page
      .getByRole('menuitem', { name: 'グループを削除', exact: true })
      .click()
    dialog = page.getByRole('dialog', { name: 'グループを削除', exact: true })
    await dialog
      .getByRole('button', { name: 'キャンセル', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'A 更新', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'グループの操作', exact: true })
      .click()
    await page
      .getByRole('menuitem', { name: 'グループを削除', exact: true })
      .click()
    await page
      .getByRole('dialog', { name: 'グループを削除', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'わたしのグループ.' }),
    ).toBeVisible()
    await expect(page.locator('.album-card')).toHaveCount(1)
    const after = (await page.evaluate(() => window.libraryApi.initialize()))
      .library!
    expect(after.groups).toEqual([
      before.groups.find((group) => group.name === 'B'),
    ])
    expect(after.albums).toEqual(before.albums)
    expect(after.queue).toEqual(before.queue)
    expect(after.playlists).toEqual(before.playlists)
    expect(
      await readFile(path.join(after.root, album.tracks[0].filePath)),
    ).toEqual(original)
    await expect(page.locator('audio')).toHaveAttribute('src', audioSource!)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).paused),
    ).toBe(false)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

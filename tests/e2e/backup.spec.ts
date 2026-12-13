import { test, expect, _electron as electron } from '@playwright/test'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  realpath,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import sharp from 'sharp'
import { LibraryService } from '../../electron/main/services/library'
import { prepareManagedLibrary } from '../../electron/main/services/managed-library'
import { BACKUP_MANIFEST } from '../../electron/main/services/backup'
import type { ElectronApplication } from '@playwright/test'
import { openNativePlayerInfo } from '../helpers/player-info'
const require = createRequire(import.meta.url)

async function chooseDirectory(
  app: ElectronApplication,
  directory: string | null,
) {
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = (async () => ({
      canceled: directory === null,
      filePaths: directory ? [directory] : [],
    })) as typeof dialog.showOpenDialog
  }, directory)
}

test('backup UI cancels safely, preserves playback, previews and restores all library data, keeps an automatic backup and persists on restart', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-backup-ui-'))
  const profile = path.join(workspace, 'profile')
  const source = path.join(workspace, 'source')
  const backups = path.join(workspace, 'Backups')
  await mkdir(profile)
  await mkdir(backups)
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  await sharp({
    create: { width: 80, height: 100, channels: 4, background: '#6d5bd0' },
  })
    .png()
    .toFile(path.join(source, '01 Waltz Practice', 'cover.png'))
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
    await chooseDirectory(app, source)
    await page.getByRole('button', { name: '音源を追加', exact: true }).click()
    await page
      .getByRole('dialog', { name: '音源を取り込む', exact: true })
      .getByRole('button', { name: '取り込む', exact: true })
      .click()
    await expect(page.locator('.main-content')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    const before = await page.evaluate(async () => {
      let library = (await window.libraryApi.initialize()).library!
      const a = library.albums[0]
      await window.libraryApi.updateAlbum(a.id, {
        title: 'Saved album',
        artist: 'Artist',
        memo: 'Memo',
        tags: ['デモ'],
      })
      await window.libraryApi.adjustCover(
        a.id,
        { x: 13, y: 72, zoom: 1.3, rotation: 8.2 },
        a.coverPath!,
      )
      const entries = [a.tracks[0], a.tracks[1], a.tracks[0]].map((track) => ({
        id: crypto.randomUUID(),
        trackId: track.id,
      }))
      await window.libraryApi.saveQueue([entries[0], entries[2]])
      await window.libraryApi.savePlaylist(null, {
        name: 'Saved playlist',
        entries,
      })
      await window.libraryApi.saveGroup(null, {
        name: 'Saved group',
        albumIds: [a.id],
      })
      library = await window.libraryApi.deleteTrack(a.tracks[1].id)
      return library
    })
    await writeFile(
      path.join(before.root, 'additional-data.bin'),
      Buffer.alloc(8 * 1024 * 1024, 7),
    )
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page.getByRole('button', { name: 'Saved album', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Original toneを再生', exact: true })
      .click()
    const playerInfo = await openNativePlayerInfo(page)
    await playerInfo
      .getByRole('combobox', { name: '再生モード', exact: true })
      .selectOption('repeat-track')
    await playerInfo.getByRole('button', { name: '再生詳細を閉じる' }).click()
    const audioSource = await page.locator('audio').getAttribute('src')
    await page
      .locator('.sidebar')
      .getByRole('button', { name: /^グループ/ })
      .click()
    await page.getByRole('button', { name: 'Saved group', exact: true }).click()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'バックアップ', exact: true })
      .click()
    let panel = page.getByRole('dialog', {
      name: 'バックアップと復元',
      exact: true,
    })
    await app.evaluate(() => {
      const fs = process.getBuiltinModule('fs') as typeof import('node:fs')
      const original = fs.createWriteStream
      Reflect.set(globalThis, 'restoreBackupWrites', () => {
        fs.createWriteStream = original
        process.getBuiltinModule('module')!.syncBuiltinESMExports()
      })
      fs.createWriteStream = (
        ...args: Parameters<typeof fs.createWriteStream>
      ) => {
        const stream = original(...args)
        const write = stream._write.bind(stream)
        stream._write = (chunk, encoding, callback) =>
          write(chunk, encoding, (error) => {
            setTimeout(() => callback(error), 15)
          })
        return stream
      }
      process.getBuiltinModule('module')!.syncBuiltinESMExports()
    })
    await chooseDirectory(app, backups)
    await panel
      .getByRole('button', { name: 'バックアップを作成', exact: true })
      .click()
    await expect(
      panel.getByRole('region', {
        name: 'バックアップ処理の状況',
        exact: true,
      }),
    ).toBeVisible()
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.libraryApi.getBackupProgress()))
            ?.copiedBytes ?? 0,
      )
      .toBeGreaterThan(65536)
    await panel.getByRole('button', { name: '処理を中止', exact: true }).click()
    await expect(panel.locator('.import-summary')).toContainText(
      '作成を中止しました',
    )
    expect(await readdir(backups)).toEqual([])
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    await app.evaluate(() => Reflect.get(globalThis, 'restoreBackupWrites')())
    await panel
      .getByRole('button', { name: 'バックアップを作成', exact: true })
      .click()
    await expect(panel.locator('.import-summary')).toContainText(
      'バックアップを作成しました',
    )
    const names = await readdir(backups)
    expect(names).toHaveLength(1)
    const backup = await realpath(path.join(backups, names[0]))
    const sourceManifest = await readFile(path.join(backup, BACKUP_MANIFEST))
    expect(await page.locator('audio').getAttribute('src')).toBe(audioSource)
    expect(
      await page
        .locator('audio')
        .evaluate((audio) => (audio as HTMLAudioElement).paused),
    ).toBe(false)
    await app.evaluate(({ shell }) => {
      Reflect.set(globalThis, 'backupFolderCalls', [] as string[])
      shell.openPath = async (folder) => {
        Reflect.get(globalThis, 'backupFolderCalls').push(folder)
        return ''
      }
    })
    await panel
      .getByRole('button', { name: '保存先を開く', exact: true })
      .click()
    await expect
      .poll(() =>
        app.evaluate(() => Reflect.get(globalThis, 'backupFolderCalls')),
      )
      .toEqual([backup])
    const changed = await page.evaluate(
      async (albumId) => {
        await window.libraryApi.updateAlbum(albumId, {
          title: 'Changed after backup',
          artist: '',
          memo: '',
          tags: [],
        })
        await window.libraryApi.saveQueue([])
        await window.libraryApi.savePlaylist(null, {
          name: 'New playlist',
          entries: [],
        })
        const snapshot = (await window.libraryApi.initialize()).library!
        return window.libraryApi.saveGroup(snapshot.groups[0].id, {
          name: 'Changed group',
          albumIds: [],
        })
      },
      before.albums.find((a) => a.title === 'Saved album')!.id,
    )
    await chooseDirectory(app, backup)
    await panel
      .getByRole('button', { name: 'バックアップから復元', exact: true })
      .click()
    await expect(
      panel.getByRole('region', { name: '復元内容の確認', exact: true }),
    ).toContainText('3枚のアルバム・5曲')
    await panel.getByRole('button', { name: '戻る', exact: true }).click()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .albums,
    ).toEqual(changed.albums)
    await panel
      .getByRole('button', { name: 'バックアップから復元', exact: true })
      .click()
    await page.setViewportSize({ width: 920, height: 640 })
    await page.screenshot({
      path: 'test-results/backup-confirmation.png',
      fullPage: true,
    })
    await panel
      .getByRole('button', { name: 'この内容で復元', exact: true })
      .click()
    await expect(panel.locator('.import-summary')).toContainText(
      'バックアップから復元しました',
    )
    const recovered = (
      await page.evaluate(() => window.libraryApi.initialize())
    ).library!
    expect(recovered.albums).toEqual(before.albums)
    expect(recovered.queue).toEqual(before.queue)
    expect(recovered.playlists).toEqual(before.playlists)
    expect(recovered.groups).toEqual(before.groups)
    expect(recovered.token).not.toBe(before.token)
    expect(
      await readFile(path.join(recovered.root, 'additional-data.bin')),
    ).toEqual(Buffer.alloc(8 * 1024 * 1024, 7))
    const recovery = (
      await panel.locator('.backup-location .backup-path').innerText()
    ).trim()
    await expect(
      page.getByRole('button', { name: '再生', exact: true }),
    ).toBeDisabled()
    await expect(page.locator('.workspace > .reservation-status')).toHaveCount(
      0,
    )
    await page.screenshot({
      path: 'test-results/backup-restored.png',
      fullPage: true,
    })
    expect(await readFile(path.join(backup, BACKUP_MANIFEST))).toEqual(
      sourceManifest,
    )
    expect(
      (await readdir(backup)).some(
        (name) => name.endsWith('-wal') || name.endsWith('-shm'),
      ),
    ).toBe(false)
    await panel.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Saved album', exact: true }),
    ).toBeVisible()
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(
      page.getByRole('button', { name: 'Saved album', exact: true }),
    ).toBeVisible()
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists,
    ).toEqual(before.playlists)
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'バックアップ', exact: true })
      .click()
    panel = page.getByRole('dialog', {
      name: 'バックアップと復元',
      exact: true,
    })
    await chooseDirectory(app, recovery)
    await panel
      .getByRole('button', { name: 'バックアップから復元', exact: true })
      .click()
    await panel
      .getByRole('button', { name: 'この内容で復元', exact: true })
      .click()
    await expect(panel.locator('.import-summary')).toContainText(
      'バックアップから復元しました',
    )
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .albums,
    ).toEqual(changed.albums)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .playlists,
    ).toEqual(changed.playlists)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .groups,
    ).toEqual(changed.groups)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('restore UI remains available for a corrupt live DB, rejects damaged backup content without replacement and can retry', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-backup-corrupt-ui-'),
  )
  const source = path.join(workspace, 'source')
  const backups = path.join(workspace, 'Backups')
  const profile = path.join(workspace, 'profile')
  const root = path.join(profile, 'Library')
  await mkdir(backups)
  await mkdir(root, { recursive: true })
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', source])
  const service = new LibraryService()
  let backup = ''
  try {
    const staging = path.join(workspace, 'Good')
    await prepareManagedLibrary(staging, null)
    await service.open(staging)
    await service.importAudio([source])
    backup = (await service.createBackup(backups))!.path
  } finally {
    service.close()
  }
  await writeFile(
    path.join(root, 'library.sqlite'),
    'broken database to retain',
  )
  await writeFile(
    path.join(profile, 'preferences.json'),
    JSON.stringify({
      libraryRoot: root,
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
    await expect(page.getByRole('alert')).toContainText(
      'アプリの保存先を準備できませんでした',
    )
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page
      .getByRole('button', { name: 'ライブラリ管理', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'バックアップ', exact: true })
      .click()
    const panel = page.getByRole('dialog', {
      name: 'バックアップと復元',
      exact: true,
    })
    await expect(
      panel.getByRole('button', { name: 'バックアップを作成', exact: true }),
    ).toBeDisabled()
    await chooseDirectory(app, null)
    await panel
      .getByRole('button', { name: 'バックアップから復元', exact: true })
      .click()
    await expect(
      panel.getByRole('button', { name: 'バックアップから復元', exact: true }),
    ).toBeEnabled()
    await chooseDirectory(app, backup)
    await panel
      .getByRole('button', { name: 'バックアップから復元', exact: true })
      .click()
    const manifest = JSON.parse(
      await readFile(path.join(backup, BACKUP_MANIFEST), 'utf8'),
    )
    const audio = manifest.files.find((file: { path: string }) =>
      file.path.endsWith('.wav'),
    )
    const file = path.join(backup, audio.path)
    const original = await readFile(file)
    const changed = Buffer.from(original)
    changed[44] ^= 1
    await writeFile(file, changed)
    await panel
      .getByRole('button', { name: 'この内容で復元', exact: true })
      .click()
    await expect(panel.getByRole('alert')).toContainText('変更・破損')
    expect(await readFile(path.join(root, 'library.sqlite'), 'utf8')).toBe(
      'broken database to retain',
    )
    await writeFile(file, original)
    await panel
      .getByRole('button', { name: 'この内容で復元', exact: true })
      .click()
    await expect(panel.locator('.import-summary')).toContainText(
      'バックアップから復元しました',
    )
    const recovery = (
      await panel.locator('.backup-location .backup-path').innerText()
    ).trim()
    expect(await readFile(path.join(recovery, 'library.sqlite'), 'utf8')).toBe(
      'broken database to retain',
    )
    await panel.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

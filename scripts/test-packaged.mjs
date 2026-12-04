/* global window */
import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

// Always use a disposable profile, never the installed user's music library.
const workspace = await mkdtemp(path.join(tmpdir(), 'dance-packaged-'))
const profile = path.join(workspace, 'profile')
const fixtures = path.join(workspace, 'audio')
const manifest = JSON.parse(await readFile('package.json', 'utf8'))
const binary = path.resolve(
  'release',
  process.arch === 'arm64' ? 'mac-arm64' : 'mac',
  'Dance Music Library.app/Contents/MacOS/Dance Music Library',
)
let app
try {
  execFileSync(process.execPath, ['scripts/create-fixtures.mjs', fixtures])
  const launch = () =>
    electron.launch({
      executablePath: binary,
      args: [`--user-data-dir=${profile}`],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
      },
    })
  app = await launch()
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await expect(
    page.getByRole('button', { name: '音源を追加', exact: true }),
  ).toBeEnabled()
  const info = await page.evaluate(() => window.libraryApi.getUpdateInfo())
  expect(info.currentVersion).toBe(manifest.version)
  expect(info.packaged).toBe(true)
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(
    await realpath(profile),
  )
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    })
  }, fixtures)
  await page.getByRole('button', { name: '音源を追加', exact: true }).click()
  const confirm = page.getByRole('dialog', {
    name: '音源を取り込む',
    exact: true,
  })
  await confirm.getByRole('button', { name: '取り込む', exact: true }).click()
  await expect(confirm).not.toBeVisible()
  await expect(page.locator('.main-content')).toHaveAttribute(
    'aria-busy',
    'false',
  )
  const snapshot = await page.evaluate(() => window.libraryApi.rescan())
  expect(snapshot.albums.length).toBeGreaterThan(0)
  expect(snapshot.albums[0].tracks.length).toBeGreaterThan(0)
  const albumId = snapshot.albums[0].id
  // Importing a cover also verifies sharp and its native libraries inside ASAR.
  const bytes = Array.from(await readFile('public/assets/app-icon-512.png'))
  const cover = await page.evaluate(
    ({ albumId, bytes }) =>
      window.libraryApi.importCover(albumId, new Uint8Array(bytes).buffer),
    { albumId, bytes },
  )
  expect(
    cover.albums.find((album) => album.id === albumId)?.coverPath,
  ).toBeTruthy()
  await page.getByRole('button', { name: 'アプリのバージョン・更新' }).click()
  await expect(
    page.getByRole('dialog', { name: 'アプリの更新', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(`バージョン ${manifest.version}`, { exact: true }),
  ).toBeVisible()
  expect(errors).toEqual([])
  await app.close()
  app = await launch()
  const reopened = await app.firstWindow()
  await expect(
    reopened.getByRole('button', { name: '音源を追加', exact: true }),
  ).toBeEnabled()
  const restored = await reopened.evaluate(() => window.libraryApi.rescan())
  expect(restored.albums.map((album) => album.title)).toEqual(
    snapshot.albums.map((album) => album.title),
  )
  expect(
    (
      await reopened.evaluate(() =>
        window.libraryApi.getHistory({ query: '', category: 'all' }),
      )
    ).error,
  ).toBeFalsy()
  console.log(
    `Packaged v${info.currentVersion} (${info.architecture}): launch, SQLite, import, sharp, update UI and restart persistence passed.`,
  )
} finally {
  await app?.close()
  await rm(workspace, { recursive: true, force: true })
}

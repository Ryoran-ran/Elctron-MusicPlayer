import {
  test,
  expect,
  _electron as electron,
  type Page,
  type Locator,
} from '@playwright/test'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
const require = createRequire(import.meta.url)

async function dropFiles(
  page: Page,
  zone: Locator,
  files: string[],
  preview = false,
) {
  await zone.scrollIntoViewIfNeeded()
  const rect = (await zone.boundingBox())!
  const viewport = page.viewportSize() ?? { width: 1280, height: 860 }
  const x = Math.min(rect.x + rect.width / 2, viewport.width - 20)
  const y = Math.min(rect.y + 30, viewport.height - 100)
  const client = await page.context().newCDPSession(page)
  const data = { items: [], files, dragOperationsMask: 1 }
  try {
    await client.send('Input.dispatchDragEvent', {
      type: 'dragEnter',
      x,
      y,
      data,
    })
    await client.send('Input.dispatchDragEvent', {
      type: 'dragOver',
      x,
      y,
      data,
    })
    if (preview) {
      await expect(zone.locator('.audio-drop-message')).toBeVisible()
      await page.screenshot({ path: 'test-results/audio-drop-preview.png' })
    }
    await client.send('Input.dispatchDragEvent', { type: 'drop', x, y, data })
  } finally {
    await client.detach()
  }
}

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-drop-e2e-'))
  const source = path.join(root, 'source')
  const profile = path.join(root, 'profile')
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
  const app = await launch()
  const page = await app.firstWindow()
  await expect(
    page.getByRole('heading', { name: 'CD棚を、ここから。' }),
  ).toBeVisible()
  return { root, source, app, page, launch }
}

test('native file/folder drops name albums, add tracks to the chosen album, skip repeats and persist', async () => {
  const context = await setup()
  let app = context.app
  try {
    let page = context.page
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const first = path.join(
      context.source,
      '01 Waltz Practice',
      '01 Original tone.wav',
    )
    const original = await readFile(first)
    await dropFiles(
      page,
      page.getByRole('region', { name: '新しいアルバムとして取り込む' }),
      [first],
      true,
    )
    let dialog = page.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    await expect(
      dialog.getByRole('textbox', { name: 'アルバム名', exact: true }),
    ).toHaveValue('01 Original tone')
    await expect(page.locator('.album-card')).toHaveCount(0)
    await dialog
      .getByRole('textbox', { name: 'アルバム名', exact: true })
      .fill('デモの音源')
    await page.screenshot({ path: 'test-results/audio-import-name.png' })
    await dialog.getByRole('button', { name: '取り込む', exact: true }).click()
    await page.getByRole('button', { name: 'デモの音源', exact: true }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(1)
    const additional = path.join(
      context.source,
      '01 Waltz Practice',
      '02 Short tone.wav',
    )
    const tracks = page.getByRole('region', {
      name: 'このアルバムに音源を追加',
    })
    await dropFiles(page, tracks, [additional])
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await expect(
      page.getByRole('heading', { name: 'デモの音源', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await dropFiles(page, tracks, [additional])
    await expect(
      page.getByRole('region', { name: '通知', exact: true }),
    ).toContainText('1曲は取り込み済み')
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await page.getByRole('button', { name: 'CD棚に戻る' }).click()
    await dropFiles(
      page,
      page.getByRole('region', { name: '新しいアルバムとして取り込む' }),
      [path.join(context.source, 'Latin')],
    )
    dialog = page.getByRole('dialog', { name: '音源を取り込む', exact: true })
    await expect(
      dialog.getByRole('textbox', { name: 'アルバム名', exact: true }),
    ).toHaveValue('02 Rumba Practice')
    await dialog.getByRole('button', { name: '取り込む', exact: true }).click()
    await expect(page.locator('.album-card')).toHaveCount(2)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(errors).toEqual([])
    expect(await readFile(first)).toEqual(original)
    await app.close()
    app = await context.launch()
    page = await app.firstWindow()
    await expect(page.locator('.album-card')).toHaveCount(2)
    await page.getByRole('button', { name: 'デモの音源', exact: true }).click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
  } finally {
    await app.close()
    await rm(context.root, { recursive: true, force: true })
  }
})

test('import dialog cancellation, native picker naming, invalid drops and cover isolation leave existing audio intact', async () => {
  const { root, source, app, page } = await setup()
  try {
    const files = [
      path.join(source, '01 Waltz Practice', '02 Short tone.wav'),
      path.join(source, '01 Waltz Practice', '01 Original tone.wav'),
    ]
    await dropFiles(
      page,
      page.getByRole('region', { name: '新しいアルバムとして取り込む' }),
      files,
    )
    let dialog = page.getByRole('dialog', {
      name: '音源を取り込む',
      exact: true,
    })
    const name = dialog.getByRole('textbox', {
      name: 'アルバム名',
      exact: true,
    })
    await expect(name).toHaveValue('01 Original tone')
    await name.fill('  ')
    await expect(
      dialog.getByRole('button', { name: '取り込む', exact: true }),
    ).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(
      (await page.evaluate(() => window.libraryApi.initialize())).library!
        .albums,
    ).toHaveLength(0)
    const invalid = path.join(root, 'notes.txt')
    await writeFile(invalid, 'keep')
    await dropFiles(
      page,
      page.getByRole('region', { name: '新しいアルバムとして取り込む' }),
      [invalid],
    )
    await expect(page.getByRole('alert')).toContainText('MP3・WAV・M4A')
    await app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths,
      })) as typeof dialog.showOpenDialog
    }, files)
    await page.getByRole('button', { name: '音源を追加', exact: true }).click()
    dialog = page.getByRole('dialog', { name: '音源を取り込む', exact: true })
    await expect(
      dialog.getByRole('textbox', { name: 'アルバム名', exact: true }),
    ).toHaveValue('01 Original tone')
    await dialog.getByRole('button', { name: '取り込む', exact: true }).click()
    await page
      .getByRole('button', { name: '01 Original tone', exact: true })
      .click()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    // Native audio files dropped on the cover must not be imported as audio.
    await dropFiles(page, page.locator('.cover-drop'), [files[0]])
    await expect(
      page
        .getByRole('region', { name: '通知', exact: true })
        .getByRole('status')
        .filter({ hasText: '画像を1枚' }),
    ).toBeVisible()
    await expect(page.locator('.track-table tbody tr')).toHaveCount(2)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await readFile(invalid, 'utf8')).toBe('keep')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { version } = require('../../package.json') as { version: string }

test('update dialog shows version, handles unavailable releases and retries after errors', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'dance-update-ui-'))
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    const page = await app.firstWindow()
    await expect(
      page.getByRole('button', { name: 'アプリのバージョン・更新' }),
    ).toBeEnabled()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('updates:check')
      ipcMain.handle('updates:check', () => ({
        status: 'unpublished',
        latestVersion: null,
        notes: '',
        publishedAt: null,
      }))
    })
    await page.getByRole('button', { name: 'アプリのバージョン・更新' }).click()
    const panel = page.getByRole('dialog', {
      name: 'アプリの更新',
      exact: true,
    })
    await expect(
      panel.getByText(`バージョン ${version}`, { exact: true }),
    ).toBeVisible()
    await panel.getByRole('button', { name: '更新を確認', exact: true }).click()
    await expect(panel.getByRole('status')).toContainText(
      'まだ公開されていません',
    )
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('updates:check')
      ipcMain.handle('updates:check', () => {
        throw new Error('接続できません。もう一度お試しください。')
      })
    })
    await panel.getByRole('button', { name: '更新を確認', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('接続できません')
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('updates:check')
      ipcMain.handle('updates:check', () => ({
        status: 'available',
        latestVersion: '0.2.0',
        notes: '<script>alert("safe")</script>\n曲の再生を改善しました。',
        publishedAt: null,
      }))
    })
    await panel.getByRole('button', { name: '更新を確認', exact: true }).click()
    await expect(panel.getByRole('alert')).not.toBeVisible()
    await expect(panel.getByRole('status')).toContainText('0.2.0')
    await expect(
      panel.getByText('<script>alert("safe")</script>', { exact: false }),
    ).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'ダウンロードページを開く' }),
    ).toBeVisible()
    await page.setViewportSize({ width: 920, height: 640 })
    await expect(
      panel.getByRole('button', { name: '更新を確認', exact: true }),
    ).toBeInViewport()
    await page.screenshot({ path: 'test-results/update-dialog.png' })
    await page.keyboard.press('Escape')
    await expect(panel).not.toBeVisible()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  }
})

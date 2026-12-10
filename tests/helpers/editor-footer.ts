import { expect, type Locator } from '@playwright/test'

export async function expectFixedEditorFooter(dialog: Locator) {
  const fields = dialog.locator('.editor-form-fields')
  const footer = dialog.locator('.editor-save-footer')
  const save = footer.getByRole('button', { name: '保存する', exact: true })
  const cancel = footer.getByRole('button', { name: 'キャンセル', exact: true })
  await fields.evaluate((element) => element.scrollTo(0, 0))
  await expect(save).toBeInViewport({ ratio: 1 })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  const before = (await footer.boundingBox())!

  await fields.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect
    .poll(() => fields.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0)
  await expect(save).toBeInViewport({ ratio: 1 })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  const after = (await footer.boundingBox())!
  expect(after.y).toBeCloseTo(before.y, 0)
  expect(after.height).toBeCloseTo(before.height, 0)
  await fields.evaluate((element) => element.scrollTo(0, 0))
}

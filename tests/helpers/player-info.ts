import type { Page } from '@playwright/test'

export async function openNativePlayerInfo(page: Page) {
  const trigger = page.getByRole('button', {
    name: '再生詳細を開く',
    exact: true,
  })
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await trigger.click()
  return page.getByRole('complementary', { name: '曲の情報', exact: true })
}

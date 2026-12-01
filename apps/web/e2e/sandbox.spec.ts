import { expect, test } from '@playwright/test'

test('the sandbox loads', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'TraceGate' })).toBeVisible()
})

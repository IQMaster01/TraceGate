import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

function traceLine(requestId: string, content = 'Read the invoice.') {
  return JSON.stringify({
    schemaVersion: '1.0', requestId, caseId: 'local-invoice', provider: 'openai', model: 'gpt-4.1-mini',
    tools: [], messages: [{ role: 'user', content }], inputTokens: 20, outputTokens: 5,
  })
}

function upload(page: Page, side: 'Baseline' | 'Candidate', name: string, buffer: Buffer) {
  return page.getByLabel(`${side} JSONL`, { exact: true }).setInputFiles({ name, mimeType: 'application/jsonl', buffer })
}

test('the sandbox loads', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'TraceGate' })).toBeVisible()
})

test('incident 1 highlights the break and Preview Fix recovers cache and lowers spend', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Healthy Baseline/ }).click()
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  await page.getByRole('button', { name: /Broken Cache Prefix/ }).click()
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  await expect(page.getByText('+184% matched-case spend')).toBeVisible()
  await expect(page.getByTestId('cache-rate')).toHaveText('88.6% → 0.0%')
  await expect(page.getByTestId('matched-prefix')).toContainText('Current time:')
  await expect(page.getByTestId('divergence')).toHaveText('3')
  await expect(page.getByTestId('divergence-location')).toContainText(/candidate line 2, character \d+/)
  await expect(page.getByTestId('cache-breakpoint')).toHaveText('No aligned prefix is eligible for reuse.')
  for (const volume of [1_000, 10_000, 100_000]) {
    await expect(page.getByTestId(`volume-${volume}`)).toContainText(/\$.*₹/)
  }
  await page.getByRole('checkbox', { name: /Move dynamic timestamp/ }).check()
  await expect(page.getByTestId('preview-cache-rate')).toHaveText('0.0% → 75.0%')
  await expect(page.getByTestId('cache-breakpoint')).toContainText('224 reusable tokens')
  await expect(page.getByTestId('aligned-marker')).toBeAttached()
  await expect(page.getByTestId('preview-average')).toContainText(/\$0\.000118.*→.*\$0\.000054/)
  await expect(page.getByTestId('preview-savings')).toContainText(/\$0\.63.*₹53\.95/)
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
})

test('the other presets surface tool-order, retry, and schema findings', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Tool JSON Key-Order Drift/ }).click()
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  await expect(page.getByText('Key-order drift broke cache despite identical semantics.', { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Stabilize tool JSON key order' }).check()
  await expect(page.getByTestId('preview-cache-rate')).toHaveText('32.9% → 65.9%')
  await expect(page.getByTestId('divergence')).toHaveCount(0)
  await page.getByRole('button', { name: /Silent Tool-Call Retry Storm/ }).click()
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  const retry = page.getByRole('region', { name: 'Retry-loop trace' })
  await expect(retry.getByRole('row')).toHaveCount(8)
  await expect(retry.getByRole('cell', { name: 'Retry', exact: true })).toHaveCount(6)
  await expect(retry.getByText('Retries 4 / 3 limit', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: /Model Upgrade JSON Schema Drift/ }).click()
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  await expect(page.getByRole('region', { name: 'Diagnostics' }).getByText(/\/totalMinor/)).toBeVisible()
  await expect(page.getByText(/uses: \.\/\.github\/actions\/tracegate-gate/)).toContainText('schema: fixtures/schemas/invoice.schema.json')
})

test('the live editor suppresses invalid estimates and recovers on a valid edit', async ({ page }) => {
  await page.goto('/')
  await page.getByText('Edit candidate prompt').click()
  const editor = page.getByLabel('Candidate messages JSON')
  await editor.fill('[{"role":"system","role":"user"}]')
  await expect(page.getByRole('alert')).toContainText(/duplicate/i)
  await expect(page.getByTestId('preview-cache-rate')).toHaveCount(0)
  await editor.fill('[{"role":"system","content":"A valid edit."}]')
  await expect(page.getByTestId('preview-cache-rate')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset preview' }).click()
  await expect(editor).toHaveValue(/Current time:/)
})

test('both CI snippets copy the active preset paths and flags', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await page.getByRole('button', { name: /Model Upgrade JSON Schema Drift/ }).click()
  await page.getByRole('button', { name: 'Copy CLI command' }).click()
  const cli = await page.evaluate(() => navigator.clipboard.readText())
  expect(cli).toBe('npm exec -- tracegate check fixtures/04-schema-drift-baseline.jsonl fixtures/04-schema-drift-candidate.jsonl --preset compact --schema fixtures/schemas/invoice.schema.json')
  await page.getByRole('button', { name: 'Copy GitHub Action' }).click()
  const yaml = await page.evaluate(() => navigator.clipboard.readText())
  expect(yaml).toContain('uses: ./.github/actions/tracegate-gate')
  expect(yaml).toContain('candidate: fixtures/04-schema-drift-candidate.jsonl')
  expect(yaml).toContain('schema: fixtures/schemas/invoice.schema.json')
})

test('uploads use physical line diagnostics, escape trace text, and clear on reload', async ({ page }) => {
  await page.goto('/')
  const marker = '<img src="https://collector.invalid/trace" onerror="alert(1)">'
  await upload(page, 'Baseline', 'baseline.jsonl', Buffer.from(traceLine('base', marker)))
  const candidate = Buffer.concat([Buffer.from('\uFEFF{broken}\r\n'), Buffer.from([0xff, 0x0a]), Buffer.from(traceLine('candidate', marker))])
  const transfer = await page.evaluateHandle(({ bytes }) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], 'candidate.jsonl', { type: 'application/jsonl' }))
    return transfer
  }, { bytes: [...candidate] })
  await page.getByText('Candidate JSONL', { exact: true }).dispatchEvent('drop', { dataTransfer: transfer })
  await transfer.dispose()
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  await expect(page.getByText('Candidate line 1', { exact: false })).toBeVisible()
  await expect(page.getByText('Candidate line 2', { exact: true })).toBeVisible()
  await expect(page.getByText('Malformed UTF-8 on this line')).toBeVisible()
  await expect(page.getByLabel('Serialized candidate prompt')).toContainText('<img src=')
  await expect(page.locator('img')).toHaveCount(0)
  await expect(page.getByText('Select a monthly request volume to see projected spend.')).toBeVisible()
  await page.getByRole('button', { name: '10k', exact: true }).click()
  await expect(page.getByTestId('volume-10000')).toContainText(/\$.*₹/)
  await page.reload()
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  await expect(page.getByText('candidate.jsonl', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Malformed UTF-8 on this line')).toHaveCount(0)
})

test('files at both upload limits work and files above them are rejected', async ({ page }) => {
  await page.goto('/')
  await upload(page, 'Baseline', 'baseline.jsonl', Buffer.from(traceLine('base')))
  const record = traceLine('candidate') + '\n'
  const maxBytes = 5 * 1024 * 1024
  await upload(page, 'Candidate', 'exact-size.jsonl', Buffer.from(record.padEnd(maxBytes, ' ')))
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  await upload(page, 'Candidate', 'oversized.jsonl', Buffer.alloc(maxBytes + 1))
  await expect(page.getByRole('alert')).toHaveText('File exceeds the 5 MiB limit.')
  await expect(page.getByText('exact-size.jsonl')).toBeVisible()
  await upload(page, 'Candidate', 'exact-lines.jsonl', Buffer.from(record + '\n'.repeat(24_999)))
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  await upload(page, 'Candidate', 'too-many-lines.jsonl', Buffer.from('{broken}\n' + '\n'.repeat(25_000)))
  await expect(page.getByRole('status')).toHaveText('INVALID INPUT')
  await expect(page.getByText('Trace physical line limit exceeded')).toBeVisible()
  await expect(page.getByText('Candidate line 1')).toHaveCount(0)
})

test('production replays, edits and uploads make no requests or persistent writes', async ({ page, context, baseURL }) => {
  const requests: string[] = []
  await context.route('**/*', async route => {
    const url = route.request().url()
    requests.push(url)
    if (new URL(url).origin === new URL(baseURL!).origin) await route.continue()
    else await route.abort()
  })
  const sockets: string[] = []
  page.on('websocket', socket => sockets.push(socket.url()))
  await page.goto('/')
  await expect(page.getByRole('status')).toHaveText('GATE FAILED')
  expect(requests.every(url => new URL(url).origin === new URL(baseURL!).origin)).toBeTruthy()
  requests.length = 0
  await page.getByRole('checkbox', { name: /Move dynamic timestamp/ }).check()
  await expect(page.getByTestId('preview-savings')).toBeVisible()
  const marker = '<img src="https://collector.invalid/secret-trace">'
  await upload(page, 'Baseline', 'private-baseline.jsonl', Buffer.from(traceLine('base', marker)))
  await upload(page, 'Candidate', 'private-candidate.jsonl', Buffer.from(traceLine('candidate', marker)))
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  await page.getByText('Edit candidate prompt').click()
  await page.getByLabel('Candidate messages JSON').fill('[{"role":"user","content":"private edit"}]')
  await expect(page.getByTestId('preview-cache-rate')).toBeVisible()
  expect(requests).toEqual([])
  expect(sockets).toEqual([])
  expect(await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    databases: await indexedDB.databases(),
    caches: await caches.keys(),
    workers: await navigator.serviceWorker.getRegistrations(),
    cookies: document.cookie,
  }))).toEqual({ local: 0, session: 0, databases: [], caches: [], workers: [], cookies: '' })
})

test('custom uploads explain incomplete usage and unavailable pricing', async ({ page }) => {
  await page.goto('/')
  const complete = traceLine('baseline')
  const missing = JSON.stringify({ ...JSON.parse(complete) as object, requestId: 'missing',
    inputTokens: undefined, outputTokens: undefined })
  const unpriced = JSON.stringify({ ...JSON.parse(complete) as object, requestId: 'unpriced',
    caseId: 'new-case', model: 'unpriced-model' })
  await upload(page, 'Baseline', 'baseline.jsonl', Buffer.from(complete))
  await upload(page, 'Candidate', 'candidate.jsonl', Buffer.from(missing + '\n' + unpriced))
  await expect(page.getByRole('status')).toHaveText('GATE PASSED')
  const diagnostics = page.getByRole('region', { name: 'Diagnostics' })
  const missingOutput = diagnostics.getByRole('listitem').filter({ hasText: 'Output token estimate is zero' })
  const missingPrice = diagnostics.getByRole('listitem').filter({ hasText: 'No offline price exists' })
  await expect(missingOutput).toContainText('Candidate line 1')
  await expect(missingPrice).toContainText('Candidate line 2')
  await expect(diagnostics.getByText('2 replay and pricing warnings', { exact: false })).toBeVisible()
})

test('the top bar and gate verdict fit narrow and breakpoint-adjacent widths', async ({ page }) => {
  await page.goto('/')
  for (const width of [280, 320, 390, 513, 769]) {
    await page.setViewportSize({ width, height: 800 })
    for (const [name, verdict] of [[/Broken Cache Prefix/, 'GATE FAILED'], [/Healthy Baseline/, 'GATE PASSED']] as const) {
      await page.getByRole('button', { name }).click()
      const status = page.getByRole('status')
      await expect(status).toHaveText(verdict)
      const overflow = await status.evaluate(badge => {
        const card = badge.parentElement!
        const topbar = document.querySelector('.topbar-content')!
        const viewport = document.documentElement
        return {
          header: topbar.scrollWidth > topbar.clientWidth,
          page: viewport.scrollWidth > viewport.clientWidth,
          verdict: card.scrollWidth > card.clientWidth || badge.scrollWidth > badge.clientWidth,
        }
      })
      expect.soft(overflow, width + ' px ' + verdict).toEqual({ header: false, page: false, verdict: false })
    }
  }
})

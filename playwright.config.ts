import { defineConfig } from '@playwright/test'

const url = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './apps/web/e2e',
  use: { baseURL: url },
  webServer: {
    command: 'npm run build --workspace @tracegate/web && npm run preview --workspace @tracegate/web -- --host 127.0.0.1 --port 4173 --strictPort',
    url,
  },
})

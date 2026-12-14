import { defineConfig } from '@playwright/test'

// End-to-end tests drive the built Electron app (run `npm run build` first,
// or use `npm run test:e2e`, which builds). Each test launches its own app
// instance with an isolated HOME, so tests run one at a time.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  outputDir: 'test-results'
})

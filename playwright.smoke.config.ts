import { defineConfig } from '@playwright/test'
// Smoke test of the packaged executable. See tests/smoke/packaged.spec.ts.
export default defineConfig({ testDir: './tests/smoke', timeout: 90_000, workers: 1, reporter: 'list' })

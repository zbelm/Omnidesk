import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: './tests/live-native', timeout: 120_000, workers: 1, reporter: 'list' })

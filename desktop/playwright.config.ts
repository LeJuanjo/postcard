import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: 'tests', testMatch: '*.e2e.ts', timeout: 90_000, workers: 1, reporter: 'list', use: { actionTimeout: 8000 }, expect: { timeout: 15_000 } })

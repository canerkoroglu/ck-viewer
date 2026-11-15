import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** End-to-end suite (`pnpm test:e2e`): drives the BUILT app (`out/`), one Electron instance, steps in file order. */
const app = resolve(import.meta.dirname, '../..')

export default defineConfig({
  root: app,
  resolve: { alias: { '@shared': resolve(app, 'src/shared') } },
  test: {
    include: ['tests/e2e/**/*.e2e.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000
  }
})

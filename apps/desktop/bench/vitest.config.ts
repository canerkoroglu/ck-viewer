import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** `pnpm bench`: synthetic-catalog benchmarks (not part of `pnpm test`). */
export default defineConfig({
  root: resolve(import.meta.dirname, '..'),
  resolve: { alias: { '@shared': resolve(import.meta.dirname, '../src/shared') } },
  // The default reporter prints the report (stdout of the passing case) also when not attached to a TTY.
  test: { include: ['bench/**/*.bench.ts'], environment: 'node', reporters: ['default'], testTimeout: 30 * 60_000, hookTimeout: 30 * 60_000 }
})

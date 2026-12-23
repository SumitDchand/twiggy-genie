import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'node',
    include: ['tests/**/*.{test,spec}.ts'],
    // The S2 database suite uses node:test via test:checkout-db.
    exclude: ['tests/**/*.node.test.ts', 'tests/domain/checkoutPostgres.pg.test.ts', 'tests/e2e/**', 'tests/mcp/proxy/**'],
  },
})

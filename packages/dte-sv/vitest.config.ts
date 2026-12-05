import { userInfo } from 'node:os'
import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// The adapter inside Tala, in workerd with a database. The documents' own tests (against
// Hacienda's schemas) run in Node: see vitest.unit.config.ts.

// Miniflare's Hyperdrive needs credentials in the URL; trust-auth local installs get the OS
// user and a placeholder password.
const databaseUrl = (() => {
  const url = new URL(process.env.TALA_TEST_DATABASE_URL ?? 'postgresql://localhost:5432/tala_test')
  if (!url.username) url.username = userInfo().username
  if (!url.password) url.password = 'unused'
  return url.toString()
})()

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './test/wrangler.jsonc' },
      miniflare: { hyperdrives: { HYPERDRIVE: databaseUrl } },
    }),
  ],
  test: {
    include: ['test/worker/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 60_000,
    fileParallelism: false,
  },
})

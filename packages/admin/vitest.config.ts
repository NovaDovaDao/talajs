import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// A fresh object per project: Vitest names the instances in place.
const browser = () => ({
  enabled: true,
  provider: playwright(),
  headless: true,
  instances: [{ browser: 'chromium' as const }],
})

export default defineConfig({
  resolve: {
    alias: { '@': resolve(import.meta.dirname, './src') },
    conditions: ['@talajs/source'],
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'node', include: ['src/**/*.test.ts', 'serve/**/*.test.ts'] },
      },
      // The <tala-shop> widget (Preact) as a custom element in Chromium.
      {
        extends: true,
        oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
        // Pre-bundled up front: found mid-run on a cold cache (CI), Vite reloads the page and
        // the test file fails to load.
        optimizeDeps: {
          include: ['preact', 'preact/hooks', 'preact/jsx-runtime', 'preact/jsx-dev-runtime'],
        },
        test: { name: 'shop', include: ['src/shop/**/*.test.tsx'], browser: browser() },
      },
      // The checkout and order status pages (React) in Chromium.
      {
        extends: true,
        plugins: [react()],
        test: { name: 'checkout', include: ['src/checkout/**/*.test.tsx'], browser: browser() },
      },
    ],
  },
})

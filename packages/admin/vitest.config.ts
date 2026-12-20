import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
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

/**
 * Visual snapshots (the visual.test.tsx files) compare against Linux renders, CI's. They run on
 * Linux once those references are committed (`pnpm test:visual --update` makes them in Docker),
 * or anywhere with TALA_VISUAL=1 (against that system's own renders, which aren't committed).
 */
const visual =
  process.env.TALA_VISUAL === '1' ||
  (process.platform === 'linux' &&
    existsSync(
      resolve(
        import.meta.dirname,
        'src/shop/__screenshots__/visual.test.tsx/default-menu-chromium-linux.png',
      ),
    ))

export default defineConfig({
  resolve: {
    alias: { '@': resolve(import.meta.dirname, './src') },
    conditions: ['@talajs/source'],
  },
  test: {
    provide: { visual },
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
        plugins: [react(), tailwindcss()],
        test: { name: 'checkout', include: ['src/checkout/**/*.test.tsx'], browser: browser() },
      },
    ],
  },
})

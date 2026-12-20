import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// Component tests in a real browser (Chromium), with the real styles: layout matters here
// (the total must be on screen at phone and tablet sizes).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { conditions: ['@talajs/source'] },
  test: {
    include: ['test/**/*.test.tsx'],
    setupFiles: ['test/setup.ts'],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: 'chromium' }],
    },
  },
})

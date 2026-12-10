import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'

/**
 * Dev ports, for running next to other local servers: `TALA_ADMIN_PORT` (default 5173) and
 * `TALA_API_PORT`, where `wrangler dev` in examples/worker listens (default 8787).
 */
const adminPort = Number(process.env.TALA_ADMIN_PORT ?? 5173)
const apiPort = Number(process.env.TALA_API_PORT ?? 8787)

export default defineConfig({
  // Relative asset URLs: the same build works under any path. `index.html` carries a
  // `<base href="/">` that `serveAdmin` rewrites to the mount path.
  base: './',
  plugins: [react(), tailwindcss()],
  // Screens are lazy-loaded; the entry chunk (React, router, Radix, zod) is ~150 kB gzipped.
  build: { chunkSizeWarningLimit: 700 },
  resolve: {
    alias: { '@': resolve(import.meta.dirname, './src') },
    // Use workspace sources (not dist) for @talajs/contracts during development.
    conditions: ['@talajs/source', ...defaultClientConditions],
  },
  server: {
    // `pnpm dev` here and `wrangler dev` in examples/worker: API calls go to the worker.
    // `^/tala/`, not `/tala`: the prefix would also catch `/tala-admin.json`.
    // 127.0.0.1, not localhost: another server on ::1 would answer instead.
    host: '127.0.0.1',
    port: adminPort,
    strictPort: true,
    proxy: { '^/tala/': `http://127.0.0.1:${apiPort}` },
  },
})

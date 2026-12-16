import { resolve } from 'node:path'
import { defaultClientConditions, defineConfig } from 'vite'

/**
 * The `<tala-shop>` storefront widget: one ES module, `dist/shop/shop.js`, with its styles
 * inlined. Preact, so it stays small on the café's website. Built after the admin, into the same
 * `dist` (served by `serveShop`).
 */
export default defineConfig({
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  // The admin's public files are already in dist.
  publicDir: false,
  resolve: { conditions: ['@talajs/source', ...defaultClientConditions] },
  build: {
    outDir: 'dist/shop',
    emptyOutDir: true,
    target: 'es2022',
    lib: {
      entry: resolve(import.meta.dirname, 'src/shop/element.tsx'),
      formats: ['es'],
      fileName: () => 'shop.js',
    },
  },
})

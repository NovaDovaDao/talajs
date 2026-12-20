import { describe, expect, it } from 'vitest'
import { serveAdmin, serveCheckout, serveShop } from './index'

const files: Record<string, [string, string]> = {
  '/index.html': [
    '<html><head><base href="/" /></head><body></body></html>',
    'text/html; charset=utf-8',
  ],
  '/checkout.html': [
    '<html><head><base href="/" /><meta name="tala-api-base" content="/tala" /></head></html>',
    'text/html; charset=utf-8',
  ],
  '/assets/app.js': ['console.log(1)', 'text/javascript'],
  '/shop/shop.js': ['customElements.define()', 'application/javascript'],
}
const assets = {
  async fetch(req: Request) {
    const path = new URL(req.url).pathname
    const file = files[path === '/' ? '/index.html' : path]
    return file
      ? new Response(file[0], { headers: { 'content-type': file[1] } })
      : new Response('Not found', { status: 404 })
  },
}
const handler = serveAdmin({
  basePath: '/admin/',
  assets: () => assets,
  config: () => ({ apiBase: '/tala', auth: { mode: 'access' } }),
})
const get = (path: string) => handler(new Request(`https://cafe.test${path}`), {})

describe('serveAdmin', () => {
  it('serves the shell with the base path rewritten, for any in-app route', async () => {
    for (const path of ['/admin/', '/admin/t/1/orders/2']) {
      const res = await get(path)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<base href="/admin/" />')
      expect(res.headers.get('cache-control')).toBe('no-cache')
    }
  })

  it('serves assets as they are and 404s missing files', async () => {
    expect(await (await get('/admin/assets/app.js')).text()).toBe('console.log(1)')
    expect((await get('/admin/assets/missing.js')).status).toBe(404)
  })

  it('serves runtime config, redirects the bare path and ignores other paths', async () => {
    const config = await get('/admin/tala-admin.json')
    expect(await config.json()).toEqual({ apiBase: '/tala', auth: { mode: 'access' } })
    expect(config.headers.get('cache-control')).toBe('no-store')
    const redirect = await get('/admin')
    expect(redirect.status).toBe(308)
    expect(redirect.headers.get('location')).toBe('https://cafe.test/admin/')
    expect((await get('/tala/v1/me')).status).toBe(404)
  })

  it('mounts at the root too', async () => {
    const root = serveAdmin({
      assets: () => assets,
      config: { apiBase: '/tala', auth: { mode: 'token' } },
    })
    const res = await root(new Request('https://cafe.test/orders'), {})
    expect(await res.text()).toContain('<base href="/" />')
  })
})

describe('serveCheckout', () => {
  const checkout = serveCheckout({ assets: () => assets, apiBase: '/tala' })
  const pay = (path: string) => checkout(new Request(`https://cafe.test${path}`), {})

  it('serves the checkout page, not the admin, for any token under the default /pay', async () => {
    for (const path of ['/pay/tok_123', '/pay/unknown-or-expired', '/pay/tok_123/']) {
      const res = await pay(path)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain('<base href="/pay/" />')
      expect(html).toContain('<meta name="tala-api-base" content="/tala" />')
      expect(html).not.toContain('<body></body>')
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
      expect(res.headers.get('cache-control')).toBe('no-store')
      const csp = res.headers.get('content-security-policy') ?? ''
      expect(csp).toContain("default-src 'none'")
      expect(csp).toContain("script-src 'self'")
      expect(csp).toContain("connect-src 'self'")
      expect(csp).toContain("frame-ancestors 'none'")
    }
  })

  it('loads language packs before the page, and allows their origins', async () => {
    const withPacks = serveCheckout({
      assets: () => assets,
      apiBase: '/tala',
      locales: ['/locales/es.js', 'https://cdn.example/tala/fr.js'],
    })
    const res = await withPacks(new Request('https://cafe.test/pay/tok_1'), {})
    const html = await res.text()
    expect(html).toContain(
      '<meta name="tala-api-base" content="/tala" /><script type="module" src="/locales/es.js"></script><script type="module" src="https://cdn.example/tala/fr.js"></script>',
    )
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("script-src 'self' https://cdn.example;")

    const insecure = serveCheckout({
      assets: () => assets,
      apiBase: '/tala',
      locales: ['http://cdn.example/es.js'],
    })
    await expect(insecure(new Request('https://cafe.test/pay/tok_1'), {})).rejects.toThrow(/https/)
  })

  it("loads the site's stylesheets, and allows their origins", async () => {
    const themed = serveCheckout({
      assets: () => assets,
      apiBase: '/tala',
      styles: () => ['/brand/tala.css', 'https://cdn.example/brand.css'],
    })
    const res = await themed(new Request('https://cafe.test/pay/tok_1'), {})
    const html = await res.text()
    expect(html).toContain(
      '<meta name="tala-api-base" content="/tala" /><link rel="stylesheet" href="/brand/tala.css" /><link rel="stylesheet" href="https://cdn.example/brand.css" />',
    )
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https://cdn.example;")
    expect(csp).toContain("script-src 'self';")

    const insecure = serveCheckout({
      assets: () => assets,
      apiBase: '/tala',
      styles: ['http://cdn.example/brand.css'],
    })
    await expect(insecure(new Request('https://cafe.test/pay/tok_1'), {})).rejects.toThrow(
      /stylesheets over https/,
    )
  })

  it('serves its assets and nothing else of the admin build', async () => {
    expect(await (await pay('/pay/assets/app.js')).text()).toBe('console.log(1)')
    expect((await pay('/pay/index.html')).status).toBe(404)
    expect((await pay('/pay/tala-admin.json')).status).toBe(404)
    expect((await pay('/admin/')).status).toBe(404)
  })

  it('uses a custom base path and an API on another origin', async () => {
    const custom = serveCheckout({
      basePath: '/gw/',
      assets: () => assets,
      apiBase: () => 'https://api.example.cafe/tala',
    })
    const res = await custom(new Request('https://pay.example.cafe/gw/tok_1'), {})
    const html = await res.text()
    expect(html).toContain('<base href="/gw/" />')
    expect(html).toContain('content="https://api.example.cafe/tala"')
    expect(res.headers.get('content-security-policy')).toContain(
      "connect-src 'self' https://api.example.cafe",
    )
    expect((await custom(new Request('https://pay.example.cafe/pay/tok_1'), {})).status).toBe(404)
  })

  it('answers ahead of an admin mounted at /', async () => {
    const admin = serveAdmin({
      assets: () => assets,
      config: { apiBase: '/tala', auth: { mode: 'access' } },
    })
    const route = (path: string) => {
      const req = new Request(`https://cafe.test${path}`)
      return path.startsWith('/pay/') ? checkout(req, {}) : admin(req, {})
    }
    expect(await (await route('/pay/tok_1')).text()).toContain('tala-api-base')
    expect(await (await route('/orders')).text()).toContain('<body></body>')
  })
})

describe('serveShop', () => {
  const shop = serveShop({ assets: () => assets })
  const at = (path: string, method = 'GET') =>
    shop(new Request(`https://cafe.test${path}`, { method }), {})

  it('serves the widget to any website, cached briefly', async () => {
    const res = await at('/shop/shop.js')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('customElements.define()')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    expect((await at('/shop/shop.js', 'OPTIONS')).status).toBe(204)
  })

  it('serves nothing else', async () => {
    expect((await at('/shop/../index.html')).status).toBe(404)
    expect((await at('/shop/assets/app.js')).status).toBe(404)
    expect((await at('/shop/')).status).toBe(404)
  })
})

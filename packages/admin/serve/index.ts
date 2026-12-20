/**
 * Serve the Tala admin from a Worker's static assets, under any path, with its runtime config
 * coming from the Worker (so one build fits every deployment).
 *
 *     // wrangler.jsonc: "assets": { "directory": "node_modules/@talajs/admin/dist",
 *     //                             "binding": "ADMIN", "run_worker_first": true }
 *     const admin = serveAdmin<Env>({
 *       basePath: '/admin',
 *       assets: (env) => env.ADMIN,
 *       config: () => ({ apiBase: '/tala', auth: { mode: 'access' } }),
 *     })
 *     app.all('/admin/*', (c) => admin(c.req.raw, c.env))
 *
 * Use `run_worker_first: true`, so the asset layer never answers paths outside `basePath`.
 */

/** Mirrors the admin's `tala-admin.json` schema. */
export interface AdminRuntimeConfig {
  /** Where the Tala API is mounted, relative to the admin or absolute. */
  apiBase: string
  auth:
    | { mode: 'access' }
    | { mode: 'oidc'; issuer: string; clientId: string; scope?: string; audience?: string }
    | { mode: 'token' }
    | {
        /** Built-in sign-in with @talajs/auth, on the same origin. */
        mode: 'better-auth'
        /** Where the auth handler is mounted. Default `<apiBase>/auth`. */
        baseURL?: string
        /** Match `createTalaAuth`'s `methods`. Default: magic link only. */
        methods?: { magicLink?: boolean; password?: boolean; google?: boolean }
      }
}

/** Structurally compatible with Cloudflare's `Fetcher` (the assets binding). */
export interface AssetsBinding {
  fetch(request: Request): Promise<Response>
}

export interface ServeAdminOptions<E> {
  /** Where the admin is mounted, e.g. `/admin` (default `/`). */
  basePath?: string
  assets: (env: E) => AssetsBinding
  config: AdminRuntimeConfig | ((env: E) => AdminRuntimeConfig)
}

const looksLikeFile = (path: string) => /\.[a-z0-9]+$/i.test(path)

/**
 * A file from the assets binding. The request is a fresh one with only what asset caching needs:
 * copying the incoming request also copies routing metadata that makes the binding answer 404.
 */
function fetchAsset(assets: AssetsBinding, request: Request, url: URL, path: string) {
  const forwarded = new Headers()
  for (const name of ['accept', 'accept-encoding', 'if-none-match', 'if-modified-since', 'range']) {
    const value = request.headers.get(name)
    if (value) forwarded.set(name, value)
  }
  const method = request.method === 'HEAD' ? 'HEAD' : 'GET'
  return assets.fetch(new Request(new URL(path, url.origin), { method, headers: forwarded }))
}

export function serveAdmin<E>(options: ServeAdminOptions<E>) {
  const base = `/${(options.basePath ?? '/').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/')

  return async (request: Request, env: E): Promise<Response> => {
    const url = new URL(request.url)
    if (url.pathname === base.slice(0, -1)) return Response.redirect(new URL(base, url).href, 308)
    if (!url.pathname.startsWith(base)) return new Response('Not found', { status: 404 })
    const rest = url.pathname.slice(base.length)

    if (rest === 'tala-admin.json') {
      const config = typeof options.config === 'function' ? options.config(env) : options.config
      return Response.json(config, { headers: { 'cache-control': 'no-store' } })
    }

    const assets = options.assets(env)
    let res = await fetchAsset(assets, request, url, `/${rest}`)
    // In-app routes (/admin/orders/123) get the app shell.
    if ((res.status === 404 || rest === '') && !looksLikeFile(rest)) {
      res = await fetchAsset(assets, request, url, '/index.html')
    }
    if (!(res.headers.get('content-type') ?? '').includes('text/html')) return res

    const html = (await res.text()).replace('<base href="/" />', `<base href="${base}" />`)
    const headers = new Headers(res.headers)
    headers.delete('content-length')
    headers.set('cache-control', 'no-cache')
    return new Response(html, { status: res.status === 404 ? 200 : res.status, headers })
  }
}

export interface ServeCheckoutOptions<E> {
  /**
   * Where the page is mounted (default `/pay`). Match `checkout.url` in `createTalaApp`, so the
   * links payments carry open it.
   */
  basePath?: string
  assets: (env: E) => AssetsBinding
  /** Where the Tala API is mounted: a path on this host (e.g. `/tala`) or a full URL. */
  apiBase: string | ((env: E) => string)
  /**
   * Language packs for the page (docs/design/shop-i18n.md): script URLs, a path on this host or a
   * full URL, each registering a pack. They load before the page, and their origins are allowed
   * in the Content Security Policy. The page picks the order's language, then `?lang=`, then the
   * browser's, then English.
   */
  locales?: readonly string[] | ((env: E) => readonly string[])
  /**
   * Stylesheets for the page: URLs, a path on this host or a full https URL. Set the same
   * `--tala-*` custom properties as on `<tala-shop>` (admin README, "Theming") on `:root`, and
   * the checkout and order pages match the shop. Their origins are allowed in the Content
   * Security Policy.
   */
  styles?: readonly string[] | ((env: E) => readonly string[])
}

/** URLs given to serveCheckout, resolved: https, or on the page's own host. */
function sources(what: string, list: readonly string[] | undefined, page: URL) {
  const urls = (list ?? []).map((src) => new URL(src, page))
  const bad = urls.find((u) => u.protocol !== 'https:' && u.origin !== page.origin)
  if (bad) throw new Error(`serveCheckout: load ${what} over https, not ${bad.href}.`)
  return {
    list: list ?? [],
    origins: [...new Set(urls.map((u) => u.origin))].filter((o) => o !== page.origin),
  }
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/**
 * Serve the customer's checkout page (`<basePath>/<token>`), the page payment QR codes and links
 * open. It's a small page of its own: no admin, sign-in or menus. It sends no referrer (the token
 * is in the path), asks not to be indexed, and has a strict Content Security Policy.
 *
 *     const checkout = serveCheckout<Env>({ assets: (env) => env.ADMIN, apiBase: '/tala' })
 *     app.get('/pay/*', (c) => checkout(c.req.raw, c.env))
 *
 * With the admin mounted at `/`, register this route before the admin's.
 */
export function serveCheckout<E>(options: ServeCheckoutOptions<E>) {
  const base = `/${(options.basePath ?? '/pay').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/')

  return async (request: Request, env: E): Promise<Response> => {
    const url = new URL(request.url)
    if (url.pathname !== base.slice(0, -1) && !url.pathname.startsWith(base)) {
      return new Response('Not found', { status: 404 })
    }
    const rest = url.pathname.slice(base.length)
    const assets = options.assets(env)

    // Only what the page loads: its scripts, styles and fonts, and the icon.
    if (looksLikeFile(rest)) {
      if (!rest.startsWith('assets/') && rest !== 'favicon.svg') {
        return new Response('Not found', { status: 404 })
      }
      return fetchAsset(assets, request, url, `/${rest}`)
    }

    const page = await fetchAsset(assets, request, url, '/checkout.html')
    if (!page.ok) return page
    const apiBase = typeof options.apiBase === 'function' ? options.apiBase(env) : options.apiBase
    const api = new URL(apiBase, url).origin
    const packs = sources(
      'language packs',
      typeof options.locales === 'function' ? options.locales(env) : options.locales,
      url,
    )
    const styles = sources(
      'stylesheets',
      typeof options.styles === 'function' ? options.styles(env) : options.styles,
      url,
    )
    const packTags = packs.list
      .map((src) => `<script type="module" src="${escapeAttribute(src)}"></script>`)
      .join('')
    const styleTags = styles.list
      .map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`)
      .join('')
    const html = (await page.text())
      .replace('<base href="/" />', `<base href="${base}" />`)
      .replace(
        '<meta name="tala-api-base" content="/tala" />',
        `<meta name="tala-api-base" content="${escapeAttribute(apiBase)}" />${packTags}${styleTags}`,
      )
    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        // Each link is one payment: nothing to cache, and nothing for search engines.
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': [
          "default-src 'none'",
          ['script-src', "'self'", ...packs.origins].join(' '),
          // Inline style attributes (toasts, positioning, the channel's colors); no inline scripts.
          ['style-src', "'self'", "'unsafe-inline'", ...styles.origins].join(' '),
          "img-src 'self' data:",
          "font-src 'self'",
          `connect-src ${api === url.origin ? "'self'" : `'self' ${api}`}`,
          "base-uri 'self'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join('; '),
      },
    })
  }
}

export interface ServeShopOptions<E> {
  /** Where the widget is mounted (default `/shop`): the script is `<basePath>/shop.js`. */
  basePath?: string
  assets: (env: E) => AssetsBinding
}

/**
 * Serve the `<tala-shop>` storefront widget (`<basePath>/shop.js`) for websites to load:
 *
 *     const shop = serveShop<Env>({ assets: (env) => env.ADMIN })
 *     app.get('/shop/*', (c) => shop(c.req.raw, c.env))
 *
 * Any site may load it (CORS is open), and it's cached for a few minutes, so a new release
 * reaches websites soon. With the admin mounted at `/`, register this route before the admin's.
 */
export function serveShop<E>(options: ServeShopOptions<E>) {
  const base = `/${(options.basePath ?? '/shop').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/')

  return async (request: Request, env: E): Promise<Response> => {
    const url = new URL(request.url)
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (url.pathname !== `${base}shop.js`) return new Response('Not found', { status: 404 })
    const res = await fetchAsset(options.assets(env), request, url, '/shop/shop.js')
    if (!res.ok) return res
    const headers = new Headers(res.headers)
    for (const [k, v] of Object.entries(cors)) headers.set(k, v)
    headers.set('content-type', 'text/javascript; charset=utf-8')
    headers.set('cache-control', 'public, max-age=300')
    headers.set('x-content-type-options', 'nosniff')
    return new Response(res.body, { status: res.status, headers })
  }
}

import { type DocumentLanguage, documentLanguage } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { documentFile, documentPageView } from '../domain/document-page.js'
import { documentMessageHtml, documentPageHtml } from '../domain/document-page-html.js'
import type { FiscalAdapter } from '../fiscal.js'
import type { TalaApp } from '../lib/openapi.js'
import { clientIp, consumeRateLimit } from '../lib/rate-limit.js'
import { isDocumentToken } from '../lib/secrets.js'
import { dbMiddleware } from '../middleware/index.js'
import { type Configurable, resolveConfig, type TalaContext, type TalaEnv } from '../types.js'

/**
 * On every answer below the address, errors too: the link is the key to the document, so nothing
 * keeps it, indexes it or sends it on. `no-transform` also keeps Cloudflare from adding its beacon.
 */
const HEADERS = {
  'cache-control': 'no-store, no-transform',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
}

const MINUTE = 60

/** The first language in an `Accept-Language` header that the page has. */
function accepted(header: string | undefined): DocumentLanguage | null {
  const wanted = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag, ...parameters] = part.split(';')
      const q = parameters.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean)
      return { language: documentLanguage(tag), q: q === undefined ? 1 : Number(q) }
    })
    .filter((w) => w.language && w.q > 0)
    .sort((a, b) => b.q - a.q)
  return wanted[0]?.language ?? null
}

/**
 * `GET /v1/public/documents/{token}`, with `/pdf` and `/json`: the tax document of a sale, for the
 * customer who has its link. No sign-in. Plain Hono routes with their own error pages, because a
 * person reads the answers: they aren't in the OpenAPI document.
 */
export function registerDocumentRoutes<E>(
  app: TalaApp<E>,
  options: { db: (env: E) => TalaDb; fiscal?: Configurable<FiscalAdapter, E> | undefined },
) {
  const adapterOf = (c: TalaContext<E>) =>
    options.fiscal ? resolveConfig(options.fiscal, c.env) : null

  const languageOf = (c: TalaContext<E>): DocumentLanguage =>
    documentLanguage(c.req.query('lang')) ??
    accepted(c.req.header('accept-language')) ??
    documentLanguage(adapterOf(c)?.language) ??
    'en'

  const page = (
    c: TalaContext<E>,
    html: string,
    status: ContentfulStatusCode = 200,
    headers: Record<string, string> = {},
  ) => c.body(html, status, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', ...headers })

  /** The same for a link that never was, one that was replaced, and one that isn't a link. */
  const unknown = (c: TalaContext<E>) => page(c, documentMessageHtml(languageOf(c), 'unknown'), 404)

  /** Before the database: a malformed token costs no query. */
  const wellFormed = createMiddleware<TalaEnv<E>>(async (c, next) => {
    if (!isDocumentToken(c.req.param('token') ?? '')) return unknown(c)
    return next()
  })

  /** It controls cost; the length of the token is what protects against guesses. */
  const limit = (bucket: string, max: number) =>
    createMiddleware<TalaEnv<E>>(async (c, next) => {
      const key = `${bucket}:${clientIp(c.req.raw.headers)}`
      const used = await consumeRateLimit(c.get('db'), key, { window: MINUTE, max })
      if (used.allowed) return next()
      return page(c, documentMessageHtml(languageOf(c), 'tooMany'), 429, {
        'retry-after': String(used.retryAfter),
      })
    })

  const pages = new Hono<TalaEnv<E>>()

  pages.onError((error, c) => {
    // Never the message or the URL: a database error can repeat the query, with the token in it.
    const { code } = error as { code?: unknown }
    console.error('tala: document page failed', error.name, typeof code === 'string' ? code : null)
    let language: DocumentLanguage = 'en'
    try {
      language = languageOf(c)
    } catch {
      // The adapter's own configuration is what failed.
    }
    return page(c, documentMessageHtml(language, 'failed'), 500)
  })

  pages.get('/:token', wellFormed, dbMiddleware(options.db), limit('documents', 60), async (c) => {
    const token = c.req.param('token')
    const adapter = adapterOf(c)
    const view = adapter && (await documentPageView(c.get('db'), adapter, token))
    return view ? page(c, documentPageHtml(view, token, languageOf(c))) : unknown(c)
  })

  for (const [type, contentType] of [
    ['pdf', 'application/pdf'],
    ['json', 'application/json'],
  ] as const) {
    pages.get(
      `/:token/${type}`,
      wellFormed,
      dbMiddleware(options.db),
      limit('document-files', 30),
      async (c) => {
        const adapter = adapterOf(c)
        const file =
          adapter && (await documentFile(c.get('db'), adapter, c.req.param('token'), contentType))
        if (!file) return unknown(c)
        return new Response(file.content as BodyInit, {
          headers: {
            ...HEADERS,
            'content-type': file.contentType,
            'content-disposition': `attachment; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`,
          },
        })
      },
    )
  }

  // Everything else below the address, whatever the method.
  pages.all('*', unknown)

  app.route('/v1/public/documents', pages)
}

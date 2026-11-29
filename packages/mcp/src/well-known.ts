import { OAUTH_SCOPES, type TalaAuth } from '@talajs/auth'

const PRM = '/.well-known/oauth-protected-resource'
const ASM = '/.well-known/oauth-authorization-server'
const OIDC = '/.well-known/openid-configuration'

/** RFC 9728: where clients find the metadata for a resource URL (path-suffixed form). */
export const protectedResourceMetadataUrl = (resource: string) => {
  const url = new URL(resource)
  return `${url.origin}${PRM}${url.pathname === '/' ? '' : url.pathname}`
}

/**
 * Discovery documents for MCP clients, served from the origin root. Mount it at
 * `/.well-known/*`; it answers only the paths below and returns 404 for anything else, so you
 * can fall through to your own `.well-known` files:
 *
 * - `/.well-known/oauth-protected-resource/<mcp path>` and `/.well-known/oauth-protected-resource`
 *   (RFC 9728), naming the MCP URL and its authorization server;
 * - `/.well-known/oauth-authorization-server/<auth path>`, plus the root form when the issuer
 *   has no path (RFC 8414), and `/.well-known/openid-configuration/<auth path>`.
 */
export function talaWellKnown<E>({ auth }: { auth: TalaAuth<E> }) {
  return async function wellKnown(request: Request, env: E): Promise<Response> {
    const settings = auth.oauth(env)
    if (!settings || request.method !== 'GET') return new Response('Not found', { status: 404 })
    const path = new URL(request.url).pathname.replace(/\/$/, '')
    const resource = new URL(settings.resource)
    const issuer = new URL(auth.baseURL(env).replace(/\/$/, ''))
    const issuerPath = issuer.pathname === '/' ? '' : issuer.pathname

    if (path === `${PRM}${resource.pathname}` || path === PRM) {
      return Response.json(
        {
          resource: settings.resource,
          authorization_servers: [issuer.href],
          scopes_supported: [...OAUTH_SCOPES],
          bearer_methods_supported: ['header'],
          resource_name: 'Tala',
        },
        { headers: { 'cache-control': 'public, max-age=300' } },
      )
    }
    const forward = (wellKnownPath: string) =>
      auth.handler(
        new Request(`${issuer.href}${wellKnownPath}`, { headers: { accept: 'application/json' } }),
        env,
      )
    if (path === `${ASM}${issuerPath}` || (path === ASM && !issuerPath)) return forward(ASM)
    if (path === `${OIDC}${issuerPath}`) return forward(OIDC)
    return new Response('Not found', { status: 404 })
  }
}

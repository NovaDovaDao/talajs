/** A small client for Wompi El Salvador's API (https://docs.wompi.sv). */

export const WOMPI_API_URL = 'https://api.wompi.sv'
export const WOMPI_TOKEN_URL = 'https://id.wompi.sv/connect/token'

export interface WompiCredentials {
  /** The business's App ID (the OAuth client id). */
  appId: string
  /** Its API Secret: the OAuth client secret, and the key webhooks are signed with. */
  apiSecret: string
}

export interface WompiBusiness {
  idAplicativo: string
  nombre: string
  /** False while the business is in development: every payment is a test. */
  estaProductivo: boolean
}

export interface WompiTransaction {
  idTransaccion: string
  esAprobada: boolean
  /** False for test transactions. */
  esReal: boolean
  codigoAutorizacion?: string | null
  monto: number
}

export interface WompiLink {
  idEnlace: number
  urlEnlace: string
  urlQrCodeEnlace?: string
  usable?: boolean
  transaccionCompra?: WompiTransaction | null
  transacciones?: WompiTransaction[] | null
}

export class WompiError extends Error {
  override name = 'WompiError'
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

interface Token {
  value: string
  expiresAt: number
}

export interface WompiClientOptions {
  apiUrl?: string
  tokenUrl?: string
  fetch?: typeof fetch
}

/** Tokens are reused until a minute before they expire (per isolate). */
const tokens = new Map<string, Token>()

export function wompiClient(credentials: WompiCredentials, options: WompiClientOptions = {}) {
  const apiUrl = (options.apiUrl ?? WOMPI_API_URL).replace(/\/$/, '')
  const tokenUrl = options.tokenUrl ?? WOMPI_TOKEN_URL
  const fetcher = options.fetch ?? fetch
  const cacheKey = `${tokenUrl}|${credentials.appId}|${credentials.apiSecret.length}`

  async function token(): Promise<string> {
    const cached = tokens.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value
    const res = await fetcher(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        audience: 'wompi_api',
        client_id: credentials.appId,
        client_secret: credentials.apiSecret,
      }),
    })
    if (!res.ok) {
      throw new WompiError(
        res.status === 400 || res.status === 401
          ? "Wompi didn't accept the App ID and API Secret"
          : `Wompi's sign-in failed (${res.status})`,
        res.status,
      )
    }
    const body = (await res.json()) as { access_token: string; expires_in: number }
    tokens.set(cacheKey, {
      value: body.access_token,
      expiresAt: Date.now() + body.expires_in * 1000,
    })
    return body.access_token
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetcher(`${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await token()}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (res.status === 401) tokens.delete(cacheKey)
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new WompiError(
        `Wompi ${method} ${path} failed (${res.status}) ${text.slice(0, 200)}`,
        res.status,
      )
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : null) as T
  }

  return {
    business: () => call<WompiBusiness>('GET', '/Aplicativo'),
    createLink: (body: Record<string, unknown>) => call<WompiLink>('POST', '/EnlacePago', body),
    link: (id: string) => call<WompiLink>('GET', `/EnlacePago/${encodeURIComponent(id)}`),
    deactivateLink: (id: string) =>
      call<unknown>('PUT', `/EnlacePago/${encodeURIComponent(id)}/desactivar`),
  }
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** HMAC-SHA256 of the raw body with the API Secret, as hex: Wompi's `wompi_hash` header. */
export async function wompiSignature(body: string, apiSecret: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))
}

/** Constant-time comparison of two hex strings, ignoring case. */
export function sameHex(a: string, b: string) {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return diff === 0
}

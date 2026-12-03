/**
 * Hacienda's signing certificate and the signature on documents.
 *
 * The certificate Hacienda issues is an XML file (`<NIT>.crt`) whose `privateKey` element holds
 * the RSA key as Base64 PKCS#8 (`encodied`) and the lower-case hex SHA-512 of its password
 * (`clave`). Documents are signed as a compact JWS with `{"alg":"RS512"}` over their JSON, as
 * Hacienda's own signer (svfe-api-firmador) does. Everything here runs on Web Crypto.
 */

export class CertificateError extends Error {
  override name = 'CertificateError'
}

export interface Certificate {
  /** The NIT the certificate was issued to. */
  nit: string
  privateKey: CryptoKey
  /** Present when the file carries it; used to check a signature. */
  publicKey: CryptoKey | null
}

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' } as const

/** The text content of the first `<tag>` inside `xml`, or null. */
function element(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? (match[1] ?? '').trim() : null
}

function base64Bytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function sha512Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Read a certificate file and unlock it with its private-key password. Throws
 * `CertificateError` for a file that isn't one, or a wrong password.
 */
export async function readCertificate(xml: string, password: string): Promise<Certificate> {
  // The certificate's own details (`<certificado>`) can repeat tag names; look past them.
  const body = xml.replace(/<certificado>[\s\S]*?<\/certificado>/, '')
  const nit = element(body, 'nit')
  const privateBlock = element(body, 'privateKey')
  const encoded = privateBlock && element(privateBlock, 'encodied')
  const hash = privateBlock && element(privateBlock, 'clave')
  if (!nit || !encoded || !hash) {
    throw new CertificateError("This isn't a Hacienda signing certificate (.crt)")
  }
  if ((await sha512Hex(password)) !== hash.toLowerCase()) {
    throw new CertificateError("The certificate's private-key password is wrong")
  }
  let privateKey: CryptoKey
  try {
    privateKey = await crypto.subtle.importKey('pkcs8', base64Bytes(encoded), RSA, false, ['sign'])
  } catch {
    throw new CertificateError("The certificate's private key can't be read")
  }
  const publicBlock = element(body, 'publicKey')
  const publicEncoded = publicBlock && element(publicBlock, 'encodied')
  let publicKey: CryptoKey | null = null
  if (publicEncoded) {
    publicKey = await crypto.subtle
      .importKey('spki', base64Bytes(publicEncoded), RSA, false, ['verify'])
      .catch(() => null)
  }
  return { nit, privateKey, publicKey }
}

const b64url = (bytes: Uint8Array) => {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const utf8 = (text: string) => new TextEncoder().encode(text)

/** Sign a document (or event) as Hacienda expects: compact JWS, RS512, the JSON as payload. */
export async function signDocument(document: unknown, key: CryptoKey): Promise<string> {
  const input = `${b64url(utf8('{"alg":"RS512"}'))}.${b64url(utf8(JSON.stringify(document)))}`
  const signature = await crypto.subtle.sign(RSA, key, utf8(input))
  return `${input}.${b64url(new Uint8Array(signature))}`
}

/** Check a JWS made by `signDocument` and return its document, or null if it doesn't verify. */
export async function verifyDocument(jws: string, key: CryptoKey): Promise<unknown | null> {
  const [header, payload, signature] = jws.split('.')
  if (!header || !payload || !signature) return null
  const bytes = (s: string) => base64Bytes(s.replace(/-/g, '+').replace(/_/g, '/'))
  const ok = await crypto.subtle.verify(RSA, key, bytes(signature), utf8(`${header}.${payload}`))
  return ok ? JSON.parse(new TextDecoder().decode(bytes(payload))) : null
}

/**
 * Make a certificate file in Hacienda's format, for tests and the mock: never for real use.
 * Returns the XML and the key pair.
 */
export async function makeTestCertificate(nit: string, password: string) {
  const pair = (await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const b64 = async (format: 'pkcs8' | 'spki', key: CryptoKey) => {
    const der = new Uint8Array((await crypto.subtle.exportKey(format, key)) as ArrayBuffer)
    let binary = ''
    for (const b of der) binary += String.fromCharCode(b)
    return btoa(binary)
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<CertificadoMH>
  <_id>${nit}</_id>
  <nit>${nit}</nit>
  <publicKey>
    <keyType>PUBLIC</keyType>
    <algorithm>RSA</algorithm>
    <encodied>${await b64('spki', pair.publicKey)}</encodied>
    <format>X.509</format>
  </publicKey>
  <privateKey>
    <keyType>PRIVATE</keyType>
    <algorithm>RSA</algorithm>
    <encodied>${await b64('pkcs8', pair.privateKey)}</encodied>
    <format>PKCS#8</format>
    <clave>${await sha512Hex(password)}</clave>
  </privateKey>
  <activo>true</activo>
  <verificado>false</verificado>
</CertificadoMH>
`
  return { xml, ...pair }
}

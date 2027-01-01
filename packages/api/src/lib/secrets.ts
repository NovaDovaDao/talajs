/** SHA-256 as lower-case hex. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Terminal tokens carry a recognisable prefix, so they're routed straight to terminal auth. */
export const TERMINAL_TOKEN_PREFIX = 'tala_t_'

/** 32 random bytes, base64url. */
export function newTerminalToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const b64 = btoa(String.fromCharCode(...bytes))
  return TERMINAL_TOKEN_PREFIX + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// No 0/O, 1/I/L, U: easy to read off one screen and type into another.
const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'

/** 10 characters (≈49 bits), shown as `XXXXX-XXXXX`. */
export function newPairingCode(): string {
  const n = PAIRING_ALPHABET.length
  const limit = 256 - (256 % n) // reject bytes that would bias the modulo
  let code = ''
  while (code.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < limit && code.length < 10) code += PAIRING_ALPHABET[b % n]
    }
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`
}

/** Normalise what a person typed: case, spaces and dashes don't matter. */
export const normalisePairingCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, '')

/**
 * The link to a sale's tax document: 16 random bytes, as 32 hexadecimal digits. Cloudflare redacts a
 * part of a URL with that many digits in Worker logs; base64url would not always match.
 */
export function newDocumentToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const isDocumentToken = (value: string) => /^[0-9a-f]{32}$/.test(value)

/** Invitation tokens: 32 random bytes, base64url, with a recognisable prefix. */
export const INVITATION_TOKEN_PREFIX = 'tala_i_'

export function newInvitationToken(): string {
  return INVITATION_TOKEN_PREFIX + newTerminalToken().slice(TERMINAL_TOKEN_PREFIX.length)
}

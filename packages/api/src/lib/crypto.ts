/**
 * Secrets at rest (e.g. a payment module's wallet key): AES-256-GCM under the deployment's
 * `encryptionKey` (32 random bytes, base64). Stored as `v1.<iv>.<ciphertext>`, base64url.
 * The version prefix leaves room for key rotation.
 */
const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
const unb64 = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

export class EncryptionKeyError extends Error {
  override name = 'EncryptionKeyError'
}

async function importKey(key: string | null | undefined) {
  if (!key) {
    throw new EncryptionKeyError(
      'An encryption key is required to store payment secrets: set `encryptionKey` in createTalaApp (32 random bytes, base64, e.g. `openssl rand -base64 32`)',
    )
  }
  const raw = unb64(key.replace(/=+$/, ''))
  if (raw.length !== 32) throw new EncryptionKeyError('The encryption key must be 32 bytes')
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function encryptSecret(plain: string, key: string | null | undefined) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await importKey(key),
    new TextEncoder().encode(plain),
  )
  return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`
}

export async function decryptSecret(stored: string, key: string | null | undefined) {
  const [version, iv, ct] = stored.split('.')
  if (version !== 'v1' || !iv || !ct) throw new EncryptionKeyError('Unknown secret format')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(iv) },
    await importKey(key),
    unb64(ct),
  )
  return new TextDecoder().decode(plain)
}

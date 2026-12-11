import type { Configurable } from './types.js'

/** A stored original, or a resized copy. */
export interface ImageBody {
  body: ReadableStream<Uint8Array>
  contentType: string
}

/**
 * Where item pictures are kept, and how they're resized. Tala stores one original per picture and
 * asks for each size the first time it's requested. Implement it over any object store; the
 * example worker uses R2 and Cloudflare Images (`examples/worker/src/images.ts`).
 */
export interface ImageStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  get(key: string): Promise<ImageBody | null>
  /** Must not fail when the key is already gone. */
  delete(key: string): Promise<void>
  /**
   * Resize to `width` (never enlarging) and re-encode. Without it, or when it returns null, the
   * original is served at every size.
   */
  transform?(
    original: ImageBody,
    options: { width: number; format: 'image/avif' | 'image/webp' | 'image/jpeg' | 'image/png' },
  ): Promise<ImageBody | null>
}

export interface ImageOptions<E> {
  storage: Configurable<ImageStorage, E>
  /**
   * Where pictures are served from, if not this API: e.g. `https://images.example.com/tala/v1/public/images`
   * when a route on another hostname forwards to it. By default, worked out from each request.
   */
  publicUrl?: Configurable<string, E>
}

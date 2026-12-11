import type { ImageStorage } from '@talajs/api'

/**
 * Item pictures in R2, resized on request with the Cloudflare Images binding. Originals stay in
 * your bucket (S3-compatible, so you can take them elsewhere); each size is made the first time
 * it's asked for and then served from Tala's edge cache.
 *
 * Costs (December 2026): R2 storage past the first 10 GB is $0.015 per GB-month, and reads are
 * free up to 10 million a month. The first 5,000 distinct resizes a month are free, then $0.50
 * per 1,000. A café's menu stays inside the free tiers.
 */
export function r2Images(bucket: R2Bucket, images?: ImagesBinding): ImageStorage {
  const storage: ImageStorage = {
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } })
    },
    async get(key) {
      const object = await bucket.get(key)
      if (!object) return null
      return {
        body: object.body,
        contentType: object.httpMetadata?.contentType ?? 'application/octet-stream',
      }
    },
    async delete(key) {
      await bucket.delete(key)
    },
  }
  if (images) {
    storage.transform = async (original, { width, format }) => {
      try {
        const result = await images
          .input(original.body)
          .transform({ width, fit: 'scale-down' })
          .output({ format, quality: 80 })
        return { body: result.image(), contentType: result.contentType() }
      } catch (error) {
        // Not turned on for the account yet, or a picture it can't read: serve the original.
        console.warn('tala: resizing a picture failed; serving the original', error)
        return null
      }
    }
  }
  return storage
}

/** Longest side of a picture sent to the server: plenty for any size it's shown at. */
export const UPLOAD_MAX_SIDE = 2048

/** The size that fits within `max` on the longest side, keeping the shape. Never enlarges. */
export function fitWithin(width: number, height: number, max = UPLOAD_MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

/**
 * Shrink a photo to `UPLOAD_MAX_SIDE` and re-encode it as WebP (JPEG where the browser can't).
 * Re-encoding drops EXIF data, including where a phone photo was taken, and applies the
 * camera's rotation.
 */
export async function prepareImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const size = fitWithin(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser can’t prepare pictures. Try another browser.')
    context.drawImage(bitmap, 0, 0, size.width, size.height)
    const encode = (type: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))
    const webp = await encode('image/webp')
    if (webp?.type === 'image/webp') return webp
    const jpeg = await encode('image/jpeg')
    if (!jpeg) throw new Error('This browser can’t prepare pictures. Try another browser.')
    return jpeg
  } finally {
    bitmap.close()
  }
}

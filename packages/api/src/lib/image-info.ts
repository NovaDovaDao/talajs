/**
 * The type and size of a picture, read from its first bytes. Uploads are checked with this, not
 * with the Content-Type the client sent. Returns null for anything that isn't a JPEG, PNG, WebP
 * or AVIF we can measure.
 */
export interface ImageInfo {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif'
  width: number
  height: number
}

/** Bigger than any camera; guards against nonsense headers. */
const MAX_SIDE = 20_000

const ascii = (b: Uint8Array, at: number, text: string) =>
  [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0))
const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0)
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8)
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16)
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 0x10000 + u16be(b, at + 2)

function png(b: Uint8Array) {
  if (!ascii(b, 1, 'PNG') || b[0] !== 0x89 || !ascii(b, 12, 'IHDR')) return null
  return { width: u32be(b, 16), height: u32be(b, 20) }
}

function jpeg(b: Uint8Array) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1] ?? 0
    if (marker === 0xff) {
      i += 1 // fill byte
      continue
    }
    // Start of frame (any coding except DHT, JPG and DAC, which share the range).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: u16be(b, i + 5), width: u16be(b, i + 7) }
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2 // no length
      continue
    }
    i += 2 + u16be(b, i + 2)
  }
  return null
}

function webp(b: Uint8Array) {
  if (!ascii(b, 0, 'RIFF') || !ascii(b, 8, 'WEBP')) return null
  if (ascii(b, 12, 'VP8 ')) {
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff }
  }
  if (ascii(b, 12, 'VP8L')) {
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = b.subarray(21, 25)
    return {
      width: 1 + (((b1 & 0x3f) << 8) | b0),
      height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
    }
  }
  if (ascii(b, 12, 'VP8X')) return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) }
  return null
}

function avif(b: Uint8Array) {
  if (!ascii(b, 4, 'ftyp')) return null
  const ftypEnd = Math.min(u32be(b, 0), 64)
  let brand = false
  for (let at = 8; at + 4 <= ftypEnd; at += 4) {
    if (ascii(b, at, 'avif') || ascii(b, at, 'avis')) brand = true
  }
  if (!brand) return null
  // The image spatial extents ('ispe') of each image; the primary one is the largest
  // (others are thumbnails or grid tiles).
  let best: { width: number; height: number } | null = null
  const last = Math.min(b.length - 16, 64 * 1024)
  for (let at = 0; at <= last; at++) {
    if (b[at] !== 0x69 || !ascii(b, at, 'ispe')) continue
    const size = { width: u32be(b, at + 8), height: u32be(b, at + 12) }
    if (!best || size.width * size.height > best.width * best.height) best = size
  }
  return best
}

export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  const found: [ImageInfo['contentType'], { width: number; height: number } | null][] = [
    ['image/png', png(bytes)],
    ['image/jpeg', jpeg(bytes)],
    ['image/webp', webp(bytes)],
    ['image/avif', avif(bytes)],
  ]
  for (const [contentType, size] of found) {
    if (!size) continue
    const ok = (n: number) => Number.isInteger(n) && n > 0 && n <= MAX_SIDE
    return ok(size.width) && ok(size.height) ? { contentType, ...size } : null
  }
  return null
}

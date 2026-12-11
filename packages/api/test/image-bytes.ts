/** Just enough of each format's header for `imageInfo` to read a size. */
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const u16be = (n: number) => [(n >>> 8) & 255, n & 255]
const u16le = (n: number) => [n & 255, (n >>> 8) & 255]
const u24le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255]
const text = (s: string) => [...s].map((c) => c.charCodeAt(0))

export const png = (width: number, height: number) =>
  new Uint8Array([
    0x89,
    ...text('PNG'),
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...u32be(13),
    ...text('IHDR'),
    ...u32be(width),
    ...u32be(height),
    8,
    6,
    0,
    0,
    0,
    ...u32be(0),
  ])

export const jpeg = (width: number, height: number) =>
  new Uint8Array([
    0xff,
    0xd8,
    // APP0 (JFIF), skipped by length
    0xff,
    0xe0,
    ...u16be(16),
    ...text('JFIF'),
    0,
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    // SOF2 (progressive)
    0xff,
    0xc2,
    ...u16be(17),
    8,
    ...u16be(height),
    ...u16be(width),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
    0xff,
    0xd9,
  ])

export const webpX = (width: number, height: number) =>
  new Uint8Array([
    ...text('RIFF'),
    ...u32be(0),
    ...text('WEBP'),
    ...text('VP8X'),
    ...u32be(10),
    0,
    0,
    0,
    0,
    ...u24le(width - 1),
    ...u24le(height - 1),
  ])

export const webpLossy = (width: number, height: number) =>
  new Uint8Array([
    ...text('RIFF'),
    ...u32be(0),
    ...text('WEBP'),
    ...text('VP8 '),
    ...u32be(10),
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    ...u16le(width),
    ...u16le(height),
  ])

export const avif = (width: number, height: number) =>
  new Uint8Array([
    ...u32be(24),
    ...text('ftyp'),
    ...text('avif'),
    ...u32be(0),
    ...text('mif1'),
    ...text('miaf'),
    // a thumbnail first, then the primary image
    ...u32be(20),
    ...text('ispe'),
    0,
    0,
    0,
    0,
    ...u32be(64),
    ...u32be(48),
    ...u32be(20),
    ...text('ispe'),
    0,
    0,
    0,
    0,
    ...u32be(width),
    ...u32be(height),
  ])

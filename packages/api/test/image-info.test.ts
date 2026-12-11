import { describe, expect, it } from 'vitest'
import { imageInfo } from '../src/lib/image-info.js'
import { avif, jpeg, png, webpLossy, webpX } from './image-bytes.js'

describe('imageInfo', () => {
  it('reads the type and size of each format', () => {
    expect(imageInfo(png(640, 480))).toEqual({ contentType: 'image/png', width: 640, height: 480 })
    expect(imageInfo(jpeg(4032, 3024))).toEqual({
      contentType: 'image/jpeg',
      width: 4032,
      height: 3024,
    })
    expect(imageInfo(webpX(2000, 1500))).toEqual({
      contentType: 'image/webp',
      width: 2000,
      height: 1500,
    })
    expect(imageInfo(webpLossy(300, 200))).toEqual({
      contentType: 'image/webp',
      width: 300,
      height: 200,
    })
    expect(imageInfo(avif(1200, 900))).toEqual({
      contentType: 'image/avif',
      width: 1200,
      height: 900,
    })
  })

  it('reads a real PNG', () => {
    const onePixel = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      ),
      (c) => c.charCodeAt(0),
    )
    expect(imageInfo(onePixel)).toEqual({ contentType: 'image/png', width: 1, height: 1 })
  })

  it('refuses anything else', () => {
    expect(
      imageInfo(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull()
    expect(imageInfo(new TextEncoder().encode('GIF89a\x01\x00\x01\x00'))).toBeNull()
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull()
    expect(imageInfo(png(0, 10))).toBeNull()
    expect(imageInfo(png(50_000, 10))).toBeNull()
  })
})

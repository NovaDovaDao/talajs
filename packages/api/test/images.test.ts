import { env } from 'cloudflare:test'
import { MAX_ITEM_IMAGES } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import type { ImageBody, ImageStorage } from '../src/images.js'
import { cafe } from './fixtures.js'
import { createTestApp } from './helpers.js'
import { jpeg, png } from './image-bytes.js'

/** Originals in memory; "resizing" labels the bytes with the size and format asked for. */
function memoryStorage() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>()
  const transforms: { width: number; format: string }[] = []
  const stream = (bytes: Uint8Array) => new Response(bytes).body as ReadableStream<Uint8Array>
  const storage: ImageStorage = {
    async put(key, bytes, contentType) {
      objects.set(key, { bytes, contentType })
    },
    async get(key) {
      const o = objects.get(key)
      return o ? { body: stream(o.bytes), contentType: o.contentType } : null
    },
    async delete(key) {
      objects.delete(key)
    },
    async transform(_original: ImageBody, options) {
      transforms.push(options)
      return {
        body: stream(new TextEncoder().encode(`${options.format}@${options.width}`)),
        contentType: options.format,
      }
    },
  }
  return { storage, objects, transforms }
}

const mem = memoryStorage()
const target = createTestApp({ images: { storage: mem.storage } })

async function setup() {
  const c = await cafe({ target })
  const t = { ...c.t, latte: c.latte }
  const upload = async (
    bytes: Uint8Array,
    { alt, caller = t.owner.caller as { bearer: string }, type = 'image/jpeg' } = {} as {
      alt?: string
      caller?: { bearer: string }
      type?: string
    },
  ) => {
    const res = await target.request(
      `${t.base}/items/${t.latte.id}/images${alt ? `?alt=${encodeURIComponent(alt)}` : ''}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${caller.bearer}`, 'content-type': type },
        body: bytes,
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as any }
  }
  const picture = (url: string, accept = 'image/avif,image/webp,*/*') =>
    target.request(url, { headers: { accept } }, env)
  return { ...t, api: c.api, upload, picture }
}

describe('item pictures', () => {
  it('uploads, lists on the item, serves resized, edits and removes', async () => {
    const t = await setup()
    const up = await t.upload(jpeg(4000, 3000), { alt: 'A latte with a leaf' })
    expect(up.status).toBe(201)
    expect(up.body).toMatchObject({
      alt: 'A latte with a leaf',
      width: 4000,
      height: 3000,
      position: 0,
    })
    expect(up.body.url).toBe(`http://localhost/v1/public/images/${t.tenantId}/${up.body.id}`)
    expect(mem.objects.get(`t/${t.tenantId}/i/${up.body.id}`)?.contentType).toBe('image/jpeg')

    const second = await t.upload(png(800, 800))
    expect(second.body.position).toBe(1)

    const item = await t.api.get(`/items/${t.latte.id}`)
    expect(item.body.images.map((i: { id: string }) => i.id)).toEqual([up.body.id, second.body.id])
    expect(item.body.version).toBeGreaterThan(t.latte.version)

    // Public, no sign-in; the next size up, in the best format the browser takes.
    const res = await t.picture(`${up.body.url}?w=300`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/avif')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(await res.text()).toBe('image/avif@512')
    // Never enlarged: an 800px original asked for at 1600 is made at 800; JPEG-only browsers
    // get PNG for a PNG (it may be transparent).
    const small = await t.picture(`${second.body.url}?w=1600`, 'image/jpeg')
    expect(await small.text()).toBe('image/png@800')

    const moved = await t.api.patch(`/items/${t.latte.id}/images/${second.body.id}`, {
      position: 0,
      alt: 'From above',
    })
    expect(moved.body).toMatchObject({ position: 0, alt: 'From above' })
    const reordered = await t.api.get(`/items/${t.latte.id}`)
    expect(reordered.body.images[0].id).toBe(second.body.id)

    expect((await t.api.del(`/items/${t.latte.id}/images/${up.body.id}`)).status).toBe(204)
    expect(mem.objects.has(`t/${t.tenantId}/i/${up.body.id}`)).toBe(false)
    const after = await t.api.get(`/items/${t.latte.id}`)
    expect(after.body.images).toHaveLength(1)
    expect((await t.api.del(`/items/${t.latte.id}/images/${up.body.id}`)).status).toBe(404)
  })

  it('checks the file, not the header', async () => {
    const t = await setup()
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')
    const res = await t.upload(svg, { type: 'image/png' })
    expect(res.status).toBe(415)
    expect(res.body.error.code).toBe('unsupported_image')
    // A PNG sent as JPEG is stored as what it is.
    const png1 = await t.upload(png(10, 10), { type: 'image/jpeg' })
    expect(png1.status).toBe(201)
    const key = `t/${t.tenantId}/i/${png1.body.id}`
    expect(mem.objects.get(key)?.contentType).toBe('image/png')
  })

  it('refuses big files, too many pictures and staff', async () => {
    const t = await setup()
    const big = new Uint8Array(11 * 1024 * 1024)
    big.set(jpeg(10, 10))
    const res = await t.upload(big)
    expect(res.status).toBe(413)
    expect(res.body.error.message).toMatch(/under 10 MB/)

    const staff = await t.member('STAFF')
    expect(
      (await t.upload(jpeg(10, 10), { caller: staff.caller as { bearer: string } })).status,
    ).toBe(403)

    for (let i = 0; i < MAX_ITEM_IMAGES; i++)
      expect((await t.upload(jpeg(10, 10))).status).toBe(201)
    const over = await t.upload(jpeg(10, 10))
    expect(over.status).toBe(409)
  })

  it("doesn't serve another business's pictures, or ids it doesn't know", async () => {
    const a = await setup()
    const b = await setup()
    const up = await a.upload(jpeg(100, 100))
    const wrongTenant = up.body.url.replace(a.tenantId, b.tenantId)
    expect((await a.picture(wrongTenant)).status).toBe(404)
    const unknown = `${up.body.url.slice(0, -36)}01900000-0000-7000-8000-000000000000`
    expect((await a.picture(unknown)).status).toBe(404)
  })

  it('answers 501 where pictures are not set up', async () => {
    const { t, latte, api } = await cafe()
    const res = await createTestApp().request(
      `${t.base}/items/${latte.id}/images`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${(t.owner.caller as { bearer: string }).bearer}`,
          'content-type': 'image/jpeg',
        },
        body: jpeg(10, 10),
      },
      env,
    )
    expect(res.status).toBe(501)
    const item = await api.get(`/items/${latte.id}`)
    expect(item.body.images).toEqual([])
  })
})

# Item images

Status: **built** (2026-12-11), phase 1 of §4.

Items need pictures. They help at the register (find the right tile fast). They matter more outside
Tala: a public storefront that reads the catalog, and an assistant (through MCP) that shows what's on
the menu. Each place wants a different size: a 96px tile, a 512px card, a 1600px hero image.

## 1. The question: resize on upload, or on request?

**On upload:** make a fixed set of sizes when the picture arrives and store them all.

- Every new size (a storefront redesign, a retina tile) means reprocessing every image.
- Workers can't resize on their own without a WASM image library, which is heavy and slow in a
  request. So "on upload" still needs Cloudflare's image service, just called at a different time.
- It stores 4–6 files per picture instead of one.

**On request (chosen):** keep **one original** and make each size the first time it's asked for. The
CDN caches the result.

- New sizes cost nothing up front. AVIF or WebP is picked per browser automatically.
- Tala keeps a short, fixed list of widths so the number of distinct sizes (which is what's billed)
  stays small and predictable, and nobody can request a million sizes.

## 2. Storage: R2 with Image Transformations, not hosted Cloudflare Images

Cloudflare sells two things under the "Images" name:

| | R2 + Image Transformations | Cloudflare Images (hosted) |
|---|---|---|
| Where originals live | Your R2 bucket (S3-compatible, portable) | Cloudflare's image store |
| Storage | $0.015 / GB-month; first 10 GB free | $5 per 100,000 images a month |
| Delivery | Free egress. A read ($0.36 per million, first 10 M free) only when the CDN misses | $1 per 100,000 images delivered |
| Resizing | First 5,000 distinct transformations a month free, then $0.50 per 1,000 | Included |

Prices are from Cloudflare's [R2](https://developers.cloudflare.com/r2/pricing/) and
[Images](https://developers.cloudflare.com/images/pricing/) pricing pages (December 2026).

**What a café costs:** 300 items, 5 widths, 1.5 MB originals.

- **R2 + transformations:** 0.45 GB stored and 1,500 distinct transformations a month, all
  inside the free tiers. So **$0**, however many people view the storefront.
- **Hosted Images:** the $5 storage minimum, plus $10 for every million image views on the
  storefront.

Transformations are counted per distinct image, width and settings each calendar month, so repeat
views are free. Format doesn't count: one picture served as AVIF and as WebP is one transformation.
A transformation only becomes billable past 5,000 a month: 1,000 items × 5 widths. On the free plan,
new transformations past 5,000 fail and cached ones keep working.

Choose R2. It costs nothing at café scale, and the originals stay in a bucket the business owns.

## 3. Design

### Data

A new table, `item_image`: `(tenant_id, id)`, `item_id` (with a composite FK), `position`, `key`,
`content_type`, `width`, `height`, `bytes`, `alt`, and `created_at`.

- It's a table, not a column, so a storefront can have a gallery later. v1's admin shows one image
  per item: the first by position.
- **Ids are UUIDv7 and never reused.** A replaced picture gets a new id, so its URLs can be cached
  forever (`immutable`).
- **The object key** is `t/<tenant>/i/<image id>`. The tenant prefix keeps businesses apart.
- **Limits:** up to 12 pictures per item; descriptions up to 300 characters.

### Contracts

`Item` gains an `images` array, each entry `{ id, url, alt, width, height }`. `url` is the
**base** URL, and clients append `?w=96|256|512|1024|1600`. Asking for any other width serves the
next size up. This flows unchanged into the sync feed, the MCP tools and a storefront.

### Adapter

`api` defines `ImageStorage`, and adapters implement it:

```ts
interface ImageStorage {
  put(key: string, body: ReadableStream, contentType: string): Promise<void>
  get(key: string): Promise<{ body: ReadableStream; contentType: string } | null>
  delete(key: string): Promise<void>
  /** Resize and re-encode, or null to serve the original. */
  transform?(body: ReadableStream, opts: { width: number; format: 'avif' | 'webp' | 'jpeg' }):
    Promise<ReadableStream | null>
}
```

- `createTalaApp({ images })` takes one of these. With none, image routes return 501, and items
  just have no images. That's the default.
- The R2 implementation is ~30 lines, using the `R2Bucket` and `IMAGES` bindings. It lives in the
  example worker, not in `api`, because `api` never depends on Cloudflare-only services.

### Routes

- `POST /items/{id}/images` (manager): a multipart upload.
  - Accepts JPEG, PNG, WebP or AVIF up to 10 MB.
  - The admin shrinks the picture to 2048px on the longest side before sending. That keeps
    originals small, and the canvas re-encode **drops EXIF data**, including the GPS location
    from phone photos.
- `PATCH /items/{id}/images/{imageId}` changes `alt` and `position`; `DELETE` removes the image
  (the row first, then the object after commit, through the outbox).
- `GET /public/images/{tenantId}/{imageId}?w=` needs no sign-in, because storefronts and chat
  clients have none.
  - It reads from R2 and transforms through the binding.
  - The response carries `Cache-Control: public, max-age=31536000, immutable`, and the Workers
    Cache API stores it at the edge.
  - Only ids that exist in `item_image` are served, so the bucket can't be listed or probed.
  - A removed picture may stay in caches (the edge and browsers) for a while. Its URL is never
    reused.
- **MCP:** `createTalaMcp` takes the same `images`. `list_items` gives a 512px link to the main
  picture and `get_item` gives every picture. Links point at the API next to the MCP server
  unless `publicUrl` is set.

### Register and offline

Images are decoration. A sale never waits on one, and tiles without one look the way they do today.
The POS app can cache them, but a missing image is never an error.

## 4. Phases

1. **Built (2026-12-11):** the migration, `ImageStorage`, the routes, and R2 in the example worker.
   In the admin, an image on the item form and tile thumbnails in the register. In MCP, images on
   item tools.
2. **Later:** galleries, an image chosen per variant, and fetching from a URL ("use this photo
   from our website").

## 5. For the maintainer

- Create the R2 bucket and bind it.
- Turn on Image Transformations for the zone (Images → Transformations) and add the `images`
  binding.
- Decide whether to stay on the free plan (new transformations fail past 5,000 a month) or the paid
  plan (billed past 5,000).

---
'@talajs/db': minor
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/mcp': minor
'@talajs/admin': minor
---

Pictures for menu items. Run `tala-db migrate` (migration `0021`).

- **Storage you choose.** Pass `images: { storage }` to `createTalaApp`, with an `ImageStorage`: an object store, optionally with resizing. Tala keeps one original per picture and makes each size the first time it's asked for. The example worker uses R2 and the Cloudflare Images binding, which is free at a café's scale. Without `images`, nothing changes: items have no pictures and uploads answer 501.
- **API.**
  - `POST /items/{id}/images` uploads a picture: JPEG, PNG, WebP or AVIF, up to 10 MB, managers only. The type is read from the file itself, not the header.
  - `PATCH /items/{id}/images/{imageId}` changes the description or moves the picture. `DELETE` removes it.
  - `Item` has `images`, main one first, each with a public `url`.
  - `GET /v1/public/images/{tenantId}/{imageId}?w=` serves a picture without sign-in, for storefronts and chat clients. It picks AVIF or WebP for browsers that take them, and caches each size for a year.
- **Contracts.** `IMAGE_WIDTHS`, `imageWidth()` and `imageSrc()` pick sizes. There are new error codes: `unsupported_image`, `too_large` and `not_configured`.
- **Admin.** Item pages have a Pictures card: add, describe, make main, remove. Photos are shrunk in the browser before upload, which also removes the location data phones add. Register tiles show the main picture.
- **MCP.** `createTalaMcp` takes the same `images`. `list_items` and `get_item` include picture links.

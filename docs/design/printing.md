# Design: printing from any register, through a print station

Status: **draft for review** (2026-12-02). Replaces the earlier Android register app draft. Scope agreed with the café: their internet is reliable; the counter is a touchscreen Windows machine with a USB receipt printer (model to come); phones and tablets on the floor use the web register; the customer display comes later.

## 1. The shape

- **Every device sells with the web Register** (the admin's `/register`, `@talajs/register`). The counter machine runs it full screen in the browser's kiosk mode. There is no second register app to build, update or test.
- **Printing goes through Tala.** A register asks Tala to print ("the receipt for order 42"); Tala queues the job for the store; a **print station** picks it up and prints.
- **A print station is a small desktop app** (Tauri 2) on the machine the printer is plugged into. It sits in the system tray, pairs once like a register, keeps its own outgoing connection to Tala, and drives the printer and the cash drawer.

Why through Tala, not straight to the station over the LAN: the web register is an HTTPS page, and browsers block HTTPS pages from calling plain `http://192.168.x.x` (and recent Chrome asks for a permission before a page reaches the local network at all). Making that work means local certificates and per-device prompts. A queue in Tala needs no inbound connections, certificates or network setup, works for phones off the café Wi-Fi, and is how commercial cloud printing generally works. The round trip is a second or two, fine on a reliable connection. A same-machine shortcut over `localhost` can come later if it ever matters (§7).

## 2. Print jobs in Tala

**`print_job`** (tenant-scoped, migration 0009):

| Column | Notes |
|---|---|
| `store_id` | Jobs belong to a store. |
| `station_id` | The print station (a terminal, §4) that should print it. Defaults to the store's default station. |
| `kind` | `RECEIPT`, `DRAWER` (open the cash drawer), `TEST`. Kitchen tickets come later (§7). |
| `order_id` | For receipts. |
| `copies` | 1 to 3. |
| `status` | `QUEUED` → `CLAIMED` → `PRINTED` or `FAILED`; `EXPIRED` if nobody claimed it in time. |
| `requested_by` | The person or register that asked, for the audit trail. |
| `attempts`, `error`, `claimed_at`, `finished_at` | |

**Jobs name what to print, never the bytes.** The station asks Tala for a render-ready receipt (business name and address, lines with modifiers, totals, tax, payment labels, change, footer) and turns it into printer commands itself. Nobody can send arbitrary output to a printer through Tala.

**Expiry:** a job not claimed within 10 minutes expires, so a receipt asked for while the station was off doesn't print an hour later. A claimed job not finished within 2 minutes goes back to `QUEUED` (at most 3 attempts), in case the station crashed mid-job.

**Routes:**
- `POST /stores/{storeId}/print-jobs`: staff and the store's registers. Body `{ kind, orderId?, copies?, stationId? }`. `DRAWER` is limited (§3).
- `GET /stores/{storeId}/print-jobs`: recent jobs, for the admin and the station's window.
- `POST /print/claim`: stations only. Returns the station's oldest queued jobs (`FOR UPDATE SKIP LOCKED`, so two pollers never print the same job) with each receipt's data.
- `POST /print/jobs/{id}/finish`: stations only. `{ ok: true }` or `{ ok: false, error }`.

**Delivery:** the station polls `claim` every 2 seconds while open. That's about 43,000 small requests a day per station, well within a Worker's limits; push over a WebSocket (a Durable Object per store) can replace polling later without changing the station's job handling.

## 3. The register side

- **Print receipt** on the Paid screen and on the order page, when the store has a station.
- **Print automatically** (per store setting): off, or print a receipt when a sale completes. Default off; the café can switch it on.
- **The cash drawer** opens automatically when a cash payment is recorded **at a register in the store** (a paired terminal or the counter's signed-in browser marked as the counter), and by hand from the counter for managers ("No sale", audited as `drawer.opened`). A phone on the floor can't pop the drawer.
- **Failures show where the cashier is:** the register watches its job for a few seconds and shows "Printed" or "The printer didn't print: out of paper? Try again".
- The admin's **Registers** page lists print stations, their printer, last seen, and a **Test print** button.

## 4. The print station app

- **Identity:** a terminal record with `scopes: ['print']` (registers have `['pos']`), paired from **Registers → Add print station** with the same pairing code flow. Middleware limits `print` terminals to the `/print/*` routes and receipt data for their store; `pos` terminals can't claim jobs.
- **Token storage:** the OS credential store (Windows Credential Manager, macOS Keychain) through the `keyring` crate. Settings (server URL, printer, paper width) in the app's config file; only the token is secret.
- **Window:** paired store and station name, connection status, the chosen printer and paper width (58 mm / 80 mm), Test print, Open drawer, the last 20 jobs, Unpair (with confirmation). A `401` means the station was revoked: it stops and asks to be paired again.
- **Runs quietly:** system tray icon, starts with Windows (Tauri `autostart` plugin), one instance only (`single-instance` plugin).
- **Rendering in TypeScript, printing in Rust:** the receipt is turned into ESC/POS bytes in the app's front end (testable with Vitest, layout from the paper width and a code page setting), then handed to one Rust command, `print_raw(printer, bytes)`.
- **Printers on Windows:** a USB receipt printer installed with its normal Windows driver shows up as a Windows printer. `print_raw` sends bytes through the Windows print queue with the `RAW` data type (`OpenPrinterW` / `StartDocPrinterW` / `WritePrinter`, via the `windows` crate), so no USB drivers to replace. `list_printers` fills the printer picker. On macOS and Linux (development, and anyone who wants it) the same command goes through CUPS (`lp -o raw`). To check against the café's printer model when it arrives: some vendor drivers handle `RAW` jobs differently, and some printers install as a virtual serial port instead.
- **The cash drawer** plugs into the printer; opening it is an ESC/POS pulse (`ESC p`) sent like any job.
- **Where:** `packages/print-station`, private (shipped as an installer, not on npm): Vite + React front end with `@talajs/ui`, and `src-tauri`.

## 5. Building, installing, updating

- **CI:** a workflow builds the Windows installer (NSIS) on a Windows runner, plus macOS and Linux bundles, on `print-station-v*` tags, and attaches them and the updater's `latest.json` to a GitHub release.
- **Updates:** Tauri's official updater (supported on Windows, macOS, Linux). It needs an update signing key, which you generate once (`pnpm tauri signer generate`) and add to GitHub secrets; I never see it.
- **Windows code signing:** optional. Without a certificate, Windows shows "Windows protected your PC" on install (More info → Run anyway). Fine for one café; worth buying before other businesses install it.
- **Local development:** the Mac build with the Rust already here; printing tested against a CUPS raw queue that writes to a file. No Windows machine or Android tooling needed locally.
- **Docs:** `docs/printing.md`: installing the station, choosing the printer, running the register in kiosk mode on Windows (Edge `--kiosk <url> --edge-kiosk-type=fullscreen`, or Chrome `--kiosk`), and what to do when nothing prints.

## 6. Tests

- **API:** creating, claiming, finishing jobs; two concurrent claims never get the same job; store and tenant scoping; `print` terminals can't sell and `pos` terminals can't claim; expiry and retry; who can open the drawer; revoked stations get `401`.
- **Rendering:** receipts rendered to ESC/POS and decoded back to text at 58 mm and 80 mm (long names wrap, totals align, modifiers and payment labels appear, the cut and drawer commands are where they should be).
- **Register:** Print receipt and automatic printing call the data source (browser tests with the fake data).
- **Rust:** `print_raw` against a file sink; the token never lands in the config file.

## 7. Plan

1. **0.7.0:** print jobs in Tala, print stations as terminals, the register's Print receipt, automatic printing and drawer, the print station app with updates, CI builds, `docs/printing.md`.
2. **Later, as needed:** kitchen and bar tickets (route items by category to a station); push instead of polling; a `localhost` fast path for the counter; the customer display; offline selling (the station app could host the register then, with SQLite and the sync outbox).

## 8. Decisions

1. **The shape:** web register everywhere (the counter in kiosk mode) plus a print station app, rather than a native register app.
2. **Print through Tala** with a per-store job queue, polled every 2 seconds for now.
3. **The cash drawer** opens on cash payments at a store register and by hand for managers at the counter; never from a phone on the floor.
4. **Automatic printing** off by default, a per-store setting.
5. **Signing:** you create the update signing key and add it to GitHub secrets; the Windows installer ships unsigned for now.

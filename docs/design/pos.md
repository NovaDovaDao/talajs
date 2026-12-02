# Design: `@talajs/pos`, the register app

Status: **draft for review** (2026-12-02). From the register brief, phase 2. Scope agreed with the café: hardware (receipt printer, cash drawer) and the customer display come later; their internet is reliable.

## 1. What it is

A Tauri 2 app for Android tablets in landscape, also built for Windows, macOS and Linux from the same code. It:
- pairs once with a register code from the admin (**Registers**), and keeps its token in the platform's secure storage;
- sells with the **same screens as the admin's Register** (`@talajs/register`), including the business's payment types and split bills;
- lets staff switch with their **PIN**, and clock in and out;
- shows the store, register name and code, and whether it's online.

Later releases add offline selling, the printer and drawer, and the customer display. The first release is built so they slot in without changing the screens.

## 2. Platform research (Tauri 2 on Android, December 2026)

| Need | What Tauri 2 offers on Android | Choice |
|---|---|---|
| **Secure storage** for the register token | No official plugin. Community plugins backed by the Android Keystore: [`tauri-plugin-secure-keystore`](https://github.com/Abdullah-5603/tauri-plugin-secure-keystore) (AES-256-GCM key in AndroidKeyStore; OS credential store on desktop), [`tauri-plugin-keyring`](https://github.com/charlesportwoodii/tauri-plugin-keyring), [`tauri-plugin-keyring-store`](https://github.com/s00d/tauri-plugin-keyring-store). | `tauri-plugin-secure-keystore`, pinned, after reading its source (it's small). If it doesn't hold up, our own ~60-line Kotlin plugin over AndroidKeyStore plus the `keyring` crate on desktop. |
| **Embedded database** (offline phase) | The official [`tauri-plugin-sql`](https://v2.tauri.app/plugin/sql/) (sqlx) lists Android; use bundled SQLite. | `tauri-plugin-sql` with SQLite, when offline selling is built. Not needed for the first release. |
| **Raw TCP** (printer, later) | Rust's `std::net::TcpStream` works on Android with the `INTERNET` permission. | ESC/POS over port 9100 from Rust, when the printer comes. |
| **Keep the screen on** | No official plugin; [`tauri-plugin-keep-screen-on`](https://lib.rs/crates/tauri-plugin-keep-screen-on) was last released in 2024. Android's own advice is `FLAG_KEEP_SCREEN_ON` on the activity, not a wake lock. | Set `FLAG_KEEP_SCREEN_ON` in the app's `MainActivity` (a few lines of Kotlin we own). The Wake Lock API on desktop. |
| **Updates** | The official [updater](https://v2.tauri.app/plugin/updater/) doesn't support Android. | On Android, an **"update available" notice**: the app reads a `latest.json` from the GitHub release and opens the signed APK; Android installs it over the old one (same signing key). The official updater on desktop. The register keeps selling on an older version: the API only grows. |
| **Signing** | Standard Android signing ([Tauri docs](https://v2.tauri.app/distribute/sign/android/)). | A release keystore kept as GitHub secrets; CI builds the signed APK. |

## 3. How it talks to Tala

- **Identity:** the register token (`tala_t_…`). Against the REST API it already acts as staff limited to its store, so the first release uses the **same online data source as the admin**, moved into `@talajs/register` so both share it (`createRestRegisterData({ apiBase, auth, tenantId, store })`).
- **Who's selling:** a PIN pad checks `POST /sync/pin`. The person shows in the header, and sales carry their `staffProfileId`. With nobody signed in, sales belong to the register. A PIN identifies; it doesn't authorize anything the register couldn't do.
- **Revoked token:** any `401` goes back to pairing, with "This register was revoked in Tala. Pair it again."
- **Offline (next release):** the catalog in SQLite from `/sync/pull`, sales as sync mutations in a durable outbox (`open`, `add_lines`, `pay`, `complete`), pushed in the background, with a status pill (online/offline, unsynced count). `order.pay` gains payment types (`paymentTypeId`) for card payments offline. The screens don't change: it's a second `RegisterData`.

## 4. The app

- **Where:** `packages/pos`, private (distributed as an APK, not on npm): a Vite + React front end (`@talajs/register`, `@talajs/ui`) and `src-tauri`.
- **Screens:** Pair (server URL + pairing code), Register (the shared screens, full screen, counter mode always on), a small menu (who's selling, clock in/out, register details, check for updates, unpair, which needs a confirmation).
- **Settings kept on the device:** the server URL and the register's details (tenant, store, terminal) in the app's storage; only the token is secret.

## 5. Building and installing

- **CI:** a workflow builds the signed APK (and desktop bundles) on tags, attaching them and `latest.json` to a GitHub release. The keystore and its passwords are secrets.
- **Local development:** the desktop build runs with the Rust already on this machine. Android builds locally need `rustup` with the Android targets, the Android SDK and NDK, and JDK 17; until then, CI builds the APK.
- **Install:** sideload the APK (allow installs from the browser or file manager once). No Play Store. `docs/pos.md` covers it, plus optional kiosk setup (screen pinning).

## 6. Plan

1. **0.7.0, online:** the app, pairing, the shared screens over REST with the register token, PIN switching and clock in/out, revocation, keep screen on, the update notice, CI builds. Tests: pairing, revoke and re-pair (API level), the shared data source (browser tests), token storage never written in plain storage (Rust test on desktop).
2. **Next, offline:** SQLite catalog, outbox and sync, status pill, payment types in `order.pay`; the brief's offline tests.
3. **Later:** printer and drawer; the customer display over Wi-Fi.

## 7. Decisions

1. **Online first** (0.7.0), offline next: the café's internet is reliable, and the screens are the same either way.
2. **Secure storage** through `tauri-plugin-secure-keystore`, after a source review, with our own small plugin as the fallback.
3. **Updates on Android** by an in-app notice and a signed APK from GitHub releases; no Play Store.
4. **Local Android toolchain:** install `rustup`, the Android SDK/NDK and JDK 17 on this machine (several GB) so I can build and run the APK in an emulator, or rely on CI for APKs and develop on the desktop build.
5. **Signing key:** you create the release keystore (one command) and add it to GitHub secrets; I never see it.

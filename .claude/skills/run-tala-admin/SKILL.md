---
name: run-tala-admin
description: Launch the Tala admin (and the register screens inside it) against the example worker and local Postgres, sign in with the service token, seed a demo café, and drive it in headless Chromium for screenshots. Use to see an admin or register UI change working in the real app.
---

# Run the Tala admin locally

The admin (`packages/admin`, Vite) talks to the example worker (`examples/worker`, `wrangler dev`),
which talks to Postgres. Sign-in is token mode: `packages/admin/public/tala-admin.json` says
`"mode": "token"`, and the service token is accepted as the demo business's owner.

## 0. Ports: check first, never take the user's

The user often has their own servers running. Before starting anything:

```sh
for p in 5173 8787; do lsof -nP -iTCP:$p -sTCP:LISTEN | tail -n +2; done
```

If either port is in use, **tell the user what's listening there (command and PID) and ask**:
stop it, or let you use other ports. Don't kill their processes. To use other ports, set them for
both servers (they read these variables):

```sh
export TALA_ADMIN_PORT=5199 TALA_API_PORT=8799
```

Use `127.0.0.1`, not `localhost`, in every URL: another server on `::1` can answer for
`localhost` and you'll be testing the wrong app.

## 1. A scratch database

Never use the user's databases. Make a new one and apply every migration:

```sh
cd <repo>
dropdb --if-exists tala_ui_demo; createdb tala_ui_demo
# Tala needs UTC sessions (`tala-db migrate` checks; this loop doesn't), or times read back shifted.
psql -q -d postgres -c "ALTER DATABASE tala_ui_demo SET timezone TO 'UTC'"
for f in packages/db/migrations/*.sql; do
  psql -q -v ON_ERROR_STOP=1 -d tala_ui_demo -f "$f" >/dev/null || echo "FAIL $f"
done
```

## 2. The worker (API)

Secrets come from the environment. Hyperdrive's local connection string **must contain a
password** (local Postgres with trust auth accepts any):

```sh
cd examples/worker
export TALA_SERVICE_TOKEN=devtoken-devtoken-devtoken-devtoken \
  BETTER_AUTH_SECRET=devsecret-devsecret-devsecret-devsecret \
  TALA_ENCRYPTION_KEY=$(openssl rand -base64 32) \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="postgresql://$USER:dev@127.0.0.1:5432/tala_ui_demo"
nohup pnpm dev > /tmp/wrangler.log 2>&1 &
# ready when this prints {"ok":true}; if not, read /tmp/wrangler.log for ERROR
curl -s 127.0.0.1:${TALA_API_PORT:-8787}/health
```

The worker uses the packages' built `dist/`: run `pnpm build` first if you changed `contracts`,
`db` or `api`.

## 3. Seed a demo café

```sh
TID=$(.claude/skills/run-tala-admin/seed.sh ${TALA_API_PORT:-8787} $TALA_SERVICE_TOKEN)
```

Two stores, seven items in two categories, two open tabs, a customer. Each run makes a new
business. Add what your change needs with more `curl` calls to the API (see `seed.sh`).

## 4. The admin

```sh
cd packages/admin
nohup pnpm dev > /tmp/vite.log 2>&1 &
curl -s 127.0.0.1:${TALA_ADMIN_PORT:-5173}/tala-admin.json   # {"apiBase":"/tala","auth":{"mode":"token"}}
```

## 5. Drive it and look

`drive.mjs` opens the demo business signed in, takes screenshots, and prints console errors.
Edit its steps for your change, then run it from `packages/register` (it has Playwright and
Chromium):

```sh
mkdir -p /tmp/tala-shots
cp .claude/skills/run-tala-admin/drive.mjs packages/register/.drive-tmp.mjs
(cd packages/register && node .drive-tmp.mjs ${TALA_ADMIN_PORT:-5173} $TID $TALA_SERVICE_TOKEN /tmp/tala-shots)
rm packages/register/.drive-tmp.mjs
```

Read the screenshots. A blank page or console errors mean it didn't work.

- Sidebar section headings share names with pages in places: select them with
  `page.locator('[data-sidebar=group-label]', { hasText: 'People' })`.
- On macOS, Ctrl+A doesn't select all in a field: use `locator.fill('')`.
- The register is at `/t/<tid>/register`.

## 6. Clean up

Stop only the servers you started. Step 0 checked their ports were free, so whatever listens on
them now is yours (`wrangler` runs `workerd` as a grandchild, so killing by parent PID misses it):

```sh
for p in ${TALA_API_PORT:-8787} ${TALA_ADMIN_PORT:-5173}; do
  lsof -nP -iTCP:$p -sTCP:LISTEN -t | xargs -r kill
done
dropdb tala_ui_demo
```

Never `pkill -f vite` or `pkill -f wrangler`, and never kill anything on a port that was busy in
step 0: those are the user's servers.

# E-Meza deployment checklist

> **Deploying to your own Ubuntu server with Nginx, PM2 and HTTPS?** Follow
> [docs/PRODUCTION-DEPLOYMENT.md](./PRODUCTION-DEPLOYMENT.md) instead — it is the
> step-by-step version of this checklist for that host, with the ready-made
> `ecosystem.config.cjs` and `deploy/nginx/e-meza.conf`.

Two supported topologies:

1. **One host (recommended).** One Node process serves the built React app, the API, uploads and Socket.IO. No CORS, no base-URL configuration, QR codes and sessions just work.
2. **Static site + API host.** `dist/` goes to Netlify/Vercel/Cloudflare Pages and the Node API runs on Render/Railway/Fly/VPS. Requires `VITE_API_BASE_URL` at build time and `WEB_ORIGIN` on the API.

---

## 1. Prerequisites on the server

- **Node.js 20+** (`engines` in `package.json`). Node 18 will fail on `file-type` v22.
- **MySQL 8.0+** (or MariaDB 10.4+). Not SQLite, not a serverless-only database.
- **HTTPS** on the public URL. Service workers, the install prompt and iOS "Add to Home Screen" all require it.
- A **persistent disk** for `uploads/` (menu images). Ephemeral filesystems lose images on every deploy.

## 2. Environment variables

Copy `.env.example` to `.env` on the server and set:

| Variable | Required in production | Notes |
| --- | --- | --- |
| `NODE_ENV` | yes | `production`. Enables long-lived asset caching and HSTS-friendly headers. |
| `PORT` | usually | Most hosts inject it. Locally defaults to 3001. |
| `JWT_SECRET` | **yes** | At least 32 random characters. **The server refuses to start without it in production** — otherwise every restart would silently sign everyone out. |
| `WEB_ORIGIN` | yes when split | The exact site origin, no trailing slash. Comma-separate several (`https://app.example.com,https://www.app.example.com`). |
| `DATABASE_HOST` / `PORT` / `NAME` / `USER` / `PASSWORD` | yes | Use the values from the database provider. |
| `DATABASE_SSL` | managed DBs | `true` when the provider requires TLS (PlanetScale, Aiven, RDS, Azure, most shared hosts). |
| `DATABASE_SSL_VERIFY` | optional | `true` only when the provider's CA is trusted by Node. Default is relaxed for managed providers. |
| `DATABASE_POOL_SIZE` | optional | Default 10. |
| `UPLOAD_DIR` | recommended | Absolute path on the persistent volume. |
| `TRUST_PROXY` | optional | Defaults to `1` in production. Set `false` only when the app is exposed directly with no proxy. |
| `LOGIN_RATE_LIMIT` | optional | Sign-in attempts per 15 minutes per IP; default 20. Successful sign-ins never count. |

Generate a session secret:

```sh
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 3. Deploy steps

```sh
npm ci
npm run db:setup        # creates the database, tables and idempotent migrations
npm run build           # writes dist/
NODE_ENV=production npm start
```

`db:setup` is safe to re-run: it creates missing tables, applies the enum and column
migrations, and moves any legacy developer account into `platform_users`.

Optional: `npm run db:seed` adds demo restaurants/users. Skip it on a real deployment.

**Health check:** `GET /api/health` returns `{"status":"ok"}`. Point the platform's health
check at it. A `503` with "The restaurant database is unavailable" means the app started but
cannot reach MySQL — check `DATABASE_*` and that the database accepts connections from the host.

## 4. Static site + API host

Build the frontend with the API origin baked in:

```sh
VITE_API_BASE_URL="https://api.example.com" npm run build
```

Then deploy `dist/` (the SPA fallback is already included: `netlify.toml` and
`public/_redirects` for Netlify/Cloudflare Pages, `vercel.json` for Vercel) and run the API
separately with:

```sh
NODE_ENV=production
WEB_ORIGIN=https://app.example.com
JWT_SECRET=…
DATABASE_*…
```

Vercel: `vercel.json` pins the build command and `dist` output, and rewrites app routes
(`/admin/…`, `/reserve`, `?qr=…`) to `/index.html` while leaving `/api`, `/socket.io` and
`/uploads` untouched, so a missing API still answers `404` instead of the app shell. `VITE_API_BASE_URL`
must be set in **Project → Settings → Environment Variables** *before* the build, then redeploy —
Vite bakes it into the bundle at build time. Without it the deployed site calls `/api` on Vercel,
where nothing is listening, so sign-in and data fail even though the pages load.

Vercel only serves static files and serverless functions: it cannot run this Express server
(Socket.IO long-lived connections, `uploads/` on disk, MySQL). Host the API separately as below —
step-by-step instructions, the ready-made `Dockerfile`/`render.yaml`, the exact environment
variables and the database migration are in [docs/API-HOSTING.md](./API-HOSTING.md).

The audit results, verified workflows and the remaining risks are in
[docs/PRODUCTION-READINESS.md](./PRODUCTION-READINESS.md).

Run `npm run test:audit` and `npm run test:retention` against the deployed API
before announcing a launch; both suites create and delete their own test data.
They only run against a database the configuration marks as throwaway — the
connected database name must look like `*_test`/`*_audit`, or `AUDIT_ALLOW` must
be set — so do not aim them at the live database at all. The retention test parks
other restaurants' retention policies while it runs and restores them afterwards.

Checklist for this topology:

- `WEB_ORIGIN` must match the site origin exactly, or sign-in, Socket.IO and menu images are blocked by the browser.
- Uploaded images are stored as `/uploads/…`; the frontend prefixes them with `VITE_API_BASE_URL` automatically (`assetUrl()` in `src/lib/api.js`). If images 404, `VITE_API_BASE_URL` is wrong or the API's `UPLOAD_DIR` is not persistent.
- The API host must keep `uploads/` on a disk shared by every instance.
- Let `dist/` be served by the static host; the API can still serve it if you copy the build there.

## 5. QR codes after deployment

- QR codes are generated **client-side** from the current site origin: `https://your-domain/?qr=<table qr_id>`. Open **Tables & QR** on the production domain and print/download from there — codes created on `localhost` point at `localhost`.
- Re-generating a table's code rotates `qr_id`; printed old codes stop working immediately, which is the intended way to revoke a QR code.
- Codes contain no secrets: only the table UUID. The API validates that the UUID belongs to an active table of an active restaurant before opening a session.
- If the domain changes, regenerate and reprint the affected tables.

## 6. Sessions and privileges

- Tokens are signed JWTs (12-hour expiry) held in `sessionStorage`: `dd-admin-token` for staff/platform, `dd-customer-token` for a table session. They are not cookies, so CSRF does not apply and no cookie flags are needed.
- With `JWT_SECRET` set the sessions survive restarts and are valid across instances; without it production refuses to boot.
- Roles are re-checked on every request: `adminAuth` reloads the user and restaurant row and requires an active account, an active restaurant and the same role. Deactivating a user, a restaurant or disabling an admin immediately invalidates access.
- The developer admin is served by `platform_users` and cannot read restaurant operational data; restaurant staff cannot touch platform routes.
- Behind a reverse proxy keep `trust proxy` enabled so rate limits apply per guest rather than to the proxy.

## 7. PWA and caching in production

- `dist/service-worker.js` (cache `e-meza-app-v4`) sleeps until the browser is idle, then precaches the shell. It never caches `/api` responses, tokens or Socket.IO traffic.
- `index.html` and `service-worker.js` are served `no-cache`; hashed `/assets/*` files are cached for a year. If you change anything in `public/`, bump `CACHE_NAME` in `public/service-worker.js` so installed apps update.
- After a deploy, installed clients show the "A new version is ready — Refresh now" banner.

## 8. Smoke test after deploying

```sh
curl -s https://your-domain/api/health
curl -s -o /dev/null -w "%{http_code}\n" https://your-domain/
curl -s -o /dev/null -w "%{http_code}\n" https://your-domain/admin
curl -s -o /dev/null -w "%{http_code}\n" https://your-domain/reserve
curl -s -o /dev/null -w "%{http_code}\n" https://your-domain/service-worker.js
curl -s https://your-domain/manifest.webmanifest | head -c 120
```

All should be `200` when the API host serves the domain you are testing. On a static-only frontend
(Netlify/Vercel without a proxy), `/` and the deep links must be `200` but `/api/health` is expected
to `404` — check health on the API origin instead. Then, in a browser:

1. Sign in at `/admin` — dashboard loads with real data.
2. **Tables & QR** → open a table's QR → scan/click the link → menu loads and a session opens.
3. Place an order → it appears in **Kitchen display**, **Orders** and the guest tracker.
4. Request a service item, request the bill, submit a review.
5. Reserve a table at `/reserve` → it appears in **Reservations**; confirm it.
6. Reload the page — the session survives. Restart the API — the session still survives (proves `JWT_SECRET` is set).
7. Install the app (dashboard sidebar → **Install app**) and confirm it opens standalone.
8. On two devices, confirm live updates (order status, service requests).

## 9. Common production errors and their cause

| Symptom | Cause / fix |
| --- | --- |
| Container exits with "JWT_SECRET must be set…" | Set `JWT_SECRET` (≥32 chars). |
| Site shows the API-only 404 while `/api/health` works | `npm run build` was not run, or `dist/` was not uploaded. |
| `/admin` or `/reserve` 404 on a static host | SPA redirect missing — `netlify.toml` / `public/_redirects` / `vercel.json` must ship with the build (Vercel shows its own "This page doesn't exist" / `404: NOT_FOUND` page). |
| Every URL, including `/`, returns `503` with `DEPLOYMENT_PAUSED` | The host paused the deployment (usage limit, spend cap, billing or policy) — resume the project in the hosting dashboard; no code change fixes it. |
| Pages load on Vercel but sign-in says the API is unreachable | `VITE_API_BASE_URL` was not set for the build, or no API host is running; Vercel cannot run Express/Socket.IO/MySQL. |
| Sign-in works, then 401s after a restart | `JWT_SECRET` missing or changed. |
| 503 "database is unavailable" | Wrong `DATABASE_*`, database not accepting remote connections, or SSL required (`DATABASE_SSL=true`). |
| Menu images broken | `UPLOAD_DIR` not persistent, or `VITE_API_BASE_URL` wrong on a split deployment. |
| CORS errors / Socket.IO stuck reconnecting | `WEB_ORIGIN` does not match the site origin. |
| "Too many sign-in attempts" | Rate limit reached (20 failures / 15 min / IP). Wait, or raise `LOGIN_RATE_LIMIT`. |
| Install button missing | Site is not HTTPS, or the browser has no install prompt — the app shows the manual steps instead. |

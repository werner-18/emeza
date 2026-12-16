# Hosting the API and MySQL for the Netlify site

The Netlify project serves only the static build. Sign-in, menus, QR sessions, orders
and reservations all need this Express API plus its MySQL database on a normal
long-running host. This page is the exact path from "deployed site shows the app"
to "deployed site can sign in".

Files in the repo that do the work:

| File | Purpose |
| --- | --- |
| `Dockerfile` | Builds `dist/` and runs the API on Railway, Fly.io or a VPS. |
| `render.yaml` | Render Blueprint (Node service + 1 GB disk mounted at `/var/data`). |
| `railway.json` | Railway config: build from `Dockerfile`, health check on `/api/health`. |
| `.dockerignore` | Keeps `.env`, `node_modules`, uploads and recordings out of the image. |
| `server/setup-db.js` | `npm run db:setup` — schema + migrations; now works with TLS and a pre-created database. |

---

## 1. What to sign up for

Neither Netlify nor any free plan gives you everything this app needs (long-lived
process + WebSockets + disk + MySQL). Pick one of these two.

### Option A — Railway (recommended: one project holds API, MySQL and uploads)

- Sign up at <https://railway.com> with GitHub. No card needed to start.
- Free plan gives $1 of usage credit per month and sleeps idle services; the
  **Hobby plan ($5/month minimum)** is what keeps the API awake for real diners.
- Everything lives in one project: the API service, a MySQL service, and a volume
  for `uploads/`. The API reaches MySQL over private networking, so no TLS and no
  public database port are needed.

### Option B — Render for the API + a MySQL provider

- Sign up at <https://render.com> with GitHub.
- **Starter ($7/month)** — the free plan cannot attach a disk, so every uploaded
  menu image would disappear on each deploy, and free services spin down after
  ~15 minutes idle.
- MySQL must come from elsewhere. Aiven's **free MySQL tier was retired on
  6 November 2026**, so the cheapest realistic option is
  **Aiven MySQL Developer ($5/month)**, or MySQL on the same Railway project
  (Option A) / Amazon RDS free tier. Avoid PlanetScale: it does not support the
  foreign keys this schema relies on.

Either way you also need:

- A **GitHub repository** with this code — Render and Railway both deploy from
  GitHub, and this folder is not yet a repo with a remote:

  ```sh
  git init                      # skip if already a repo
  git add -A && git commit -m "E-Meza with hosting config"
  git branch -M main
  git remote add origin https://github.com/<you>/e-meza.git
  git push -u origin main
  ```

- Your existing Netlify project (already done).
- Optional: a domain for the API. The provider's own URL is fine.

---

## 2. Create the database and move your data

Your accounts and menus live in the local XAMPP database `dine_and_dash`. A fresh
remote database has no users, so **login fails until the data is migrated**.

### Railway MySQL

1. Project → **New → Database → Add MySQL**.
2. Right-click the MySQL service → **Volume** → attach one (smallest is enough for
   menu images' metadata; uploads themselves go on the API volume).
3. For the one-off import from your laptop, open the MySQL service →
   **Settings → Networking → Public Networking** and note the TCP proxy host/port.
   Turn it off again afterwards.
4. Copy `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE`
   from the service's **Variables** tab. `MYSQLDATABASE` is usually `railway` —
   the app defaults to `dine_and_dash`, so set `DATABASE_NAME` to whatever that
   variable says.

### Export from XAMPP and import

```sh
# 1. Dump the local database (skip --no-tablespaces only if the target allows it)
"/c/xampp/mysql/bin/mysqldump" -u root \
  --no-tablespaces --single-transaction --default-character-set=utf8mb4 \
  dine_and_dash > e-meza-backup.sql

# 2. Import into the hosted database over TLS
"/c/xampp/mysql/bin/mysql" --ssl-mode=REQUIRED \
  -h <MYSQLHOST-or-proxy-host> -P <port> -u <user> -p <database> < e-meza-backup.sql
```

MariaDB 10.4 dumps import into MySQL 8 cleanly in practice; if a single statement
complains, delete that one line and re-import.

```sh
# 3. Apply the app's migrations against the hosted database
DATABASE_HOST=… DATABASE_PORT=… DATABASE_NAME=… DATABASE_USER=… \
DATABASE_PASSWORD=… DATABASE_SSL=true npm run db:setup
```

On a Railway private connection you can skip `DATABASE_SSL`, because it is a
private network. `db:setup` is idempotent, so run it again after any schema change.
Prefer starting empty? Run `db:setup`, then optionally `npm run db:seed` (demo
restaurants) — but keep `db:seed` off a real deployment.

---

## 3. Deploy the API

### Railway

1. Project → **New → GitHub Repo** → pick the repository. `railway.json` tells
   Railway to build the `Dockerfile` and to wait for `/api/health` before routing
   traffic, so the first boot fails loudly instead of serving 502s.
2. **Settings → Networking → Generate Domain** (e.g.
   `https://e-meza-api-production.up.railway.app`). Target port `3001`.
3. **Settings → Volumes** → mount a volume at `/data` (the image writes uploads to
   `/data/uploads`).
4. **Variables** → add the values from section 4.
5. Deploy. Logs should end with
   `E-Meza server listening on port 3001 (production)`.

### Render

1. Dashboard → **New → Blueprint** → pick the repository. Render reads
   `render.yaml` and asks for the five `DATABASE_*` values.
2. Use the **public** MySQL host/port from your provider and keep
   `DATABASE_SSL=true`. For Railway MySQL: host `containers-us-west-….rlwy.net`,
   the proxy port, user `root`, database `railway`.
3. The blueprint already sets `WEB_ORIGIN=https://e-meza.netlify.app`,
   `UPLOAD_DIR=/var/data/uploads`, `NODE_ENV=production`, `TRUST_PROXY=1` and
   generates a `JWT_SECRET`.
4. Deploy; Render must report the health check `/api/health` as passing.

### Fly.io / VPS with Docker

```sh
docker build -t e-meza .
docker run -d --name e-meza -p 3001:3001 --env-file .env -v e-meza-data:/data e-meza
```

Put nginx/Caddy in front for TLS — service workers, the install prompt and iOS
"Add to Home Screen" all require HTTPS. Set `TRUST_PROXY=1` when behind a proxy.

---

## 4. Exact environment variables for the API

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables production caching/headers. |
| `PORT` | usually injected (`3001` in Docker) | Leave the provider's value. |
| `JWT_SECRET` | 48+ random characters | **Required in production**; the server refuses to start without it. Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `WEB_ORIGIN` | `https://e-meza.netlify.app` | Exact origin(s), comma-separated, no trailing slash. Wrong value = CORS + Socket.IO blocked. |
| `DATABASE_HOST` | provider host | Railway private: `mysql.railway.internal` |
| `DATABASE_PORT` | `3306` (or proxy port) | |
| `DATABASE_NAME` | `dine_and_dash` or `railway` | **Must match the imported database.** |
| `DATABASE_USER` | provider user (`root` on Railway) | |
| `DATABASE_PASSWORD` | provider password | Never commit it. |
| `DATABASE_SSL` | `true` for any public/managed MySQL | `false` on Railway private networking. |
| `DATABASE_SSL_VERIFY` | `false` (default) | Set `true` only if the provider CA is trusted by Node. |
| `DATABASE_POOL_SIZE` | `10` | Lower to ~5 if the plan allows few connections. |
| `UPLOAD_DIR` | `/data/uploads` (Docker) or `/var/data/uploads` (Render) | Must be on the persistent volume. |
| `TRUST_PROXY` | `1` | Default in production; needed for per-IP rate limiting behind the provider proxy. |
| `LOGIN_RATE_LIMIT` | `20` | Failed sign-ins per 15 min per IP; successes never count. |
| `CUSTOMER_RATE_LIMIT` | `120` | Guest actions per minute per IP. Raise it for large venues — every diner on the restaurant wifi shares one IP. |

---

## 5. Point Netlify at the API

1. Netlify → your project → **Settings → Environment Variables**.
2. Add `VITE_API_BASE_URL` = `https://<your-api-domain>` for
   **Production** (and Preview if you use previews). No trailing slash, and **not**
   `/api` — the code appends that.
3. **Redeploy** (Deployments → ⋯ → Redeploy). Vite inlines the value at build
   time, so an already-built deployment keeps calling `/api` on Netlify and shows
   "The E-Meza API is not reachable from this address" until you rebuild.

`src/lib/api.js` uses this value for `api`, `socketFor` and `assetUrl`, so uploaded
menu images (`/uploads/...`) also resolve to the API host.

---

## 6. Verify it works

```sh
curl -s https://<api-domain>/api/health          # {"status":"ok"}
curl -s -o /dev/null -w "%{http_code}\n" https://e-meza.netlify.app/admin   # 200
```

Then in a browser on `https://e-meza.netlify.app/admin`: sign in with a restaurant
admin from your migrated database. A `503` with "The restaurant database is
unavailable" means the API is running but cannot reach MySQL — recheck
`DATABASE_*` and `DATABASE_NAME`. A `401` "Email or password is incorrect." means
the API and database are working but that account is not in the hosted database.

Also check, once, on the real domain:

- **Tables & QR** → download a QR → open it → the menu loads (proves the customer
  session, `WEB_ORIGIN` and API base URL all line up). QR codes are generated from
  the page's origin, so printing them from `https://e-meza.netlify.app` is what you
  want; codes printed on localhost point at localhost.
- An order placed from the guest view appears in the admin **Orders** board without
  a manual refresh — that is Socket.IO reaching the API host.

## 7. Known limits of this setup

- One API instance only: `uploads/` is a single disk and Socket.IO rooms are
  in-memory, so do not scale to multiple instances without moving uploads to
  object storage and adding a Socket.IO adapter.
- Free/idle-sleeping hosts break the live order board (the WebSocket drops) and
  make the first sign-in after idling slow.
- Uploads live on the API host, not Netlify; keep the volume (`/data` or
  `/var/data`) attached or images 404 after a deploy.

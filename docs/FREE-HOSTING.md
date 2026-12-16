# Free hosting: Netlify (web) + Render (API) + hosted MySQL

This is the free, no-server setup for E-Meza. The code is already prepared for
it: `backend/` is the API (Express + Socket.IO), `frontend/` is the React/Vite
PWA (static files), and the database is a hosted MySQL-compatible service.

```
Phone / browser
      │  HTTPS
      ▼
Netlify  ── static files from frontend/dist ──► https://<site>.netlify.app
      │  XHR /api + Socket.IO (wss)
      ▼
Render   ── backend/ (Express + Socket.IO, free web service)
      │  TLS 3306
      ▼
Hosted MySQL (TiDB Cloud Starter or freeDB)
```

Free-tier facts were checked on 16 December 2026. Providers change them, so
confirm on their pricing page before you rely on a number.

| Service | Free plan | Limits that matter for E-Meza |
| --- | --- | --- |
| **Netlify** (frontend) | Free, 300 credits per month on credit-based accounts | 1 GB bandwidth = 20 credits, one production deploy = 15 credits, 10,000 requests = 2 credits. No charge on Free; the site pauses when credits run out. Git deploys only. |
| **Render** (API) | Free web service, 0.1 CPU, 512 MB RAM | Sleeps after 15 minutes with no HTTP or WebSocket traffic; waking takes about 1 minute. 750 instance hours per workspace per month. 5 GB outbound bandwidth, 500 build minutes. **No persistent disk**: uploaded menu photos are lost on every deploy, restart or sleep. WebSockets are supported. |
| **TiDB Cloud Starter** (MySQL-compatible) | Free, no card for the first 5 instances | 5 GiB row storage + 5 GiB columnar storage, 50 million Request Units per month, 400 connections. TLS is mandatory on the public endpoint. Scales to zero when idle. New connections are refused when the monthly quota is used. |
| **freeDB** (MySQL) | Free | About 100 MB, about 5 concurrent connections. The dashboard says the database is deleted after about 4 weeks. Use it only for a short demo. |

What stays free: everything above. What does not stay free or reliable:
Render's disk (uploads), a custom domain (optional, about $10-15 per year), and
any database that outgrows its free quota. Menu images need object storage
(Cloudinary free tier) to survive Render restarts; that step comes later.

## 1. Database

Pick **TiDB Cloud Starter** for a site you want to keep. Use **freeDB** only for
a short test.

### Option A: TiDB Cloud Starter

1. Sign up at <https://tidbcloud.com> and create a **Starter** cluster
   (MySQL-compatible), region close to you, for example Frankfurt.
2. Open the cluster, click **Connect**, choose **MySQL CLI** or **General**, and
   note these five values:
   - Host: `gateway01.<region>.prod.aws.tidbcloud.com`
   - Port: `4000`
   - User: `<prefix>.root`
   - Password: the one shown at creation
   - Database: create one, for example `emeza`
3. Put them in `backend/.env.remote` (gitignored):

```
DATABASE_HOST=gateway01.eu-central-1.prod.aws.tidbcloud.com
DATABASE_PORT=4000
DATABASE_USER=<prefix>.root
DATABASE_PASSWORD=<password>
DATABASE_NAME=emeza
DATABASE_SSL=true
DATABASE_SSL_VERIFY=true
```

### Option B: freeDB

Use the host, port, user, password and database from the freeDB dashboard in
`backend/.env.freedb` (already created, password line empty), with
`DATABASE_SSL=true` and `DATABASE_SSL_VERIFY=false`.

### Test the connection and import the backup

From `backend/`:

```sh
npm run db:remote
```

The script connects with TLS, prints the server version, and lists tables. If
the database is empty it imports `e-meza-backup.sql` (23 tables) and prints the
row count of every table. The password is never printed. If the login fails it
says `ER_ACCESS_DENIED_ERROR`; check the password in the dashboard, or reset it.

TiDB compatibility note: the schema uses only `ENUM`, foreign keys,
`ON UPDATE CURRENT_TIMESTAMP` and unique indexes, all supported by TiDB. The app
was tested against MySQL 8 locally. A full run against TiDB has **not** been
done yet; do the checklist in section 6 before you trust it with real data.

## 2. Put the code on GitHub

```sh
git add -A
git commit -m "Prepare E-Meza for Netlify + Render + free hosted MySQL"
git branch -M main
git remote add origin https://github.com/<your-user>/<your-repo>.git
git push -u origin main
```

Create the empty repository on GitHub first (no README, no .gitignore). Never
commit `backend/.env`, `backend/.env.freedb`, `backend/.env.remote` or the
`.sql` backup; they are in `.gitignore`.

## 3. Backend on Render

1. <https://dashboard.render.com> -> **New** -> **Blueprint** -> pick the GitHub
   repository. Render reads `render.yaml` and asks for `DATABASE_HOST`,
   `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`.
   Or use **New -> Web Service** with these settings:
   - Root Directory: `backend`
   - Build Command: `npm ci --omit=dev || npm install --omit=dev`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
   - Instance Type: **Free**
2. Environment variables (already in `render.yaml` except the database values):

   | Key | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `JWT_SECRET` | generated by the blueprint (or paste a 48-character random value) |
   | `WEB_ORIGIN` | `https://<your-site>.netlify.app` (set this after the Netlify site exists) |
   | `UPLOAD_DIR` | `uploads` |
   | `TRUST_PROXY` | `1` |
   | `DATABASE_HOST` | from TiDB/freeDB |
   | `DATABASE_PORT` | `4000` (TiDB) or `3306` (freeDB) |
   | `DATABASE_NAME` | your database name |
   | `DATABASE_USER` | your database user |
   | `DATABASE_PASSWORD` | your database password |
   | `DATABASE_SSL` | `true` |
   | `DATABASE_SSL_VERIFY` | `true` for TiDB, `false` for freeDB |
   | `DATABASE_POOL_SIZE` | `5` |

3. Deploy. The log must show `E-Meza server listening on port ...` and the
   health check must pass. Then:

```sh
curl https://<your-service>.onrender.com/api/health
# {"status":"ok"}
```

## 4. Frontend on Netlify

1. <https://app.netlify.com> -> **Add new site** -> **Import an existing
   project** -> pick the same repository.
2. Settings (Netlify also reads `frontend/netlify.toml`):
   - Base directory: `frontend`
   - Build command: `npm run build`
   - Publish directory: `frontend/dist` (Netlify shows `dist` relative to the base)
   - Node version: 20 (`NODE_VERSION` in `netlify.toml`)
3. Environment variables -> **Add a variable**:
   - `VITE_API_BASE_URL` = `https://<your-service>.onrender.com` (no `/api`, no slash)
   - This is baked in at build time, so set it **before** the first deploy, or
     deploy again after changing it.
4. Deploy. The site gets a URL such as `https://e-meza-xxxx.netlify.app`.

## 5. Connect them

1. In Render -> your service -> **Environment**, set
   `WEB_ORIGIN=https://<your-site>.netlify.app` and save (Render redeploys).
   Exact origin, no trailing slash. Several origins are comma-separated.
2. Open the Netlify site in a browser, go to `/admin`, sign in, place an order
   from a table QR page in a second window: the order must appear in the kitchen
   view without a reload (that proves Socket.IO works).

## 6. Test checklist after deploy

| Check | Expected |
| --- | --- |
| `https://<site>.netlify.app/` | Page loads |
| Open `/admin` then press F5 | Page loads again, not "Page not found" |
| `https://<site>.netlify.app/api/health` | No CORS error in the browser console; API answers through the Netlify domain only if `VITE_API_BASE_URL` is set, otherwise the API is called at the Render URL |
| `curl https://<api>.onrender.com/api/health` | `{"status":"ok"}` |
| Sign in as restaurant admin | Works (proves CORS + database + JWT) |
| Open a table QR page and order | Order appears live in the staff view |
| Refresh the QR page after deploy | Still works; menu images from `/uploads` load until the API sleeps |
| Wrong password 21 times | HTTP 429 "Too many sign-in attempts" |
| Unknown API path | JSON `{"error":"Route not found: ..."}`, HTTP 404 |

## 7. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Sign-in says the API is not reachable | `VITE_API_BASE_URL` missing or wrong at build time. Set it in Netlify, then redeploy. |
| Browser console shows a CORS error | `WEB_ORIGIN` on Render does not match the Netlify origin exactly. Fix and redeploy. |
| First page load takes about a minute | Render free service was asleep. Normal. |
| Live orders stop arriving | Render slept, or `WEB_ORIGIN` is wrong. A new WebSocket connection wakes the service. |
| Menu images missing after a deploy | Expected on a free Render service without a disk. Uploads need Cloudinary. |
| `ER_ACCESS_DENIED_ERROR` from the API | Wrong `DATABASE_PASSWORD`, or the Render service has the wrong value. Test with `npm run db:remote` locally. |
| TiDB refuses new connections | Monthly free quota (50M RUs / 5 GiB) is used. Wait for the month reset. |

## 8. After the first working deploy

- Uploads: add the free Cloudinary tier, so menu photos survive Render restarts.
- Backups: export the database regularly (TiDB has a free backup limit; the
  local `e-meza-backup.sql` is a manual snapshot).
- Keep the Render service awake only when needed: a pinger every 14 minutes
  works, but it uses 720-744 of the 750 free instance hours a month, so do not
  run a second free service on the same workspace.

# E-Meza — step-by-step production deployment (Ubuntu + Nginx + PM2)

This is the personalised plan for the actual e-meza project in this folder: a React/Vite
single-page app served by an Express API, with MySQL, Socket.IO live updates, image
uploads and a PWA service worker.

It deploys **one Node process** on an **Ubuntu server**. That process serves the built
React app, the API, uploads and Socket.IO on port `3001`; Nginx sits in front with HTTPS.
Because the frontend and API share one domain, there is no CORS setup, no API base URL to
configure, and QR codes and sessions work immediately.

Read [Things that must NOT be changed](#4-things-that-must-not-be-changed) before you
start. The application already works; this plan only prepares the environment around it.

**How to use this page**

- Commands are labelled `[LOCAL WINDOWS PC]`, `[UBUNTU SERVER]`, `[MYSQL]` or `[BROWSER]`.
  Run each command in the place its label names — mixing them up is the most common cause
  of a confusing error.
- Every stage ends with a **Stage gate**. Finish it and check the expected output before
  moving on.
- Replace `example.com` with your real domain, and `emeza` with a short name for your
  database user, everywhere.

**Where each required step is covered**

| Step | Covered in | Step | Covered in |
| --- | --- | --- | --- |
| 1 Project audit | §1, §2, §2.1, §2.2 | 10 PWA | §12 |
| 2 Safe backup | §5 | 11 Ubuntu setup | §13 |
| 3 Environment variables | §6 | 12 Upload the app | §14 |
| 4 Remove localhost dependencies | §2.2 (#1, #2, #6), §16 | 13 PM2 | §15 |
| 5 Database migration | §7 | 14 Nginx | §16 |
| 6 Frontend production build | §8 | 15 Domain | §17 |
| 7 Backend production configuration | §9 | 16 HTTPS | §18 |
| 8 Socket.IO / WebSocket | §10 | 17 Security | §19 |
| 9 React Router | §11 | 18 Final testing | §20, §21 |

Each stage ends with a **stage gate**; finish one before starting the next. If a command
fails, stop at that command and read §21 with its exact message — do not apply several
fixes at once.

The prompt also asks for a 20-part final output. Its numbering and this page's differ by the
extra upload stage, so use this map:

| Prompt's section | Here | Prompt's section | Here |
| --- | --- | --- | --- |
| 1 Architecture | §1 | 11 React Router | §11 |
| 2 Technologies detected | §2, §2.1, §2.2, §2.3 | 12 PWA configuration | §12 |
| 3 Must be changed | §3 | 13 Ubuntu setup | §13 |
| 4 Must NOT be changed | §4 | 14 Nginx configuration | §16 |
| 5 Local backup | §5 | 15 PM2 configuration | §15 |
| 6 Environment variables | §6 | 16 Domain configuration | §17 |
| 7 Database migration | §7 | 17 HTTPS configuration | §18 |
| 8 Frontend build | §8 | 18 Security | §19 |
| 9 Backend deployment | §9 | 19 Testing checklist | §20 |
| 10 Socket.IO configuration | §10 | 20 Troubleshooting | §21 |
| (step 12) Upload the app | §14 | | |

---

## 1. My e-meza architecture

The real structure of this project (only folders that exist here):

```text
e-meza/
├── index.html                 # Vite entry HTML (PWA meta tags, manifest link)
├── vite.config.js             # dev server 5180 + proxy to the API on 3001
├── package.json               # scripts, dependency versions, engines.node = 20.x
├── ecosystem.config.cjs       # PM2 process definition for this deployment
├── deploy/
│   └── nginx/e-meza.conf      # Nginx site: SPA + /api + /socket.io + /uploads
├── public/                    # copied to dist/ as-is
│   ├── manifest.webmanifest
│   ├── service-worker.js
│   ├── offline.html
│   ├── icon-192.png, icon-512.png, icon.svg, favicon.svg
│   └── media/                 # header.mp4, the guest page's hero video
├── src/
│   ├── App.jsx                # React Router: "/admin/*", "/reserve", "*" (guest)
│   ├── main.jsx               # mounts React, registers the service worker
│   ├── styles.css
│   ├── components/            # Brand.jsx and shared UI
│   ├── lib/api.js             # axios instance, socketFor(), assetUrl()
│   ├── lib/sw-update.js       # registers /service-worker.js, "new version" banner
│   └── pages/                 # AdminPage, CustomerPage, ReservationPage, …
├── server/
│   ├── index.js               # THE backend entry point (Express + Socket.IO)
│   ├── db.js                  # MySQL connection pool from DATABASE_*
│   ├── setup-db.js            # npm run db:setup — creates DB, tables, migrations
│   ├── seed.js                # npm run db:seed — demo restaurant + accounts
│   ├── reset-menus.js         # one-off menu reset
│   └── schema.sql             # 23 tables, InnoDB, utf8mb4, composite FKs
├── desktop/                   # Electron shell (not part of the web deployment)
├── tests/
│   ├── audit.mjs              # 113 end-to-end API checks
│   ├── retention.mjs          # 17 retention-worker checks
│   └── safety.mjs             # refuses to run against a non-throwaway database
├── docs/                      # this guide plus hosting, install and audit reports
├── Dockerfile, render.yaml, railway.json, netlify.toml, netlify.toml
├── .env.example               # every variable, with comments
└── uploads/                   # runtime menu images (git-ignored, must persist)
```

Request flow in production:

```text
Browser / installed PWA
        │  HTTPS
        ▼
Nginx  (443)  ── static files ──▶ /var/www/e-meza/dist  (React build)
        │
        ├── /api/*       ──▶ Express 127.0.0.1:3001  ──▶ MySQL 127.0.0.1:3306
        ├── /socket.io/* ──▶ Express (WebSocket upgrade)
        └── /uploads/*   ──▶ Express (files on disk)
```

---

## 2. Technologies detected

| Component | Technology | Version (from this repo) |
| --- | --- | --- |
| Frontend | React + Vite | React 18.3.1, Vite ^6.0.7 (lockfile installs 6.4.5), `@vitejs/plugin-react` ^4.3.4 |
| Routing | React Router (`react-router-dom`) | 7.18.5 |
| Backend | Node.js + Express | Node **20.x** (`engines`), Express 4.22.3 |
| Database | MySQL (MariaDB 10.4 is what your PC runs) | MySQL 8.0+ required; `mysql2` 3.24.6 |
| API style | JSON REST under `/api/*` | — |
| Real-time | Socket.IO (server) + socket.io-client | 4.8.4 |
| PWA | Hand-written service worker + web manifest | cache `e-meza-app-v4` |
| HTTP client | Axios instance in `src/lib/api.js` (`api`, `socketFor`, `assetUrl`) | Axios 1.21.0 |
| Auth | JWT bearer tokens in `sessionStorage` (`jsonwebtoken` 9.0.3), bcryptjs 2.4.3 | 12-hour expiry |
| Uploads | `multer` 2.5.0 + `file-type` magic-byte checks, 5 MB limit | — |
| Security | `helmet`, `cors` allow-list, `express-rate-limit`, `zod` validation | — |
| Desktop (optional) | Electron 41 + electron-builder | not deployed on the server |
| Tests | Node scripts: `tests/audit.mjs`, `tests/retention.mjs` | — |

Versions are what `package-lock.json` installs today; `package.json` lists caret ranges, so
`npm ci` is what keeps them exact. Nothing here needs upgrading. The plan below installs
exactly Node 20 and MySQL 8 to match.

### 2.1 Current local commands (how it runs on your PC today)

| What | Command | What happens |
| --- | --- | --- |
| Install | `npm install` | Installs app, build and desktop packages from `package-lock.json`. |
| Database | `npm run db:setup` | Connects with `DATABASE_*` (default `root@localhost`, database `dine_and_dash`) and applies `server/schema.sql` + migrations. |
| Demo data | `npm run db:seed` | Creates the Developer Admin, one demo restaurant, its admin and 8 tables. |
| Frontend **and** backend | `npm run dev` | `concurrently` starts `node --watch server/index.js` on **3001** and `vite` on **5180**; Vite proxies `/api`, `/socket.io` (with WebSocket) and `/uploads` to 3001. |
| Frontend only | `npm run dev:web` | Vite dev server on 5180. |
| Backend only | `npm run dev:api` | Express API on 3001, restarting on file changes. |
| Production-style run | `npm run build` then `npm start` | Vite writes `dist/`; Express serves it plus the API, uploads and Socket.IO on 3001. |
| Database service | XAMPP → MySQL (MariaDB 10.4.32) | Must be running before the API starts, or every request returns `503`. |
| Tests | `npm run test:audit`, `npm run test:retention` | 113 + 17 checks; destructive, guarded (see stage 20). |
| Desktop client | `npm run desktop:dev` | Starts `npm run dev` and opens the Electron shell — not part of the web deployment. |

On the server the equivalents are: MySQL as a systemd service, `npm ci && npm run build`
once, and `pm2 start ecosystem.config.cjs` for the process that replaces `npm start`.

### 2.2 Potential deployment problems in this project

Found by reading the actual files, not assumed. Each one is addressed later in this guide;
none of them is a bug in the working local app.

| # | Where | Problem | Why it matters, in plain language |
| --- | --- | --- | --- |
| 1 | `vite.config.js` | The dev proxy hardcodes `http://localhost:3001`. | It only exists in the dev server — the production build contains no proxy at all, so this is *not* an API URL that needs changing. On the server, Nginx does the same job. Leave the file alone. |
| 2 | `server/index.js` | `WEB_ORIGIN` defaults to `http://localhost:5180`. | Left unset in production, the browser is told the site lives at localhost, so CORS and the Socket.IO origin check refuse the real domain: sign-in hangs and live orders never arrive. |
| 3 | `server/db.js`, `server/setup-db.js` | Database defaults: `localhost`, user `root`, empty password. | Convenient on your PC, unacceptable on a server. Use a dedicated user with a password that only has rights on the app's database. |
| 4 | `server/index.js` | `UPLOAD_DIR` defaults to the relative `uploads`. | A relative path depends on the process's working directory; under PM2 that is `cwd`. If it is wrong, uploads fail or images vanish on redeploy. Use an absolute, writable path. |
| 5 | `server/index.js` | In production the server **refuses to start** without `JWT_SECRET`; in development it invents a temporary key. | Without a real secret, every restart signs everybody out. With one, sessions survive restarts and deploys. |
| 6 | `src/lib/api.js` | `VITE_API_BASE_URL` is blank, so the browser calls `/api` on the same origin. | Correct for this one-host plan. If you ever split the frontend onto Vercel/Netlify, it must be set **at build time** and the API needs `WEB_ORIGIN` — that is covered in `docs/API-HOSTING.md`. |
| 7 | React Router | `/admin` and `/reserve` exist only in the browser. | A refresh asks the server for that path. Without a fallback you get a 404. Express already falls back to `index.html`; Nginx needs the `try_files` rule in `deploy/nginx/e-meza.conf`. |
| 8 | Socket.IO | WebSocket needs an HTTP upgrade handshake. | A plain proxy config silently degrades to polling or drops the socket, so the dashboard reconnects in a loop. Handled by the `location /socket.io/` block. |
| 9 | PWA (`public/service-worker.js`) | Service workers only run on HTTPS (or localhost). | Without a certificate the install button never appears and offline mode is dead. `certbot` fixes it. |
| 10 | QR codes | Generated in the browser from the current page origin. | Codes printed on `localhost` point at localhost and are useless to guests. Reprint them on the live domain. |
| 11 | `package.json` | `engines.node` is `20.x`; `file-type` is v22. | Node 18 crashes at startup. Install Node 20, not the newest release and not Ubuntu's older package. |
| 12 | Uploads | The API accepts images up to 5 MB. | Nginx's default body limit is 1 MB, so uploads would fail with `413` before reaching the app. The site config raises it to 6 MB. |
| 13 | Rate limiting | Guest actions are limited per IP; diners share the restaurant's wifi IP. | A busy room can hit the cap mid-service. `CUSTOMER_RATE_LIMIT` (default 120/min) is tunable, and `TRUST_PROXY=1` must be set so the real client IP is seen. |
| 14 | Secrets | `.env` holds the database password and JWT secret; `dist/` is served publicly. | `.env` must never be inside `dist/`, committed to Git, or readable by other users (`chmod 600`). |
| 15 | Build output | `dist/` and `node_modules/` are git-ignored. | The server must install and build for itself (`npm ci && npm run build`); uploading only the repository is correct and intended. |
| 16 | Desktop/CI | `electron` and `electron-builder` are dev dependencies (~100 MB download). | They are never needed on the server. If you build via CI, `ELECTRON_SKIP_BINARY_DOWNLOAD=1` avoids the download; `ecosystem.config.cjs` never loads them. |
| 17 | Single instance | Socket.IO rooms are in memory; uploads are one folder. | Run **one** Node process. Do not use PM2 cluster mode or multiple servers without moving uploads to object storage and adding a Socket.IO adapter. |
| 18 | Retention worker | Runs in-process at startup and every 24 h. | If the host sleeps, cleanup resumes on the next start; nothing is lost, but do not expect exact wall-clock precision. |

### 2.3 Every `localhost` / `127.0.0.1` / `http://` in the project

This is the result of searching the real files (`src/`, `server/`, `public/`, `index.html`,
`vite.config.js`, `desktop/`), not a guess. Only the two server defaults need attention, and
they are handled by `.env` in stage 6 — no source file is edited.

| File | Line | Found | What to do on the server |
| --- | --- | --- | --- |
| `vite.config.js` | 11–13 | `"http://localhost:3001"` proxy for `/api`, `/socket.io`, `/uploads` | Nothing. The dev-server proxy is not part of the build; Nginx does this job. |
| `vite.config.js` | 7 | `host: "0.0.0.0"` | Nothing. Dev server only. |
| `server/index.js` | 26 | `WEB_ORIGIN` defaults to `http://localhost:5180` | Set `WEB_ORIGIN=https://example.com` in `.env`, or CORS and Socket.IO reject the real domain. |
| `server/db.js` | 8 | `DATABASE_HOST` defaults to `localhost` | Set `DATABASE_HOST=127.0.0.1` in `.env`. |
| `server/setup-db.js` | 26 | `DATABASE_HOST` defaults to `127.0.0.1` | Nothing — it reads the same `.env` variable. |
| `public/favicon.svg`, `public/icon.svg` | 1 | `xmlns="http://www.w3.org/2000/svg"` | Nothing — that is an XML namespace, not a network request. |
| `desktop/main.js`, `desktop/configure.html` | 9, 20, 26 | Electron dev URL and an HTTPS hint string | Nothing — the desktop shell is not part of the web deployment. |

There is **no hardcoded API URL in the frontend**. `src/lib/api.js` takes its base from
`VITE_API_BASE_URL` and falls back to `/api` on the current origin, which is exactly what
lets the one-host Nginx plan work without a rebuild-time URL.

---

## 3. Things that must be changed

Only environment/configuration, never application logic:

1. **`.env` on the server** — production values for `NODE_ENV`, `JWT_SECRET`,
   `WEB_ORIGIN`, `DATABASE_*`, `UPLOAD_DIR`, `TRUST_PROXY`.
2. **Database location and credentials** — the app must point at the server's MySQL with
   a dedicated, least-privilege user instead of your PC's `root` account.
3. **`uploads/` location** — an absolute, writable, persistent path
   (`/var/www/e-meza/uploads`), owned by the user PM2 runs as.
4. **Nginx** — add the site config in `deploy/nginx/e-meza.conf` (SPA fallback, API proxy,
   WebSocket upgrade, uploads, caching) and remove the default site.
5. **Process management** — run `server/index.js` under PM2 via `ecosystem.config.cjs`, with
   `pm2 startup` so it returns after a reboot.
6. **HTTPS** — Let's Encrypt certificate for the domain. The PWA, the install button and
   iOS "Add to Home Screen" all require HTTPS.
7. **Printed QR codes** — QR images are generated in the browser from the page's own
   origin, so after deployment open **Tables & QR** on the real domain and print from
   there. Codes printed on `localhost` point at `localhost`.

## 4. Things that must NOT be changed

- **Do not rewrite or restructure the app.** No new framework, no TypeScript migration,
  no state-management library.
- **Do not change the database schema.** `npm run db:setup` applies `server/schema.sql`
  idempotently; do not edit tables or columns by hand.
- **Do not upgrade packages.** `package-lock.json` is committed; use `npm ci`, not
  `npm install` with a fresh resolution, and do not bump majors "while you are there".
- **Do not change the UI, colours (burgundy/white/charcoal), copy or routes.**
- **Do not add a payment gateway.** "Confirm paid" records a payment a staff member has
  verified in real life — that is deliberate.
- **Do not run `npm run db:seed` on the production database** unless you actually want its
  demo restaurant and `DineDash!2026`-style accounts.
- **Do not run `npm run test:audit` / `npm run test:retention` against the live database.**
  They create and delete real rows. They refuse to start unless the connected database name
  looks throwaway (`*_test`, `*_audit`, …) or `AUDIT_ALLOW` confirms it.
- **Do not set `NODE_ENV=production` while installing or building** (see stage 8) — it
  hides the build tools.
- **Do not open port 3306 or 3001 to the internet.** Nginx is the only public door.

---

## 5. Local backup

Do this before you touch anything. Nothing below deletes or rewrites your working project.

### 5.1 Copy the project folder

`[LOCAL WINDOWS PC]` — Git Bash, from the project folder:

```sh
cd "/c/Users/werner/Music/Testing F"
tar --exclude=node_modules --exclude=dist --exclude=uploads --exclude=.git \
    --exclude=.freebuff --exclude=.cloud-attachments --exclude=.env \
    -czf "/c/Users/werner/e-meza-backup-$(date +%F).tgz" .
```

What it does: creates one dated archive of the code, `public/`, `server/`, `src/`,
`deploy/` and `docs/`. The excludes are not decoration:

| Excluded | Why |
| --- | --- |
| `node_modules`, `dist`, `uploads` | Rebuildable or runtime-only; `npm ci` and `npm run build` recreate them. |
| `.git` | A repository copy inside an archive is noise; stage 5.3 handles Git properly. |
| `.freebuff` | Agent scratch space that on this machine holds a **79 MB** abandoned MySQL data file. Without this exclude the archive is 11 MB instead of 5 MB. |
| `.cloud-attachments` | Downloaded copies of the `AFGH.docx` text and screenshots. |
| `.env` | Your real database password and any `JWT_SECRET`. A backup is a file you copy to USB sticks and email to yourself — it must not carry secrets. |

PowerShell's `Compress-Archive` has no exclude option, so it would pack everything and
produce an archive of well over 100 MB.
Expected output: no error, and a file of about 5 MB (measured: 4.8 MB, 83 entries).
List it to be sure:

```sh
tar -tzf "/c/Users/werner/e-meza-backup-$(date +%F).tgz" | head
tar -tzf "/c/Users/werner/e-meza-backup-$(date +%F).tgz" | grep -x "./.env"   # expect no output
```

### 5.2 Dump the database

`[MYSQL]` — from Git Bash on your PC (your XAMPP install):

```sh
"/c/xampp/mysql/bin/mysqldump" -u root \
  --no-tablespaces --single-transaction --default-character-set=utf8mb4 \
  dine_and_dash > "C:/Users/werner/e-meza-backup-$(date +%F).sql"
```

What it does: writes a text file of every table and row — your accounts, restaurants,
menus, orders, bills and settings. Expected output: about 160 KB on this database
(measured: 162 KB), ending with:

```text
-- Dump completed on 2026-11-28 10:02:50
```

If it prints `mysqldump: command not found`, check that XAMPP is in `C:\xampp`; if it
prints `Access denied`, add `-p` and type your MySQL password.

Verify the dump is not empty — this database has 23 tables, so you should see 23 of each:

```sh
D="C:/Users/werner/e-meza-backup-$(date +%F).sql"
grep -c "INSERT INTO" "$D"     # expect 23
grep -c "^CREATE TABLE" "$D"   # expect 23
tail -1 "$D"                   # expect -- Dump completed
```

A `0` for both counts means the wrong database name was used. One multi-row `INSERT` per
table is normal for `mysqldump` — it is not a sign that rows are missing.

### 5.3 Put the code in Git

`[LOCAL WINDOWS PC]` — from the project folder, first see which repository you are in:

```sh
git rev-parse --show-toplevel
```

Run the next block only if that prints the project folder. On this machine it prints
`C:/Users/werner`, because Git was initialised in your home folder, and `git add -A` there
stages every file in your home directory — so give the project its own repository:

```sh
git init                   # skip when the project folder is already the repo root
git add -A
git commit -m "Working e-meza before production deployment"
```

`.gitignore` excludes `node_modules/`, `dist/`, `uploads/`, `.env` and `*.sql`, so no
secrets or backups are committed. To push to a private GitHub repository (useful for
uploading to the server in stage 14):

```sh
git remote add origin https://github.com/<you>/e-meza.git   # only if none exists
git branch -M main
git push -u origin main
```

### Stage gate 5

`git log --oneline -1` shows your commit, and the `.sql` file exists in
`C:\Users\werner\`. Keep both — the ZIP and the dump are your way back if anything goes
wrong.

---

## 6. Production environment variables

Two places only:

| File | Lives on | Purpose |
| --- | --- | --- |
| `/var/www/e-meza/.env` | **Ubuntu server**, next to `package.json` | Everything the API needs. Never committed. |
| (none) | — | The frontend needs **no** `.env` in this topology, because it calls `/api` on the same origin. |

`[UBUNTU SERVER]` — copy the template and fill in the values below:

```sh
cd /var/www/e-meza
cp .env.example .env
sed -i '1{/^\[TEMPLATE\]$/d}' .env    # drop the template's "[TEMPLATE]" marker line
chmod 600 .env                        # only your user (and root) can read it
```

Final contents for this deployment:

```ini
NODE_ENV=production
PORT=3001

# The exact public origin, no trailing slash, no path.
WEB_ORIGIN=https://example.com

# 48+ random characters. Generate with the command below.
JWT_SECRET=PASTE_GENERATED_SECRET_HERE

DATABASE_HOST=127.0.0.1
DATABASE_PORT=3306
DATABASE_NAME=emeza
DATABASE_USER=emeza
DATABASE_PASSWORD=PASTE_DB_PASSWORD_HERE
DATABASE_SSL=false
DATABASE_SSL_VERIFY=false
DATABASE_POOL_SIZE=10

UPLOAD_DIR=/var/www/e-meza/uploads

TRUST_PROXY=1
LOGIN_RATE_LIMIT=20
CUSTOMER_RATE_LIMIT=120

# Leave both blank on the server.
DEMO_ADMIN_PASSWORD=
DEMO_RESTAURANT_ADMIN_PASSWORD=
VITE_API_BASE_URL=
AUDIT_ALLOW=
```

The same file in both environments, for comparison:

| Variable | Development (the `.env.example` defaults) | Production |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` |
| `PORT` | `3001` | `3001` |
| `WEB_ORIGIN` | `http://localhost:5180` | `https://example.com` |
| `JWT_SECRET` | empty — a temporary key is generated at each start | 48+ random characters, **required** |
| `DATABASE_HOST` | `localhost` | `127.0.0.1` |
| `DATABASE_NAME` | `dine_and_dash` | `emeza` |
| `DATABASE_USER` / `_PASSWORD` | `root` / empty (XAMPP) | `emeza` / long random password |
| `DATABASE_SSL` | `false` | `false` (MySQL is on the same machine) |
| `UPLOAD_DIR` | `uploads` (relative) | `/var/www/e-meza/uploads` (absolute) |
| `TRUST_PROXY` | unset | `1` |
| `DEMO_ADMIN_PASSWORD`, `DEMO_RESTAURANT_ADMIN_PASSWORD` | demo values | empty |
| `VITE_API_BASE_URL` | empty | empty (same origin) |
| `AUDIT_ALLOW` | set only for test runs | empty |

Why each one matters:

| Variable | Effect if wrong |
| --- | --- |
| `NODE_ENV=production` | Without it the server runs in development mode and a missing `JWT_SECRET` is silently replaced with a temporary key. |
| `JWT_SECRET` | **The server refuses to start in production without it.** With it, sessions survive restarts and deploys. |
| `WEB_ORIGIN` | Must match `https://example.com` exactly (no trailing slash). Wrong value blocks CORS and Socket.IO, so sign-in appears to hang and live orders never arrive. |
| `DATABASE_*` | Wrong values make every request return `503` "The restaurant database is unavailable". |
| `UPLOAD_DIR` | Must exist, be writable and be included in your backups; otherwise menu photos 404 or disappear. |
| `TRUST_PROXY=1` | Tells Express to read the real client IP from Nginx's `X-Forwarded-For`, so rate limits apply per guest instead of to everyone at once. |
| `CUSTOMER_RATE_LIMIT` | 120 guest actions per minute per IP. Every diner on the restaurant wifi shares one public IP, so raise it for large venues. |

Generate the secret `[UBUNTU SERVER]`:

```sh
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Expected output: one random-looking line of ~64 characters. Paste it after `JWT_SECRET=`.
Never paste it into chat, email or a screenshot.

**What may reach the browser:** only `VITE_API_BASE_URL`, and only at build time. In this
same-origin deployment it stays blank. `JWT_SECRET` and every `DATABASE_*` value are
server-only and must never appear in `src/`, `public/` or `dist/`.

### Stage gate 6

`.env` exists on the server, is `600`, and contains a real `JWT_SECRET`. Do not start the
app yet — the database comes next.

---

## 7. Database migration

### 7.1 Identify the local database

`[MYSQL]` — on your PC:

```sh
"/c/xampp/mysql/bin/mysql" -u root -e "SHOW DATABASES;"
```

The app's database is `dine_and_dash` (from `DATABASE_NAME` in your local `.env`). Confirm
how big it is:

```sh
"/c/xampp/mysql/bin/mysql" -u root -e \
  "SELECT table_schema, COUNT(*) AS tables, ROUND(SUM(data_length+index_length)/1024/1024,2) AS mb
   FROM information_schema.tables WHERE table_schema='dine_and_dash' GROUP BY table_schema;"
```

### 7.2 Export it

`[LOCAL WINDOWS PC]`, Git Bash — same command as stage 5.2:

```sh
"/c/xampp/mysql/bin/mysqldump" -u root \
  --no-tablespaces --single-transaction --default-character-set=utf8mb4 \
  dine_and_dash > e-meza-export.sql
```

`--single-transaction` takes a consistent snapshot without locking the app, so you can
keep using e-meza while it runs.

### 7.3 Install MySQL and create the database

`[UBUNTU SERVER]`:

```sh
sudo apt install -y mysql-server
sudo systemctl enable --now mysql
sudo mysql_secure_installation
```

Answer the prompts: set a root password, remove anonymous users, disallow remote root
login, remove the test database, reload privileges. Expected output ends with
`All done!`.

`[MYSQL]` — log in as the MySQL administrator (on Ubuntu, `sudo mysql` uses the
`auth_socket` plugin, so no password is asked):

```sh
sudo mysql
```

```sql
CREATE DATABASE emeza CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'emeza'@'localhost' IDENTIFIED BY 'A-LONG-RANDOM-PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE ON emeza.* TO 'emeza'@'localhost';
FLUSH PRIVILEGES;
```

What each line does: creates the database with full Unicode support; creates a database
account that can only connect from the same machine (never the internet); grants only the
four data permissions the running app needs; `FLUSH PRIVILEGES` makes MySQL re-read its
permission tables. Expected output: `Query OK` for each.

For the **import and schema migration** the account needs DDL rights for a moment. Grant
them now and remove them at the end of this stage:

```sql
GRANT CREATE, ALTER, INDEX, REFERENCES, DROP ON emeza.* TO 'emeza'@'localhost';
FLUSH PRIVILEGES;
```

Check the grants:

```sql
SHOW GRANTS FOR 'emeza'@'localhost';
```

### 7.4 Import the data

`[LOCAL WINDOWS PC]` — upload the dump, then import it on the server:

```sh
scp e-meza-export.sql <user>@<server-ip>:/tmp/
```

`[UBUNTU SERVER]`:

```sh
mysql -u emeza -p emeza < /tmp/e-meza-export.sql
```

What it does: recreates every table and row from your PC inside `emeza`. Expected output:
nothing at all on success (silence is good), or a few harmless
`mysqldump: Error 1227` privilege warnings. If you see `ERROR 1044/1142`, your user is
missing a grant — repeat 7.3 as `root`. If you see `ERROR 1049 Unknown database`, the
database name after `-p` is wrong.

MariaDB 10.4 dumps import into MySQL 8 cleanly in practice. If one statement complains
about a collation or a `/*!…*/` comment, delete that single line from
`/tmp/e-meza-export.sql` and re-run.

Verify:

```sh
mysql -u emeza -p emeza -e "SHOW TABLES; SELECT COUNT(*) AS users FROM users;"
```

Expect 23 tables and the same user count as your PC.

### 7.5 Apply the app's own migrations

`[UBUNTU SERVER]`, after the code is uploaded (stage 14) and while the temporary DDL
grants are still in place:

```sh
cd /var/www/e-meza
npm run db:setup
```

What it does: connects using `DATABASE_*`, creates anything missing, applies column/enum
migrations and prints how many tables are ready. `server/setup-db.js` loads `.env` itself
(its first line is `import "dotenv/config"`), so nothing needs exporting into the shell
first. Expected output: `Database "emeza" is ready with 23 tables.` It is idempotent, so
it is safe to run again after a future update. If it prints `ER_ACCESS_DENIED_ERROR`, the
password in `.env` and the one you set in 7.3 differ; if it prints `ECONNREFUSED`, MySQL
is not running (`sudo systemctl status mysql`).

### 7.6 Test the connection, then tighten it

```sh
mysql -u emeza -p -h 127.0.0.1 emeza -e "SELECT 1;"
```

Expect a `1` row. Then remove the schema rights you no longer need:

```sql
REVOKE CREATE, ALTER, INDEX, REFERENCES, DROP ON emeza.* FROM 'emeza'@'localhost';
FLUSH PRIVILEGES;
```

Re-grant them temporarily whenever you run `db:setup` after a future schema change.

Also confirm MySQL listens only locally `[UBUNTU SERVER]`:

```sh
sudo ss -lntp | grep 3306
```

Expect `127.0.0.1:3306` — not `0.0.0.0:3306`. If it shows all interfaces, set
`bind-address = 127.0.0.1` in `/etc/mysql/mysql.conf.d/mysqld.cnf` and
`sudo systemctl restart mysql`.

### Stage gate 7

`SELECT COUNT(*) FROM users;` on the server returns your local user count, and
`npm run db:setup` printed `Database "emeza" is ready with 23 tables.`

---

## 8. Frontend production build

The build needs Vite, React and the plugins, which live in `devDependencies`. So **do not
export `NODE_ENV=production` before installing or building** — it makes npm skip those
packages and the build fails with `vite: not found`.

### 8.1 Build on the server (recommended)

`[UBUNTU SERVER]`, from `/var/www/e-meza`, after the stage 14 upload:

```sh
npm ci                 # exact versions from package-lock.json
npm run build          # vite build -> dist/
```

`npm ci` is the safe form of `npm install`: both install the dependencies, but `npm install`
may re-resolve versions and rewrite `package-lock.json`, while `npm ci` installs exactly
what is locked and fails loudly if the two files disagree. The build itself is
`npm run build`, which runs `vite build` from `package.json`.

Expected output on this project (the hashes change on every build):

```text
dist/index.html                   1.29 kB │ gzip:   0.59 kB
dist/assets/index-<hash>.css    136.66 kB │ gzip:  25.30 kB
dist/assets/index-<hash>.js      48.18 kB │ gzip:  15.61 kB
dist/assets/index-<hash>.js     875.28 kB │ gzip: 212.89 kB
(!) Some chunks are larger than 500 kB after minification. …
✓ built in 14.87s
```

The `Some chunks are larger than 500 kB` note is Vite's size warning, not an error — the
build succeeded. Code splitting is a future optimisation, not part of this deployment.

`npm ci` prints `added <number> packages` (this lockfile resolves 555 entries, Electron
included) and must not print `npm ERR!`. If it does, the
`package-lock.json` and `package.json` disagree — do not "fix" it by running
`npm install`; re-upload the repository as-is.

### 8.2 Verify the generated files

```sh
ls dist
ls dist/assets | head
test -f dist/service-worker.js && test -f dist/manifest.webmanifest && echo "PWA files present"
```

You must see `index.html`, an `assets/` folder with hashed filenames, plus
`service-worker.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png` and
`offline.html` (Vite copies `public/` into `dist/`). If the PWA files are missing, you
built from the wrong directory.

### 8.3 Test the build locally before uploading (recommended)

`[LOCAL WINDOWS PC]`. **Stop `npm run dev` first** — `npm start` needs port 3001, and the
dev API already holds it, so starting both gives `EADDRINUSE :3001` and you end up testing
the dev server by mistake. Find and stop the dev processes:

```sh
netstat -ano | grep -w LISTENING | grep -E ":3001|:5180"   # note the PIDs
taskkill //F //T //PID <pid>                               # repeat for each
netstat -ano | grep -w LISTENING | grep -E ":3001|:5180"   # expect no output
```

Then build and start the production server:

```sh
npm run build
npm start
```

Expected output — note `(development)` because your local `.env` says so; the only real
differences on the server are `production`, `https://example.com` and
`Session secret: from JWT_SECRET`:

```text
JWT_SECRET is unset; using an ephemeral development key. Sessions will reset when the API restarts.
E-Meza server listening on port 3001 (development)
  Allowed web origins: http://localhost:5180
  Static app: C:\Users\werner\Music\Testing F\dist
  Uploads: C:\Users\werner\Music\Testing F\uploads
  Session secret: ephemeral development key
```

Open <http://localhost:3001> — the whole app loads from `dist/` with the API on the same
origin, which is exactly the topology Nginx will expose. What a correct run looks like
(all measured on this project):

| Check | Command | Expected |
| --- | --- | --- |
| API up | `curl -s localhost:3001/api/health` | `{"status":"ok"}` |
| App shell | `curl -s -o /dev/null -w "%{http_code}" localhost:3001/admin` | `200` |
| SPA fallback | `curl -s -o /dev/null -w "%{http_code}" localhost:3001/reserve` | `200` (serves `index.html`, not 404) |
| Real API call | `curl -s -o /dev/null -w "%{http_code}" localhost:3001/api/public/restaurants` | `200` |
| Sign-in | `curl -s -X POST localhost:3001/api/auth/login -H "Content-Type: application/json" -d '{"email":"admin@dineanddash.local","password":"DineDash!2026"}'` | JSON containing `"token":"eyJ…"` |
| Service worker | `curl -sI localhost:3001/service-worker.js \| grep -i cache-control` | `Cache-Control: no-cache` |
| Socket.IO | `curl -s "localhost:3001/socket.io/?EIO=4&transport=polling"` | starts with `0{"sid":…` |

A `404` from `/api/…` only means that path does not exist (routes are `/api/public/…`,
`/api/admin/…`, `/api/platform/…`, `/api/customer/…`). A missing file under `/uploads/`
returns `200` with the HTML shell locally, because Express falls through to the SPA
handler; behind Nginx the `/uploads/` block answers `404` instead. Neither affects the
deployment.

Stop it with `Ctrl+C` and start `npm run dev` again for normal development.

### 8.4 Remove build-only packages (optional, saves disk)

Only after a successful build:

```sh
npm prune --omit=dev
```

The app runs from `dist/` and the production dependencies in `server/`, so Vite, Electron
and electron-builder are no longer needed on the server. Keep them if you want to rebuild
on the server after a future update; `npm ci` restores them.

### Stage gate 8

`dist/index.html` exists, `dist/service-worker.js` exists, and the build printed
`✓ built in …` with no errors.

---

## 9. Backend production configuration

**Entry point: `server/index.js`.** Nothing else needs creating.

### 9.1 Dependencies

`npm ci` in stage 8.1 already installed everything, so there is nothing to install here.
The API needs only runtime packages: express, mysql2, socket.io, jsonwebtoken, bcryptjs,
multer, zod, helmet, cors, express-rate-limit, cookie-parser, dotenv, file-type.

### 9.2 `.env`

Set as described in stage 6. The API reads it with `dotenv` from the current working
directory, which is why PM2's `cwd` must be `/var/www/e-meza`.

### 9.3 CORS

Already handled by `server/index.js`: it allow-lists exactly the origins in `WEB_ORIGIN`
and enables credentials. In this one-host topology the browser calls the same origin, so
CORS is not even exercised — set `WEB_ORIGIN=https://example.com` anyway so Socket.IO's
handshake check passes. To serve both `example.com` and `www.example.com`, write
`WEB_ORIGIN=https://example.com,https://www.example.com`.

### 9.4 Database

`server/db.js` builds the pool from `DATABASE_*` and sets the connection timezone to `Z`,
so all retention cutoffs and timestamps are UTC regardless of the server's local time.

### 9.5 API routes

Nothing to configure. They are mounted on the same Express app under `/api/*`, and
`GET /api/health` returns `{"status":"ok"}`.

### 9.6 File uploads

`POST /api/admin/upload` writes into `UPLOAD_DIR` with random filenames after checking the
MIME type and the file's magic bytes, 5 MB maximum. Prepare the folder now
`[UBUNTU SERVER]`:

```sh
mkdir -p /var/www/e-meza/uploads
chmod 755 /var/www/e-meza/uploads
```

The API must be able to write there — it runs as the same user PM2 runs as, so if you
follow stage 15 there is nothing more to do. Uploaded files are served from `UPLOAD_DIR`
by Express, and in this deployment also directly by the Nginx `/uploads/` block, which
replies `404` for a missing file.

### 9.7 Socket.IO

Enabled automatically; it shares the same HTTP server and port. See stage 10 for what
Nginx needs.

### 9.8 Start and test the API by hand first

`[UBUNTU SERVER]`:

```sh
cd /var/www/e-meza
npm start
```

Expected output:

```text
E-Meza server listening on port 3001 (production)
  Allowed web origins: https://example.com
  Static app: /var/www/e-meza/dist
  Uploads: /var/www/e-meza/uploads
  Session secret: from JWT_SECRET
```

Then, in a **second** terminal on the server:

```sh
curl -s http://127.0.0.1:3001/api/health      # {"status":"ok"}
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3001/admin   # 200
```

Stop the manual server with `Ctrl+C` — PM2 takes over in stage 15.

**Common startup errors**

| Message | Cause and fix |
| --- | --- |
| `JWT_SECRET must be set …` | `NODE_ENV=production` without `JWT_SECRET`. Fill it in `.env`. |
| `EADDRINUSE :3001` | An old process still holds the port: `sudo ss -lntp \| grep 3001`, then `pm2 delete emeza-api` or kill that PID. |
| `Uploads folder … could not be created` | `UPLOAD_DIR` is not writable; create it and check ownership. The API keeps running but uploads fail. |
| `503` on every request | MySQL is down or `DATABASE_*` is wrong — see stage 7.6. |

### Stage gate 9

`/api/health` returns `{"status":"ok"}` and `Session secret: from JWT_SECRET` was printed.

---

## 10. Socket.IO / WebSocket support

**Yes, e-meza uses Socket.IO.** It powers the live order board, the guest order-status
tracker, service-request and bill-request pop-ups, kitchen display refreshes and the
per-user notification centre.

```text
Browser (socket.io-client)
        │  wss://example.com/socket.io/?EIO=4&transport=websocket
        ▼
Nginx  location /socket.io/  →  Upgrade: websocket, Connection: upgrade
        │  http://127.0.0.1:3001
        ▼
Node.js + Socket.IO (rooms per restaurant, per dining session, per user)
        │
        ▼
MySQL (source of truth; events are emitted after commit)
```

The Nginx block that makes this work is already in `deploy/nginx/e-meza.conf`:

```nginx
location /socket.io/ {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;   # idle sockets stay open
    proxy_buffering off;
}
```

Every line matters: without `proxy_http_version 1.1` and the `Upgrade` headers the
handshake is downgraded to long-polling; without the long `proxy_read_timeout`, Nginx cuts
an idle socket after 60 seconds and the dashboard visibly reconnects in a loop.

There is **no separate Socket.IO server to deploy** and no extra port to open. One Node
process, one port, one domain.

### Test it after deployment

`[BROWSER]`, signed in as restaurant staff:

1. Open the dashboard → **Orders**, and leave the tab open.
2. In a second browser/phone, open a table QR link and place an order.
3. The order must appear in the open dashboard within a second, with a notification sound
   if you enabled one in **Settings**.
4. Browser DevTools → **Network** → filter `socket.io`: you should see one connection to
   `wss://example.com/socket.io/?EIO=4&transport=websocket` with status `101 Switching
   Protocols`. Repeated `200` polling requests mean the upgrade failed — re-check the
   `Upgrade`/`Connection` headers and that you reloaded Nginx.
5. Accept a service request and watch the guest screen change to "handled".

### Stage gate 10

Status `101` on the `socket.io` request and a live order appears without refreshing.

---

## 11. React Router configuration

Routes in `src/App.jsx`:

| Path | Screen |
| --- | --- |
| `/` (with optional `?qr=<table-uuid>`) | Guest menu and table session |
| `/reserve` | Reservation booking and lookup |
| `/admin/*` | Staff dashboard. Its sections (Overview, Orders, Kitchen display, Tables & QR, Menu, Billing, Reservations, Customers, Reports, Settings) are React state inside the page, so a deep link always opens the dashboard shell and a refresh returns you to Overview — the sign-in is preserved. |
| anything else | Guest page (catch-all route) |

Only `/`, `/reserve` and `/admin/*` are real URL paths, which is exactly why the SPA
fallback below is enough for every one of them.

That also answers the deployment prompt's example paths (`/login`, `/dashboard`,
`/orders`, `/menu`, `/settings`): they are **not** separate URLs in e-meza. Sign-in is a
form inside `/admin`, and Orders, Menu and Settings are sections of that page held in React
state. Nothing needs adding; the three routes above are the complete routing table, and all
three are covered by the same `try_files` fallback.

These paths exist only in the browser. A hard refresh sends the request to Nginx, which
must answer with `index.html`, not a 404. That is the `try_files` rule in
`deploy/nginx/e-meza.conf`:

```nginx
location / {
    try_files $uri $uri/ /index.html;
}
```

What it means: try the real file on disk, then the directory, and otherwise return the
single-page app shell so React Router can take over. `/api/*`, `/socket.io/*`,
`/uploads/*` and `/assets/*` have their own, more specific `location` blocks, so they are
never swallowed by this fallback.

Express also has the same fallback (`app.get("*")` → `dist/index.html`) for the
`npm start`-without-Nginx test in stage 8.3.

### Test it

`[BROWSER]`: open `https://example.com/admin`, press `F5`. The login form must appear, not
`404 Not Found`. Repeat for `/reserve` and for a real QR link such as
`https://example.com/?qr=<uuid>`.

### Stage gate 11

Refreshing `/admin`, `/reserve` and a QR link each return `200` and render the app
(`curl -s -o /dev/null -w "%{http_code}\n" https://example.com/admin` → `200`).

---

## 12. PWA

The app is a real PWA, implemented without a framework plugin:

| Requirement | Where | Status |
| --- | --- | --- |
| Manifest | `public/manifest.webmanifest` → served as `/manifest.webmanifest` | name, short name, `start_url: /?source=pwa`, `scope: /`, `display: standalone`, theme `#232022`, background `#171416`, 192/512 icons (one `maskable`), shortcuts for "Scan a table" and "Staff dashboard" |
| Service worker | `public/service-worker.js` → `/service-worker.js`, registered by `src/lib/sw-update.js` | cache `e-meza-app-v4`: precaches the shell while the browser is idle, serves static assets from cache, never caches `/api` or Socket.IO traffic |
| Icons | `public/icon-192.png`, `public/icon-512.png`, `public/icon.svg`, `public/favicon.svg` | present |
| Offline page | `public/offline.html` | shown when a navigation has no cached shell |
| HTTPS requirement | enabled in stage 18 | service workers only run on HTTPS or `localhost` |
| Caching rules | `docs/DEPLOYMENT.md` §7 | `index.html` and `service-worker.js` are `no-cache`; `/assets/*` are immutable for a year |
| Production paths | all absolute (`/manifest.webmanifest`, `/icon-192.png`, `/service-worker.js`) | correct for a domain-root deployment |

Changes required for production: **none in code**. Two operational notes:

1. If you later edit anything inside `public/`, bump `CACHE_NAME` in
   `public/service-worker.js` (`e-meza-app-v4` → `v5`) and redeploy, otherwise installed
   clients keep the old files. The app then shows its "A new version is ready — Refresh
   now" banner.
2. If you deploy under a subpath instead of the domain root, every one of those absolute
   paths would break — this plan deploys at the root, which is what the manifest declares.

### Test it

`[BROWSER]`, on HTTPS:

1. Chrome/Edge: the install icon appears in the address bar, or use sidebar → **Install
   app**. It opens in its own window without browser chrome.
2. Android Chrome: menu → **Add to Home screen** / **Install app**.
3. iPhone/iPad Safari: **Share → Add to Home Screen** (iOS does not offer a prompt; the app
   shows the manual steps).
4. DevTools → **Application → Service Workers**: one worker, status *activated*. Under
   **Manifest**, the name, icons and start URL load without errors.
5. Load the guest menu, go offline (DevTools → Network → Offline), reload: the previously
   loaded menu is readable and ordering controls report that a connection is required.
   Nothing is queued for later submission.

### Stage gate 12

The install control produces a standalone window, and DevTools shows an activated service
worker with a valid manifest.

---

## 13. Ubuntu setup

Assumes a fresh Ubuntu 22.04 or 24.04 LTS server you reach over SSH as a user with `sudo`.
These versions are chosen to match the app: Node 20 (its `engines` field) and MySQL 8.

### 13.1 Update the system

`[UBUNTU SERVER]`:

```sh
sudo apt update
sudo apt upgrade -y
```

`apt update` refreshes the list of available packages; `apt upgrade` installs security
fixes. Expect a few minutes of output ending with `done`. If it stops on a purple
"Daemons using outdated libraries" screen, press `Enter` to accept the defaults.

### 13.2 Install the basics

```sh
sudo apt install -y curl git ufw nginx mysql-server
```

Installs the web server, the database, Git and the firewall in one step. Inside this list,
`ufw` is Ubuntu's firewall front-end.

### 13.3 Node.js 20

Do **not** install `nodejs` from Ubuntu's own repository — it ships an older version and
`file-type` v22 will fail at startup.

```sh
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node -v      # expect v20.x.x
npm -v       # expect 10.x
```

The first command adds NodeSource's package list for the 20.x line; the second installs
it. If `node -v` prints 18 or 22, run `sudo apt remove -y nodejs` and repeat.

### 13.4 MySQL 8

Installed in 13.2. Confirm it is current:

```sh
sudo systemctl enable --now mysql
mysql --version       # expect mysql  Ver 8.0.x
```

### 13.5 PM2

```sh
sudo npm install -g pm2
pm2 -v                # expect 5.x
```

`-g` installs it globally so it can manage your app and start on boot.

### 13.6 Firewall

```sh
sudo ufw allow OpenSSH
sudo ufw allow "Nginx Full"
sudo ufw enable
sudo ufw status
```

Opens SSH (22) and the web ports (80/443) and nothing else. Type `y` when warned that the
command may disrupt SSH — you allowed OpenSSH first, so you stay connected. **Never** run
`ufw allow 3001` or `3306`: the API and database must stay private behind Nginx.

Expected `ufw status`: `Status: active` with the three rules and `Nginx Full` covering both
80 and 443.

### 13.7 Create the app directory

```sh
sudo mkdir -p /var/www/e-meza
sudo chown -R "$USER":"$USER" /var/www/e-meza
```

Keeps the code outside `/root` and owned by your login, so `npm`, `git` and PM2 work
without `sudo`.

### Stage gate 13

`node -v` → `v20.x`, `mysql --version` → `8.0.x`, `pm2 -v` → `5.x`, `sudo ufw status` →
active, and `/var/www/e-meza` exists and is owned by you.

---

## 14. Upload the application

### Recommended: Git

`[UBUNTU SERVER]` (needs the repository from stage 5.3; a private repo needs a deploy key or
a personal access token):

```sh
cd /var/www/e-meza
git clone https://github.com/<you>/e-meza.git .
npm ci
npm run build
```

The `.` clones *into* the current directory. Updates later become
`git pull && npm ci && npm run build && pm2 restart emeza-api`.

### Alternative: SCP/SFTP from Windows

`[LOCAL WINDOWS PC]`, Git Bash, from the project folder — upload the code without the
heavy, machine-specific folders:

```sh
tar --exclude=node_modules --exclude=dist --exclude=uploads --exclude=.git \
    --exclude="*.sql" --exclude="*.mp4" -czf emeza-src.tgz .
scp emeza-src.tgz <user>@<server-ip>:/tmp/
```

`[UBUNTU SERVER]`:

```sh
cd /var/www/e-meza && tar -xzf /tmp/emeza-src.tgz
```

Expect `npm ci` to print `added … packages`. If `tar` reports `Cannot open: No such file`,
the upload did not finish — re-run `scp` and watch for a password prompt.

### Directory structure that should exist on the server

```text
/var/www/e-meza/
├── .env                     # production values, chmod 600
├── package.json, package-lock.json
├── ecosystem.config.cjs
├── deploy/nginx/e-meza.conf
├── server/                  # index.js, db.js, schema.sql, ...
├── src/                     # React source (not served; the build is)
├── public/
├── dist/                    # npm run build output — what Nginx serves
├── uploads/                 # menu images, writable, backed up
└── node_modules/
```

### Stage gate 14

`ls /var/www/e-meza` shows `.env`, `server/`, `dist/` and `node_modules/`, and
`npm run db:setup` already succeeded against this copy (stage 7.5).

---

## 15. PM2 configuration

The repository ships `ecosystem.config.cjs`, which starts the real entry point
`server/index.js` in fork mode with one instance. Written by hand, the same start would be
`pm2 start server/index.js --name emeza-api --cwd /var/www/e-meza`, but that loses the
`NODE_ENV`, `PORT` and restart-backoff settings the file carries — so use the file.

`[UBUNTU SERVER]`, from `/var/www/e-meza`:

```sh
pm2 start ecosystem.config.cjs
```

Expected output: a small table with `emeza-api`, mode `fork`, status `online`, and a
restart count of `0`.

```sh
pm2 status
```

`online` and `↺ 0` — a climbing restart count means it is crash-looping; read the logs.

```sh
pm2 logs emeza-api --lines 50
```

Look for `E-Meza server listening on port 3001 (production)` and
`Session secret: from JWT_SECRET`.

```sh
pm2 save
```

Writes the current process list to `~/.pm2/dump.pm2` so PM2 knows what to restart.

```sh
pm2 startup
```

Prints one `sudo env PATH=… pm2 startup systemd -u <user> --hp /home/<user>` line — **copy
and run that exact line**. Then `pm2 save` again. This is what makes the API come back
after a reboot; `pm2 save` alone does not.

Everyday commands:

| Command | Use |
| --- | --- |
| `pm2 status` | Is it online, how many restarts, memory use |
| `pm2 logs emeza-api` | Live logs (`Ctrl+C` leaves the log view, not the app) |
| `pm2 restart emeza-api` | After changing `.env` or pulling new code |
| `pm2 reload emeza-api` | Zero-downtime-ish restart of the same single process |
| `pm2 stop emeza-api` / `pm2 delete emeza-api` | Stop / remove it from the list |
| `pm2 monit` | Live CPU/memory/log dashboard |
| `pm2 flush` | Clear log files to reclaim disk |

`.env` changes require `pm2 restart emeza-api` — PM2 does not watch the file.

### Prove the reboot works

`[UBUNTU SERVER]`:

```sh
sudo reboot
```

Reconnect after ~30 seconds and run:

```sh
pm2 status
curl -s http://127.0.0.1:3001/api/health
```

The process must be `online` and health must answer **without you starting anything**.

### Stage gate 15

After a reboot, `pm2 status` shows `emeza-api` online with 0 restarts and the health check
answers.

---

## 16. Nginx configuration

`[UBUNTU SERVER]`:

```sh
sudo cp /var/www/e-meza/deploy/nginx/e-meza.conf /etc/nginx/sites-available/e-meza
sudo ln -s /etc/nginx/sites-available/e-meza /etc/nginx/sites-enabled/e-meza
sudo rm -f /etc/nginx/sites-enabled/default
```

The first command installs the site; the second enables it; the third removes Ubuntu's
placeholder page, which would otherwise answer `example.com` first.

The file has no `listen 443` / `ssl_certificate` lines yet on purpose: the certificate does
not exist before stage 18, and Nginx refuses to start with `ssl` and no certificate. This
way `nginx -t` passes now and Certbot upgrades the site in place later.

Now replace the domain placeholder:

```sh
sudo nano /etc/nginx/sites-available/e-meza
```

Change the single `server_name example.com www.example.com;` line to your real domain
(drop `www.` if you have no `www` record). Save with `Ctrl+O`, `Enter`, `Ctrl+X`.

Check and reload:

```sh
sudo nginx -t
sudo systemctl reload nginx
```

`nginx -t` must print:

```text
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

If it prints an error instead, the message names the line: usually a missing `;` or a
`server_name` you edited. Fix that line and run `sudo nginx -t` again — never reload with a
failing test.

What each important part of the file does:

| Block | Purpose |
| --- | --- |
| `listen 80` (Certbot turns it into HTTPS + a redirect in stage 18) | The site answers on plain HTTP first, so it can be tested before a certificate exists. |
| `root /var/www/e-meza/dist` | Serves the React build directly from disk — Node never handles static files, so pages load fast. |
| `client_max_body_size 6m` | Allows a 5 MB menu photo plus multipart overhead so the API, not Nginx, returns the friendly size error. |
| `location /api/` | Proxies API calls to Express, forwarding each guest's real IP so rate limits count per guest. |
| `location /socket.io/` | WebSocket upgrade (stage 10). |
| `location /uploads/` | Menu images from `UPLOAD_DIR`, cached 7 days. |
| `location /assets/` | Hashed bundles, immutable for a year. |
| `location = /index.html`, `= /service-worker.js`, `= /manifest.webmanifest` | `no-cache`, so a deploy is picked up immediately instead of serving a stale app. |
| `location /` with `try_files … /index.html` | React Router refresh support (stage 11). |
| `gzip` | Compresses HTML/CSS/JS/JSON/SVG — the main bundle drops from ~875 kB to ~213 kB over the wire. |

### Test it now, before HTTPS

`[UBUNTU SERVER]` — Nginx matches on the `Host` header, so ask it for the domain by name:

```sh
curl -s -o /dev/null -w "%{http_code}\n" -H "Host: example.com" http://127.0.0.1/            # 200
curl -s -o /dev/null -w "%{http_code}\n" -H "Host: example.com" http://127.0.0.1/api/health  # 200
```

Both `200` means Nginx found `dist/` and reached the API. Nothing here needs DNS yet;
that is stage 17.

### Stage gate 16

`sudo nginx -t` is successful, `sudo systemctl status nginx` is `active (running)`, and
`curl -s -o /dev/null -w "%{http_code}\n" -H "Host: example.com" http://127.0.0.1/`
returns `200`.

---

## 17. Domain configuration

You need a domain and one DNS record. If you do not own one yet, buy any `.com`/`.co`/`.ke`
name from a registrar; nothing else in this plan depends on the registrar.

```text
Registrar DNS            Ubuntu server              Nginx                 e-meza
example.com  ──A record──▶  203.0.113.10  ──:443──▶  server_name  ──▶  dist/ + :3001
```

| Type | Name | Value | TTL |
| --- | --- | --- | --- |
| `A` | `@` (the bare domain) | your server's public IPv4 | 300–3600 |
| `A` | `www` | the same IPv4 (optional) | 300–3600 |
| `AAAA` | `@` | only if your server has a real IPv6 address; otherwise **do not add one** | — |

Find the server IP `[UBUNTU SERVER]`:

```sh
curl -4 -s https://ifconfig.me ; echo
```

Add the records in your registrar's DNS panel. Nothing else is needed — no CNAME, no MX.
If the server is behind Cloudflare, set the record to **DNS only** (grey cloud) until the
certificate in stage 18 has been issued, then you may enable the proxy.

Check propagation from your PC `[LOCAL WINDOWS PC]`:

```sh
nslookup example.com
```

Expect `Address: 203.0.113.10` (your server IP). DNS can take from a minute to a few hours.
If it still shows an old or unrelated address after an hour, re-check the record's name and
that you edited the right zone.

### Stage gate 17

`nslookup example.com` returns your server's IP from your own PC. Do not continue to HTTPS
until it does — Certbot validates the domain by connecting to it.

---

## 18. HTTPS configuration

`[UBUNTU SERVER]`:

```sh
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d example.com -d www.example.com
```

The first line installs Certbot and its Nginx plugin; the second requests a free
Let's Encrypt certificate for both names, proves you control the domain, then rewrites the
site installed in stage 16: it adds `listen 443 ssl`, the two `ssl_certificate` lines and a
port-80 block that redirects to HTTPS. Your `location` blocks are untouched.

Answer the prompts:

- Email address: yours — used for expiry warnings.
- Agree to the terms: `A`.
- Share your email with EFF: optional, `N` is fine.
- Redirect HTTP to HTTPS: choose **2 (Redirect)**.

Verify it rewrote the file: `sudo nginx -t` still passes, and
`curl -sI http://example.com | head -n 1` answers `301`. If HTTP keeps answering `200`,
add the redirect explicitly:
`sudo certbot --nginx --redirect -d example.com -d www.example.com`.

Expected output ends with `Congratulations! You have successfully enabled HTTPS` and
`Your certificate and chain have been saved at: /etc/letsencrypt/live/example.com/…`.

If the `www` record does not exist, request only `-d example.com`; otherwise Certbot fails
with `Challenge failed for domain www.example.com`.
Verify renewal works (certificates last 90 days; this test uses the staging path and does
not consume a real attempt):

```sh
sudo certbot renew --dry-run
```

Expect `Congratulations, all simulated renewals succeeded`. Certbot installs a systemd
timer, so no cron job is needed.

Test from your PC `[LOCAL WINDOWS PC]`:

```sh
curl -sI https://example.com | head -n 1        # 200 (plus the padlock in a browser)
curl -sI http://example.com | head -n 3         # 301 → https://example.com/
curl -s https://example.com/api/health          # {"status":"ok"}
```

### How HTTPS affects the rest of the app

- **API calls:** the browser calls `https://example.com/api/...` on the same origin. Nothing
  in the code changes, and mixed-content blocking can never trigger because there is no
  `http://` URL anywhere in the build.
- **CORS:** same origin, so it is not exercised. `WEB_ORIGIN` must still say
  `https://example.com` (not `http://`) or Socket.IO's origin check rejects the handshake.
- **Socket.IO:** the client automatically uses `wss://` on an HTTPS page. No configuration.
- **PWA:** service workers, the install prompt and iOS "Add to Home Screen" only work on
  HTTPS (or `localhost`). This is why HTTPS comes before the PWA test.
- **Cookies/authentication:** e-meza stores its JWT in `sessionStorage`, not a cookie, so
  there are no `Secure`/`SameSite` flags to set and CSRF does not apply. HTTPS still
  protects the token in transit — without it, a token could be read on a shared network.
- **QR codes:** generated from the page origin, so codes printed on the HTTPS domain point
  at HTTPS.

### Stage gate 18

`https://example.com/api/health` returns `{"status":"ok"}` with a padlock in the browser,
and the HTTP URL redirects to HTTPS.

---

## 19. Security

Run through this list after stage 18 and again after any change.

### Secrets and configuration

- [ ] `.env` is `chmod 600`, owned by your user, never committed (`git status` is clean of
      it) and never inside `dist/`.
- [ ] `JWT_SECRET` is 48+ random characters and different from any development value.
- [ ] `DATABASE_PASSWORD` is long and random; the database user is `emeza`@`localhost`, not
      `root`.
- [ ] The server logs show `Session secret: from JWT_SECRET`.
- [ ] No secret appears anywhere in `dist/`:
      `grep -rIl "JWT_SECRET\|DATABASE_PASSWORD" /var/www/e-meza/dist` prints nothing.
- [ ] Demo account passwords are not in use: if the database came from your PC, change the
      `DineDash!2026` / `Restaurant!2026` accounts' passwords, or delete the demo
      restaurant and its users.
- [ ] `AUDIT_ALLOW` is empty on the server.

### Database

- [ ] MySQL listens on `127.0.0.1:3306` only (`sudo ss -lntp | grep 3306`).
- [ ] The app user has only `SELECT, INSERT, UPDATE, DELETE` on the app database
      (`SHOW GRANTS FOR 'emeza'@'localhost';`).
- [ ] Port 3306 is closed in the firewall; no MySQL port is forwarded by your host.
- [ ] A scheduled dump exists and has been restored once into a scratch database:
      `mysqldump -u emeza -p emeza | gzip > /var/backups/emeza-$(date +%F).sql.gz`.

### Network and web server

- [ ] `sudo ufw status` allows only OpenSSH and Nginx Full.
- [ ] `sudo ss -lntp` shows 80 and 443 public, 3001 and 3306 on `127.0.0.1`.
- [ ] HTTPS padlock present; `curl -sI http://example.com` returns `301`.
- [ ] `WEB_ORIGIN` exactly matches the public origin — `curl -s -X POST
      https://example.com/api/auth/login -H "Origin: https://evil.example" -o /dev/null -w
      "%{http_code}\n"` does **not** return an `Access-Control-Allow-Origin` for that
      origin.
- [ ] Nginx and Node versions are current: `nginx -v`, `node -v` → 20.x.

### Application controls already in place (verify, do not rebuild)

- [ ] Passwords are bcrypt hashes (cost 12); signing in with a wrong password returns
      `401 "Email or password is incorrect."`, never a stack trace.
- [ ] API errors in production return generic messages (`"The server could not complete
      this request. Please try again."`) without SQL, stack traces or file paths.
- [ ] Role checks hold: a staff account cannot open `/api/admin/staff`, and the Developer
      Admin cannot read a restaurant's orders.
- [ ] Tenant isolation holds: a second restaurant's order/bill/review ids return `404` when
      requested with the first restaurant's token.
- [ ] Uploads reject non-images and files over 5 MB, and are stored with random filenames
      outside `dist/`.
- [ ] Login rate limiting works: 21 wrong passwords in a row returns `429 "Too many sign-in
      attempts"`.
- [ ] Security headers are present: `curl -sI https://example.com/api/health` shows
      `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors` and
      `Strict-Transport-Security`.
- [ ] `/uploads/` cannot execute anything (it is `express.static` with `index: false`; no
      PHP or CGI is installed).
- [ ] Tests were never pointed at this database (see the warning in stage 20).

### Ongoing maintenance

- [ ] `sudo apt update && sudo apt upgrade -y` monthly.
- [ ] `sudo certbot renew --dry-run` after any Nginx change.
- [ ] Back up the database and `uploads/` on a schedule; test a restore.
- [ ] `pm2 logs emeza-api --err` reviewed after each deploy.

### Stage gate 19

Every box above is ticked, or you have a documented reason it does not apply.

---

## 20. Complete testing checklist

Work top to bottom on the **live HTTPS domain**, on a desktop browser and a phone. Tick as
you go; anything that fails goes to the troubleshooting table at the end.

### Frontend `[BROWSER]`

- [ ] Homepage `https://example.com/` shows the guest welcome screen, no console errors
      (DevTools → Console).
- [ ] Navigation: guest page → `/reserve` → back → `/admin`; no blank screens.
- [ ] Login: wrong password shows a readable error; correct password opens the dashboard.
- [ ] Registration is closed **by design**: `POST /api/auth/register` answers `403
      "Restaurant accounts are created by the Developer Admin…"`. Confirm creating an
      account happens instead through the Developer Admin console (restaurant admins) and
      staff management (staff) — a new staff account can sign in immediately.
- [ ] Dashboard overview shows real KPIs (orders today, revenue, tables) from the migrated
      data.
- [ ] Forms: create a menu category and a dish, upload a photo, change its price, mark it
      sold out; validation messages appear on empty fields.
- [ ] Search: filter the menu by name, and the orders board by status/date.
- [ ] CRUD: edit and delete a table, a dish, a staff account; confirm the list updates.
- [ ] Images: the uploaded dish photo displays on the dashboard and the guest menu.
- [ ] Mobile responsiveness at 390 px width: the order panel collapses to **VIEW YOUR
      ORDER**, tables do not overflow, dialogs are usable.
- [ ] React Router: refresh `/admin`, `/reserve` and a QR link — each renders the app, none returns 404. Inside `/admin`, click through every section (Overview, Orders, Kitchen display, Tables & QR, Menu, Billing, Reservations, Customers, Reports, Settings) — these are in-page sections, not URLs, so a refresh always returns to Overview with your sign-in kept.
- [ ] PWA: install prompt works, app opens standalone, offline menu still readable
      (stage 12).
- [ ] Sign out, then open `/admin` directly — the login form appears again.

### Backend `[BROWSER]` and `[UBUNTU SERVER]`

- [ ] `GET /api/health` → `{"status":"ok"}`.
- [ ] Authentication: sign in as Developer Admin, restaurant admin and staff; each sees
      only their own screens.
- [ ] CRUD endpoints: create/read/update/delete through the UI; a direct `PATCH` with bad
      data returns `400`, not `500`.
- [ ] Database connection: menus, orders and reports show the migrated data (proves
      `DATABASE_*` and the import).
- [ ] Error handling: stop MySQL (`sudo systemctl stop mysql`), reload the dashboard → a
      clear `503` message, no crash; `sudo systemctl start mysql` restores it.
- [ ] File uploads: upload JPG and PNG; a `.txt` renamed to `.jpg` is rejected; a 6 MB image
      gets the friendly size error.
- [ ] Socket.IO: live order, status change, service request, bill request and review
      arrive without refreshing; DevTools shows `101 Switching Protocols` (stage 10).
- [ ] Gate QR flow: **Tables & QR** → open a table's QR on a phone → menu loads and a
      session opens.

### Database `[MYSQL]`

- [ ] Connection: `mysql -u emeza -p emeza -e "SELECT 1;"` succeeds.
- [ ] Tables: `SHOW TABLES;` lists 23 tables.
- [ ] Data: `SELECT COUNT(*) FROM users;`, `… FROM restaurants;`, `… FROM orders;` match
      your PC's numbers.
- [ ] Create: a new menu item appears in `menu_items`.
- [ ] Read: the row appears in the dashboard after a refresh.
- [ ] Update: a price change is visible in both.
- [ ] Delete: removing a dish detaches it from old order items but keeps their name and
      price snapshot.
- [ ] Integrity: `SELECT * FROM information_schema.table_constraints WHERE
      constraint_schema='emeza' AND constraint_type='FOREIGN KEY';` returns the expected
      keys.

### Production `[BROWSER]` and `[UBUNTU SERVER]`

- [ ] Domain: `https://example.com` loads and `https://www.example.com` does too (or
      redirects there).
- [ ] HTTPS: padlock, no "Not secure", `http://` redirects.
- [ ] Nginx: `sudo systemctl status nginx` active; `sudo nginx -t` successful.
- [ ] PM2: `pm2 status` online, restart count stable after 10 minutes of use.
- [ ] Server reboot: `sudo reboot`, wait, then the site loads with no manual commands.
- [ ] Browser refresh: every route survives `F5`.
- [ ] Mobile device on mobile data (not the restaurant wifi): sign in, place an order,
      confirm live updates.
- [ ] Different network: the same from a second location — proves DNS and the firewall, not
      a cached page.
- [ ] Overnight: leave the dashboard open, verify Socket.IO reconnects after a laptop sleep
      and no notifications are lost.

### Before announcing a launch

- [ ] A fresh database dump has been taken.
- [ ] Demo accounts' passwords are changed or the demo restaurant is removed.
- [ ] The QR codes you will actually print were generated on `https://example.com`.
- [ ] Nobody has run `npm run test:audit` / `npm run test:retention` against this database.
      If you want that end-to-end proof, create a throwaway database
      (`emeza_test`), point a temporary copy of the API at it, run the suites there, and
      delete it afterwards.

---

## 21. Troubleshooting guide

Diagnose from the inside out: process → database → Nginx → browser. Read the *first* error
in the log, not the last.

| Symptom | Likely cause | Check, then fix |
| --- | --- | --- |
| Browser shows `502 Bad Gateway` | PM2 process is down or crashing | `pm2 status`, then `pm2 logs emeza-api --err`. Fix the reported cause (usually `.env`), then `pm2 restart emeza-api`. |
| `504 Gateway Time-out` | MySQL unreachable, request hanging | `sudo systemctl status mysql`; `mysql -u emeza -p emeza -e "SELECT 1;"` |
| `503` + "The restaurant database is unavailable" | Wrong `DATABASE_*`, MySQL stopped, or TLS mismatch | Compare `.env` with `SHOW DATABASES;`. On localhost `DATABASE_SSL=false`. |
| `JWT_SECRET must be set` in logs | Production without a secret | Fill `JWT_SECRET`, `pm2 restart emeza-api`. |
| Site loads but sign-in says the API is unreachable | Nginx not proxying `/api`, or `WEB_ORIGIN` mismatch | `curl -s https://example.com/api/health`; if that 404s, the `location /api/` block is missing — reload Nginx. |
| `404` on `/admin` refresh | SPA fallback missing | The `try_files $uri $uri/ /index.html` block; `sudo nginx -t && sudo systemctl reload nginx`. |
| Blank page, console shows a MIME error for `.js` | Nginx served `index.html` for an asset | `location /assets/` with `try_files $uri =404;` present? Rebuild (`npm run build`) so hashed files exist. |
| `ERR_CONNECTION_REFUSED` on `https://` | Certificate missing or Nginx down | `sudo nginx -t`, `sudo systemctl status nginx`, `sudo certbot certificates`. |
| `NET::ERR_CERT_AUTHORITY_INVALID` | Using the wrong host name (IP, or `www` not in the certificate) | Re-issue with `-d` for every name you actually use. |
| Live updates never arrive; `socket.io` polls in a loop | WebSocket upgrade missing | The `proxy_http_version 1.1` + `Upgrade`/`Connection` headers; `proxy_read_timeout 3600s`. |
| CORS error in the console | `WEB_ORIGIN` wrong (http vs https, `www`, trailing slash) | Fix `.env`, `pm2 restart emeza-api`. |
| `413 Request Entity Too Large` on upload | Nginx limit before the API's own check | `client_max_body_size 6m;` and reload Nginx. |
| Menu images 404 after a deploy | `UPLOAD_DIR` missing/not writable, or deleted | `ls -la /var/www/e-meza/uploads`; recreate it and restore from backup. |
| "Too many sign-in attempts" | Login rate limit (20 failures / 15 min / IP) | Wait, or raise `LOGIN_RATE_LIMIT` in `.env` and restart. |
| Everyone is throttled during service | Guest rate limit shared by one public IP | Raise `CUSTOMER_RATE_LIMIT` (e.g. `400`) in `.env`, restart. |
| `EADDRINUSE :3001` | A manual `npm start` is still running | `sudo ss -lntp \| grep 3001`, stop that PID, `pm2 restart emeza-api`. |
| Install button missing / service worker not registering | Not HTTPS, or a stale worker | Confirm the padlock. DevTools → Application → Service Workers → *Unregister*, reload. Bump `CACHE_NAME` if you changed `public/`. |
| Old version keeps loading after a deploy | Stale `index.html`/service worker in a cache | Must be `no-cache` (already in the config); hard-reload `Ctrl+Shift+R`, or bump `CACHE_NAME`. |
| QR code opens `localhost` | Printed before deployment | Regenerate and reprint on the live domain. |
| `npm run build` → `vite: not found` | `NODE_ENV=production` during install | `unset NODE_ENV`, `npm ci`, `npm run build`. |
| `npm ci` fails with lockfile error | `package.json` and `package-lock.json` differ | Do not run `npm install` to "fix" it; re-upload the repository unchanged. |
| PM2 does not start after reboot | `pm2 startup` line not executed, or `pm2 save` not re-run | Run the printed `sudo env PATH=…` command, then `pm2 save`, then reboot. |
| `db:setup` → `ER_ACCESS_DENIED_ERROR` | Wrong DB user/password or missing grants | `SHOW GRANTS FOR 'emeza'@'localhost';`, reset the password, re-grant. |
| `db:setup` → `ER_TABLEACCESS_DENIED_ERROR` | DDL grants were revoked too early | Temporarily re-grant `CREATE, ALTER, INDEX, REFERENCES, DROP`, then revoke again. |
| MySQL starts in a different timezone | Server `TZ` differs from your PC | Harmless: the app forces `timezone: "Z"`, so all logic is UTC. |
| Brand-new deploy has no accounts | Empty database | Import the dump (stage 7.4) or run `db:setup` then `db:seed` **only** if you want demo data. |

If none of these match, do not guess: capture the exact error (screenshot or the first 30
lines of `pm2 logs emeza-api --err`) and the output of `pm2 status`,
`sudo nginx -t`, and `curl -s https://example.com/api/health`, then diagnose from that
evidence.

---

## Quick reference

`[UBUNTU SERVER]` — the whole deployment in order, once each stage has been verified:

```sh
# 1. server
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git ufw nginx mysql-server
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs
sudo npm install -g pm2
sudo ufw allow OpenSSH && sudo ufw allow "Nginx Full" && sudo ufw enable

# 2. code + config
sudo mkdir -p /var/www/e-meza && sudo chown -R "$USER":"$USER" /var/www/e-meza
cd /var/www/e-meza && git clone https://github.com/<you>/e-meza.git .
cp .env.example .env && sed -i '1{/^\[TEMPLATE\]$/d}' .env && chmod 600 .env && nano .env
mkdir -p uploads

# 3. database (after the dump is imported, stage 7)
npm run db:setup                                          # reads .env itself

# 4. build + run
npm ci && npm run build
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup   # run the printed line, then:
pm2 save

# 5. nginx + https
sudo cp deploy/nginx/e-meza.conf /etc/nginx/sites-available/e-meza
sudo ln -s /etc/nginx/sites-available/e-meza /etc/nginx/sites-enabled/e-meza
sudo rm -f /etc/nginx/sites-enabled/default
sudo nano /etc/nginx/sites-available/e-meza               # replace example.com
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d example.com

# 6. verify
curl -s https://example.com/api/health
pm2 status
```

Updates later:

```sh
cd /var/www/e-meza
git pull
npm ci && npm run build
pm2 restart emeza-api
```

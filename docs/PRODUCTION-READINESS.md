# E-Meza production-readiness report

Audit date: 24 November 2026 · Scope: the whole repository (React/Vite SPA, Express
API, MySQL schema, Electron shell) · Method: read every route and screen, then run
the real API and UI against the development database.

Reproduce the evidence:

```sh
npm run test:audit       # 113 end-to-end checks across all roles and workflows
npm run test:retention   # 17 checks on the per-restaurant retention worker
npm run build            # production bundle
```

Both suites create throwaway restaurants and remove them again, and the
retention suite boots a second API whose startup cleanup touches every enabled
retention policy. They are destructive by design, so they refuse to start unless
the database they are actually connected to is a throwaway one (`*_test`,
`*_audit`, `*_ci`, …) or `AUDIT_ALLOW` confirms it explicitly:

```sh
AUDIT_ALLOW=1 npm run test:audit                       # any database you name
AUDIT_ALLOW=dine_and_dash_test npm run test:retention  # exact name, required when NODE_ENV=production
```

---

## 1. Problems identified

| # | Area | Problem | Severity |
| --- | --- | --- | --- |
| 1 | Retention | Deleting expired orders could remove orders that an open (`requested`/`issued`/`unpaid`) bill still totals, silently shrinking a guest's bill. | High |
| 2 | Retention | A cleanup run interrupted by a restart stayed `running` forever, so the platform dashboard reported a job that never finished. 3 such rows existed in the local database. | Medium |
| 3 | Rate limiting | Guest actions were capped at 20 requests/minute **per IP**. Every diner on a restaurant's wifi shares one public IP, so a busy room would be throttled mid-service. | High |
| 4 | Deployed site | The Netlify build is static only, so `/api/*` returned Netlify's 404 and the login screen showed "The E-Meza API is not reachable from this address". | High (configuration) |
| 5 | Deployed site | A Netlify JSON error body was rendered as a React child, blanking `/reserve`, `/admin` and QR pages. Fixed earlier by keeping `getErrorMessage()` string-only. | High |
| 6 | Build | No `package-lock.json`, so every deploy re-resolved dependencies; Electron was downloaded on Netlify although only the desktop build needs it. | Medium |
| 7 | Uploads | `fs.mkdirSync(uploadDir)` at boot crashed the process when a host mounts the volume root-owned (Railway does). | Medium |
| 8 | Auth | Sign-out clears the token in the browser, but the JWT itself stays valid until its 12-hour expiry; there is no server-side revocation list. | Medium (accepted risk) |
| 9 | Frontend | The main bundle is one ~875 kB chunk (213 kB gzipped) with no code splitting. | Low |
| 10 | Testing | There was no automated test suite at all, so regressions in RBAC or retention were invisible. | Medium |

## 2. Problems fixed

1. **Order retention guard.** The cleanup query now skips orders that belong to a
   session with a live bill; the same condition is applied to the retention
   *preview*, so the number the restaurant admin sees matches what will happen.
2. **Interrupted runs.** Before each run, any `running` row older than an hour is
   marked `failed` with "Interrupted before completion".
3. **Guest rate limit.** Raised to 120/minute per IP and made configurable with
   `CUSTOMER_RATE_LIMIT`. The login limiter is unchanged (20 failed attempts per
   15 minutes, successful sign-ins never counted).
4. **Hosting configuration.** Added `railway.json`, `Dockerfile`, `.dockerignore`
   and `docs/API-HOSTING.md` so the API and MySQL can run on a long-lived host.
   See section 6 for the steps only the owner can perform.
5. **Error handling.** `src/lib/api.js` returns only strings; host HTML/JSON 404s
   map to an actionable message instead of throwing.
6. **Reproducible builds.** `package-lock.json` committed; Netlify installs with
   `npm ci` and `ELECTRON_SKIP_BINARY_DOWNLOAD=1`; `engines.node` pinned to `20.x`.
7. **Uploads folder.** Creation is wrapped so a permission problem logs a clear
   warning and the API keeps serving sign-in, menus and orders.
8. **Test suite.** `tests/audit.mjs` and `tests/retention.mjs`, exposed as
   `npm run test:audit` and `npm run test:retention`, with a shared safety guard
   (`tests/safety.mjs`) that reads the live `SELECT DATABASE()` and refuses to run
   against anything that is not clearly a throwaway database unless `AUDIT_ALLOW`
   says so. The retention test narrows the worker's cleanup scope to its own
   restaurants (other restaurants' policies are parked and restored, also on
   Ctrl+C) instead of relying on luck.

## 3. Features verified

Automated (`113/113` API checks + `17/17` retention checks), all against the live
Express server and MySQL:

- **Authentication** — platform and restaurant sign-in, wrong password, unknown
  account, malformed email, closed self-registration, missing token, token signed
  with the wrong key, correct dashboard per role.
- **RBAC** — staff can read the order board but cannot create staff, change staff
  activation, read retention policies or use the platform API; restaurant admins
  cannot use the platform API; the Developer Admin cannot read restaurant
  operational data; customer tokens are refused on admin routes.
- **Multi-restaurant isolation** — every cross-restaurant read, update, delete,
  bill, service request, review and reservation attempt returned 404/403; a second
  restaurant never saw another's orders, notifications or reports.
- **Menu CRUD** — create/update/delete categories and items, price and
  availability changes persist, foreign category ids rejected, categories with
  items protected from deletion.
- **Tables and QR** — create with unique QR, duplicate table number rejected
  (allowed across restaurants), QR resolves to the right restaurant and table,
  regeneration invalidates the old QR, cross-restaurant regeneration blocked.
- **Ordering** — QR → session → menu → order; server-side totals from stored
  prices; idempotency key returns the same order; sold-out items rejected; status
  machine `pending → confirmed → preparing → ready`; invalid jumps refused; full
  status history written; guest sees updates.
- **Service requests** — submit, notify, list with table number, mark handled,
  isolation from another restaurant.
- **Notifications** — created for orders, service requests and bills, no
  duplicates (unique `restaurant_id + event_type + related_id`), payload carries
  the table number, per-user read state, read-all, unread counts.
- **Billing** — guest requests a bill with tip, totals equal the orders plus tip,
  duplicate request returns the same bill, new orders blocked after a bill,
  staff sees every line, payment requires a method, paid bills are immutable,
  paying closes the session, no payment gateway involved.
- **Reviews** — accepted only after the session is completed, duplicate refused
  when `allowReviewUpdates` is off, staff reply, isolation, rating aggregation.
- **Reports and analytics** — real totals, revenue from stored orders, paid
  revenue from verified payments, popular items, per-restaurant isolation, CSV
  export, overview KPIs.
- **Settings** — tax, service charge, tip options and review-update flag persist.
- **Retention** — five independent categories, 7/14/30/60/90/180/365-day and
  custom durations, disabled by default, policy persistence, per-restaurant
  isolation, invalid categories rejected, staff forbidden, worker deletes only
  expired records, archives paid bills before removing them, preserves orders
  backing an open bill, leaves other restaurants untouched, logs history.
- **Reservations** — public availability from active tables, guest booking,
  lookup by reference, staff board, isolation.

Manual UI verification (local Vite build, no console errors):

- `/admin` login screen, Developer Admin dashboard (real restaurant counts and
  retention job health), restaurant dashboard (Overview KPIs), Menu, Tables & QR,
  Settings with the full retention panel and 7→365-day/custom options.
- Signing out and then opening `/admin` directly shows the login form again.

## 4. Database status

- 23 tables, InnoDB, `utf8mb4`, composite foreign keys throughout
  (`restaurant_id` is part of every child key, which is what makes cross-tenant
  access impossible at the storage layer as well as the API).
- Unique constraints verified: `menu_categories(restaurant_id, name)`,
  `restaurant_tables(restaurant_id, table_number)`, `restaurant_tables.qr_id`,
  `orders(dining_session_id, idempotency_key)`,
  `notifications(restaurant_id, event_type, related_id)`,
  `bill_requests(dining_session_id)`, `users(email)`, `platform_users(email)`.
- `npm run db:setup` is idempotent and reported `23 tables` ready; it now tolerates
  managed databases that forbid `CREATE DATABASE` and supports TLS.
- No orphan rows found; the audit's own test data was deleted after each run.

## 5. Security status

| Control | Result |
| --- | --- |
| Password storage | bcrypt, cost 12. |
| Token handling | JWT signed with `JWT_SECRET` (required in production, 32+ chars), 12-hour expiry, `iss` checked, role re-read from the database on every request so a tampered claim cannot escalate privileges. |
| RBAC | Enforced in middleware on every protected route, plus `requireRole`; the frontend only hides controls, it never authorises. |
| Tenant isolation | Every query filters on `restaurant_id` taken from the token, never from the request body. |
| Role tampering | `adminAuth` rejects a token whose role no longer matches the stored user. |
| SQL injection | Parameterised queries throughout; the only interpolated identifiers are a fixed table/column map in the retention worker. |
| XSS | React escaping only, no `dangerouslySetInnerHTML`; CSV cells are prefixed against formula injection. |
| CSRF | Tokens are sent in an `Authorization` header from `sessionStorage`, not as cookies, so cross-site form posts cannot authenticate. |
| Uploads | MIME allow-list plus magic-byte verification, 5 MB limit, random filenames, stored outside `dist/`. |
| Rate limiting | Login: 20 failed attempts / 15 min / IP. Guest actions: 120 / min / IP (configurable). |
| CORS | Allow-list from `WEB_ORIGIN`, credentials enabled. |
| Secrets | No key or password in the repo; the bundle only exposes `VITE_API_BASE_URL`. |

## 6. Production configuration still required

The application code is ready, but the deployment is not: nothing was published
from this audit. The owner must supply:

| Variable | Where | Notes |
| --- | --- | --- |
| `JWT_SECRET` | API host | 48+ random characters; the server refuses to start without it. |
| `WEB_ORIGIN` | API host | `https://e-meza.netlify.app` (comma-separate extra origins). |
| `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` | API host | Railway private networking: `mysql.railway.internal`, database `railway`. |
| `DATABASE_SSL` | API host | `false` on private networking, `true` for any public MySQL. |
| `UPLOAD_DIR` | API host | `/data/uploads` on Railway, `/var/data/uploads` on Render. |
| `VITE_API_BASE_URL` | Netlify | The API origin, no `/api`, then redeploy. |
| `NODE_ENV`, `TRUST_PROXY` | API host | `production`, `1`. |

Step-by-step instructions, including the one-off data import, are in
`docs/API-HOSTING.md`.

## 7. Remaining issues

1. **Not deployed or verified in production.** The API and MySQL host do not exist
   yet, so the live login flow cannot be tested from here. Local API, local UI and
   the production bundle all pass.
2. **No server-side session revocation.** Sign-out removes the token from the
   browser; an already-issued token remains valid until it expires (12 h). Closing
   this needs a token version column or a revocation table, and is a deliberate
   change to the auth model rather than a bug fix.
3. **Single instance only.** Socket.IO rooms are in memory and uploads are on one
   disk, so the API must stay at one replica until uploads move to object storage
   and a Socket.IO adapter is added.
4. **Retention runs once a day** on an in-process timer, not a cron. If the host
   sleeps, cleanup resumes on the next start.
5. **Bundle size.** One ~875 kB chunk; code splitting by route would help on slow
   mobile networks but changes nothing functionally.
6. **Email.** No transactional email is configured; reservation confirmations are
   shown in the UI and stored, not emailed.
7. **Desktop builds** (`electron-builder`) were not produced here — only the web
   application and API were built and run.

## 8. Deployment decision

**READY WITH WARNINGS.**

Core functionality is verified end to end against the real database, RBAC and
restaurant isolation hold under direct API manipulation, and the retention worker
respects each restaurant's policy. The warnings are the unprovisioned production
host, the absence of server-side token revocation, and the single-instance
constraint — all documented above, none of them defects in the existing features.

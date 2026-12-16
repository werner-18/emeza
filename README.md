# E-Meza

A restaurant-focused progressive web app for QR-code table ordering and staff operations. Guests scan a table's QR code to browse a restaurant-specific menu, place and track orders, ask for help, request an itemised bill, and leave feedback. Restaurant owners and staff use a separate, authenticated dashboard for orders, tables, menus, bills, service requests, reviews, and reporting.

## What is included

- **Customer experience:** table-linked QR sessions, searchable categorized menus, availability, customization and kitchen notes, a persistent responsive order panel that stays beside the desktop menu or collapses into a mobile **VIEW YOUR ORDER** bar, transparent tax/service charges, optional restaurant-configured tips, duplicate-safe separate orders, live status updates, staff assistance, bill requests, and post-payment reviews. Guests can continue browsing and place multiple orders in one open table session; the combined bill is requested only when they are ready. After staff confirms payment, guests can reuse the same table QR or select **Order again** to start a new dining session; prior orders and payments remain in the restaurant's history. Menu cards, categories, item details, and cart interactions use responsive, lightweight transitions that respect reduced-motion preferences.
- **Staff dashboard:** daily overview, live order queue with delay highlights and filters, table and QR management, image-backed menu editing, itemised billing, separate payment confirmation, service-request handling, review responses, date/rating filters, CSV exports, and print-to-PDF reports.
- **Restaurant-owned deletion:** staff can remove unused tables and reviews, delete unpaid bills without payment records, and soft-delete cancelled orders only when no bill depends on that visit. Visit history and financial reconciliation records are preserved; generated reports are calculated from the restaurant's current records and are not separately stored.
- **Restaurant-controlled retention:** restaurant administrators can independently enable or disable daily automatic retention for orders, report artifacts, reviews, bills, and service requests, select preset or custom durations, preview affected records, and inspect deletion history. Policies are tenant-scoped and disabled until configured. The Developer Admin can monitor job health and activity but cannot change restaurant policies.
- **Role-based access:** the Developer Admin provisions and activates restaurant workspaces. Each restaurant administrator manages that restaurant's staff and operations; restaurant staff use the operational dashboard. Permissions are enforced in the UI and on every protected API route.
- **Restaurant-specific menus:** each restaurant starts with an empty menu. Staff create and maintain only their restaurant's categories and dishes; database foreign keys and tenant-scoped API queries prevent cross-restaurant menu assignments or edits.
- **Multiple restaurants:** platform-provisioned restaurant workspaces, tenant-scoped restaurant data, restaurant-specific administrators, staff, menus, tables, settings, and reports.
- **Security:** bcrypt password hashes, expiring signed tokens, role checks, per-restaurant authorization, server-validated prices and totals, parameterized SQL, request validation, login rate limiting, security headers, audit logs, and size/type-limited image uploads.
- **Progressive web app:** install E-Meza on supported browsers from the **Install app** control in the restaurant and platform dashboards (the guest view stays install-free). Android and desktop browsers use their native install prompt when available; iPhone/iPad and other browsers show the correct manual installation steps. The app includes 192×192 and 512×512 icons, a standalone display mode, and a static asset service worker; a previously loaded menu is cached locally for reading offline. Orders, bill requests, reviews, and service requests require a connection and are never queued for later submission.
- **Cross-platform desktop:** an Electron desktop client for Windows, macOS, and Linux. It securely connects to the same hosted E-Meza server, so accounts, restaurant data, and live updates stay in sync across devices.
- **Kitchen display:** a tablet-friendly board on **Kitchen display** that groups live tickets into New, Queued, On the pass and Ready to serve. Every status button writes to the same order records the guest tracker and staff order queue read from, and late tickets are highlighted after 15 minutes.
- **Reservations:** guests book from `/reserve` with live seat availability, and staff manage every booking in **Reservations** — confirm, decline, seat, cancel, assign a table, filter by day or all upcoming, search, and add bookings taken by phone. Capacity is derived from active tables × the restaurant's `seatsPerTable` setting, so a time slot cannot be oversold; the server rejects past dates, unknown slots, over-capacity parties and invalid status transitions.
- **Customer records:** **Customers** lists dine-in visits (table, order count, spend, open or closed, bill issued) and reservation contacts (bookings, guests, latest booking, upcoming count), searchable by name, phone, table or reference.
- **Richer guest service requests:** waiter, water, extra cutlery, napkins, table cleaning, assistance or anything else — each is stored, notified to the restaurant and handled by staff.

To install the web app, deploy it over HTTPS, sign in to a restaurant or platform dashboard and select **Install app** in the sidebar. On iPhone/iPad, use Safari's **Share → Add to Home Screen** flow. On Chrome/Edge desktop and Android, use the browser's install prompt or the install icon in the address bar. Local development on `localhost` is also allowed by browsers for install testing.

Step-by-step installation, service-worker cache policy and the Android (Capacitor), iOS, Windows, macOS and Linux build instructions are in [`docs/INSTALLATION.md`](docs/INSTALLATION.md). Production hosting, required environment variables (including `JWT_SECRET`, `WEB_ORIGIN` and `DATABASE_SSL`), the QR-code domain rule, uploads persistence and a post-deploy smoke test are in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Requirements

- Node.js 20 or newer and npm.
- MySQL 8.0 or newer.

## Local setup

From the project directory:

Windows PowerShell:

```powershell
Copy-Item .env.example .env
notepad .env
```

macOS/Linux:

```sh
cp .env.example .env
```

Set the MySQL connection values in `.env` and leave `NODE_ENV=development`. The generated local `.env` defaults to MySQL on `127.0.0.1:3306` with the `root` account and a blank password; change `DATABASE_USER` and `DATABASE_PASSWORD` to match your MySQL installation. The API creates a temporary signing key for local development if `JWT_SECRET` is blank; sessions are invalidated when the API restarts. For production, set a persistent, unique `JWT_SECRET` of at least 32 characters. Generate one with:

PowerShell:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

macOS/Linux:

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Start the MySQL Server service, then create the database and all tables:

```powershell
npm run db:setup
```

This applies the tables in `backend/server/schema.sql` to the database selected by `DATABASE_NAME` (default: `dine_and_dash`) and upgrades existing installations with same-restaurant constraints for menu, table, session, order, bill, service-request, and review relationships. It adds the nullable `orders.deleted_at` marker and index for reversible-in-history order removal, plus an order payment-status field that is backfilled from already-paid bills. Historical kitchen status remains separate from payment status. Existing Developer Admin and listed restaurant logins are migrated to their distinct platform/restaurant roles. The setup stops with an explicit error if it finds existing records linked across restaurants; resolve those records before rerunning it. Historical operations remain attached to their existing restaurant during account migration; the setup does not guess how to divide records that were previously stored under a shared restaurant. The configured database account must be able to create databases, tables, indexes, and foreign keys. Then create local demo data and start the API and web app:

```powershell
npm run setup
npm run db:seed
npm run dev
```

Open [http://localhost:5180](http://localhost:5180). The E-Meza web app uses port `5180` to avoid conflicts with other local projects; the server refuses to silently switch ports if it is occupied. The API listens on port `3001`; Vite proxies API, uploads, and Socket.IO traffic to it.

For an existing database, run the one-time menu reset after the schema setup and before starting the updated app:

```powershell
npm run db:clear-menus
```

This permanently removes menu items and categories for **all restaurants**. Back up the database first if you need those menus. Order item snapshots, restaurants, staff, tables, QR codes, and all other data are preserved. Do not run this reset again after restaurants have created their new menus.

### Local demonstration account

The seed script creates a local Developer Admin account, an example restaurant, its restaurant administrator, and eight tables with unique QR identifiers. It does not create shared or sample menu data; restaurant menus are empty until restaurant staff create categories and dishes.

- Developer Admin: `admin@dineanddash.local` / `DineDash!2026` (or `DEMO_ADMIN_PASSWORD` in `.env` when first seeded)
- The Good Table restaurant administrator: `owner@thegoodtable.local` / `Restaurant!2026` (or `DEMO_RESTAURANT_ADMIN_PASSWORD` in `.env` when first seeded)

Sign in at [http://localhost:5180/admin](http://localhost:5180/admin). The Developer Admin can create and edit workspaces, activate or deactivate a restaurant, and enable or disable its restaurant administrator accounts. Sign in with the restaurant administrator to manage staff, tables, menus, and the restaurant's operations. Do not use demo accounts or their default passwords in a deployed environment.

To try the guest flow, sign in to the dashboard, open **Tables & QR codes**, and scan or open a table's QR code from a phone. To test on another device on the same network, configure `WEB_ORIGIN` for the address used by that device and expose the Vite/API ports on the trusted local network. In production, serve the app over HTTPS.

## Free hosting (Netlify + Render + hosted MySQL)

To run the app online with no server and no payment: the React site goes to
**Netlify**, the Express/Socket.IO API to **Render** (free web service), and the
database to **TiDB Cloud Starter** (MySQL-compatible, free) or freeDB. Follow the
step-by-step runbook in [`docs/FREE-HOSTING.md`](docs/FREE-HOSTING.md). It covers
the database setup and backup import, the GitHub push, the Merge/Render and
Netlify settings, every environment variable, how to connect the three parts,
the post-deploy test checklist and the free-tier limits.

The repository is already split for this: `backend/` (API, `render.yaml`) and
`frontend/` (static build, `netlify.toml`). Two variables link them:
`VITE_API_BASE_URL` on Netlify (the API origin, no `/api`) and `WEB_ORIGIN` on
Render (the Netlify site origin, no trailing slash).

## Production setup

For a self-hosted Ubuntu server (Nginx + PM2 + Let's Encrypt), follow the complete
step-by-step runbook in [`docs/PRODUCTION-DEPLOYMENT.md`](docs/PRODUCTION-DEPLOYMENT.md),
using the included `ecosystem.config.cjs` and `deploy/nginx/e-meza.conf`. The summary
below applies to any host.

1. Provision MySQL 8 and apply `backend/server/schema.sql` to the target database (or run `npm run db:setup`).
2. To upgrade an existing installation, back up its database before running `npm run db:setup`. If accounts were previously attached to one shared restaurant, decide separately how to classify that restaurant's historical orders, menus, and other records before moving them; the migration keeps those records with their current restaurant.
3. Set `NODE_ENV=production`, `WEB_ORIGIN` to the deployed HTTPS origin, a strong random `JWT_SECRET`, database credentials, and a persistent writable `UPLOAD_DIR`.
4. Install dependencies, run `npm run db:seed` only if you explicitly need its empty-menu demo restaurant, and run `npm run build`.
5. Start the server with `npm start` behind an HTTPS-terminating reverse proxy. Express serves the Vite build from `frontend/dist/`; the same server handles the API, Socket.IO, and uploaded images.
6. Sign in as a Developer Admin to create, edit, activate, and deactivate restaurant workspaces and manage restaurant administrator access. Restaurant administrators create and activate their staff accounts; restaurant administrators and staff have access to their restaurant's table/QR, menu, order, billing, service, review, report, and settings tools.

Keep `.env` and uploaded customer/restaurant data private. Use HTTPS, a protected database, backups, and a production-specific secret. Do not expose MySQL credentials in frontend code. Payment integration is intentionally not simulated: `Confirm paid` records a payment only after an authorized staff member verifies it with the restaurant's actual payment method.

## Cross-platform desktop app

The desktop app is a client for the deployed E-Meza service; it does not bundle a database or store shared restaurant data on the user's computer. Deploy the production server first and make it available at a public HTTPS address. On first launch, the desktop app asks for that address and saves it in the current user's application settings. Use **File → Change server address** to connect to a different workspace/server. HTTP addresses are accepted only for localhost development.

For local development, install dependencies and configure the local database as above, then run:

```sh
npm run desktop:dev
```

This starts the web app and API and opens the desktop client. To build an installer, use the matching command on that operating system:

```sh
npm run desktop:dist:win
npm run desktop:dist:mac
npm run desktop:dist:linux
```

Windows builds produce an NSIS installer, macOS builds produce Intel and Apple Silicon DMGs, and Linux builds produce x64 AppImage and Debian packages. Installers are written to `release/`. The matching operating system is required to build each installer; `.github/workflows/desktop-build.yml` provides a CI workflow that builds all three. Unsigned builds may show operating-system security prompts; public distribution should add Windows code signing and Apple Developer ID signing/notarization.

### Data retention and financial archives

Restaurant administrators configure **Data retention & automatic deletion** from their own dashboard under **Settings**. Each of the five categories has its own enable switch and duration; all categories start disabled with no duration, so existing data is not deleted until that restaurant opts in. The server checks enabled policies on startup and once every 24 hours, uses UTC cutoffs and restaurant-scoped queries, and records job status and retention actions in the dashboard history. The Developer Admin platform console shows the system-wide job health and recent activity without exposing controls to set restaurant policies.

Reports are generated on demand and are not stored as report files. Their displayed retention policy is recorded, but there are no report artifacts to purge; source data is retained under the respective orders, billing, reviews, and service-request policies. Before an expired paid or finalized bill is removed from active billing records, its bill, payment references, and associated order-line evidence are copied to a restaurant-scoped billing archive. That financial archive remains available to the restaurant administrator and is not purged by automatic retention. Review the archived-data approach with the restaurant's accountant or legal adviser to confirm it meets applicable recordkeeping obligations.

## Project layout

```text
.
├── backend/
│   ├── server/
│   │   ├── db.js
│   │   ├── index.js
│   │   ├── reset-menus.js
│   │   ├── schema.sql
│   │   ├── setup-db.js
│   │   └── seed.js
│   ├── tests/
│   │   ├── audit.mjs
│   │   ├── retention.mjs
│   │   └── safety.mjs
│   ├── uploads/
│   ├── ecosystem.config.cjs
│   ├── package.json
│   └── .env.example
├── desktop/
│   ├── configure.html
│   ├── main.js
│   └── preload.cjs
├── frontend/
│   ├── public/
│   │   ├── icon.svg
│   │   ├── manifest.webmanifest
│   │   └── service-worker.js
│   ├── src/
│   │   ├── components/Brand.jsx
│   │   ├── lib/api.js
│   │   ├── pages/AdminPage.jsx
│   │   ├── pages/CustomerPage.jsx
│   │   ├── App.jsx
│   │   ├── main.jsx
│   │   └── styles.css
│   ├── index.html
│   ├── vite.config.js
│   ├── netlify.toml, vercel.json
│   ├── package.json
│   └── .env.example
├── package.json
└── render.yaml
```

The normalized MySQL schema includes restaurants, users/roles, tables and QR IDs, restaurant-owned menu categories and items, anonymous restaurant-scoped guest records linked to QR dining sessions, orders and item snapshots with separate kitchen and payment statuses, order-status history, bill requests, verified payments, service requests, reviews, audit logs, persistent customer-action notifications, and per-user notification read/dismissal receipts. Composite foreign keys prevent records from being linked to another restaurant's category, customer, table, dining session, order, bill, or notification. Menu references in historical order items are detached when a dish is deleted, while the item name and unit-price snapshot remain intact. Reads and writes are also scoped to the authenticated restaurant. Workspace branding comes from the authenticated restaurant record, and customer offline order data is cached per dining session. Monetary fields use `DECIMAL`, not floating-point SQL columns.

## Main API routes

All responses are JSON unless noted. `/api/admin/me` accepts an authenticated admin or staff token. Staff operational routes require a Staff role, while `/api/admin/staff` routes require an Admin role; every record query is scoped to the token's restaurant. Customer routes require the bearer token for the QR-linked dining session.

| Area | Routes |
|---|---|
| Authentication | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/admin/me` |
| QR and menu | `GET /api/public/qr/:qrId`, `POST /api/public/session`, `GET /api/customer/menu` |
| Guest ordering | `GET/POST /api/customer/orders`, `POST /api/customer/service-requests` |
| Guest billing/reviews | `GET/POST /api/customer/bill`, `GET /api/customer/summary`, `POST /api/customer/reviews` |
| Dashboard | `GET /api/admin/overview`, `GET /api/admin/orders`, `PATCH /api/admin/orders/:id/status` |
| Notifications | `GET /api/admin/notifications`, `PATCH /api/admin/notifications/read-all`, `PATCH /api/admin/notifications/:id/read`, `DELETE /api/admin/notifications/:id` |
| Tables/menu | `/api/admin/tables`, `/api/admin/categories`, `/api/admin/items`, `POST /api/admin/upload` |
| Bills/service/reviews | `/api/admin/bills`, `PATCH /api/admin/bills/:id/status`, `/api/admin/service-requests`, `/api/admin/reviews` |
| Reports/settings/team | `GET /api/admin/reports`, `GET /api/admin/reports.csv`, `PATCH /api/admin/restaurant`, `/api/admin/staff` |

The Admin role is restricted to staff administration. It cannot access operational data through dashboard navigation, direct dashboard paths, API requests, or the live event stream. New accounts created through staff management always receive the Staff role.

Socket.IO broadcasts new orders, status changes, bill requests, service requests, new reviews, and durable `notification:new` events only to the authenticated restaurant or dining-session room. Customer order, service-request, and bill-request notifications are written in the same database transaction as their source action and emitted only after commit. A unique restaurant/event/record key prevents duplicate notification records. Notification reads and dismissals are per restaurant user; the notification center loads stored events after reconnecting so temporary disconnects do not lose them. Notification sounds are opt-in per user and device in **Settings**; each of the three event sounds can be tested there. Browsers may require a user gesture before playing audio.

## Reservations, kitchen and customer API routes

- `GET /api/public/restaurants` — active restaurants with opening hours and seat capacity.
- `GET /api/public/reservations/availability?restaurantId=&date=` — remaining seats per 30-minute slot.
- `POST /api/public/reservations` — guest booking, rate limited, validated and capacity-checked.
- `GET /api/public/reservations/:reference` — guest booking lookup by reference.
- `GET|POST /api/admin/reservations`, `PATCH /api/admin/reservations/:id`, `GET /api/admin/reservations/availability` — staff reservation management.
- `GET /api/admin/customers` — dine-in visit and reservation-contact records.
- `GET /api/admin/orders`, `PATCH /api/admin/orders/:id/status` — used by the kitchen display.

## Main workflow test checklist

1. Sign in with the local demo account. Verify the dashboard loads and other restaurants' data is not accessible without their own account.
2. Create and rename a table, open its QR preview, download/print it, and verify its URL contains that table's unique identifier. Regenerate its QR and check that the old URL is rejected.
3. Add a menu category and dish, upload a JPG/PNG/WebP photo, update its price, and mark it sold out. Confirm unavailable dishes cannot be ordered. Confirm earlier orders retain their original price and item name.
4. Scan/open an active table QR. Check that the restaurant and table are clearly identified, search and filter the menu, customize dishes, add a kitchen note, and add multiple items without leaving the menu. On desktop, verify the persistent order panel stays beside the menu; on a phone, verify its collapsed **VIEW YOUR ORDER** bar can be expanded and closed without losing the browsing position. Review lines, subtotals, and totals; change quantities and remove lines before submitting.
5. Submit an order with a reliable connection. Verify the customer sees a unique order number and itemised confirmation, remains on the menu, and the staff queue updates without a manual refresh. Continue browsing, place a second separate order in the same table session, and verify it appears separately without requesting a bill. Retry the same request with its idempotency key and verify only one order exists.
6. Advance an order through **Pending → Confirmed → Preparing → Ready → Served**. Confirm customer status updates live. Try an invalid transition and verify the API rejects it. Confirm cancelling asks for staff confirmation.
7. Ask for water or assistance. Confirm staff see the table, request note, and timestamp and can mark the request handled.
8. Configure tax, service charge, and suggested tip percentages. Request a bill with no tip and with one offered tip rate; verify the estimate is transparent, the server validates the selected tip, and the final total includes it. Verify repeat requests return the existing request and all non-cancelled order items appear. Mark it issued, then confirm payment only after selecting the actually verified payment method; verify only the orders covered by that bill show paid. Reuse the same table QR or select **Order again**, submit another multi-item order, and confirm the new order and payment are separate while the original order remains in history.
9. After confirmed payment, submit a 1–5-star review for food, service, accuracy, wait time, and the overall visit. Try a repeat submission and verify it is rejected unless review updates are enabled. Filter/respond to reviews in the dashboard.
10. Check daily/weekly/monthly reports, paid revenue, order cancellation counts, popular dishes, satisfaction trends, CSV export, and browser **Save as PDF**. Test layout on a narrow phone viewport and keyboard navigation on forms/dialogs.
11. Load a menu while online, disconnect, and verify previously loaded menu content remains viewable. Confirm ordering, bill, review, and assistance controls are disabled/offline-rejected and no action is silently sent after reconnecting.
12. With two restaurants connected, submit an order, service request, and bill request from QR-linked customer sessions. Verify only the matching restaurant receives each live pop-up, with the correct table, item/request/bill details, amount, and time. Check that events persist across dashboard navigation and refresh, reconnecting loads missed events without duplicating them, notification actions open their associated records, and unread/read-all/dismiss controls affect only the signed-in user's notification center. Enable and test each sound, then disable sounds and verify they remain silent.

Schema/query validation and a production build:

```powershell
npm run build
node --check server\index.js
node --check server\seed.js
```

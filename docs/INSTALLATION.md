# E-Meza — installation and packaging

E-Meza ships as an installable **Progressive Web App** (Android, iOS/iPadOS, Windows, macOS, Linux) and already contains an **Electron** desktop client (`desktop/`, `npm run desktop:dist:*`). Native store packages are not built by this repository — the steps below produce them.

## 1. PWA installation (already implemented)

Requirements: the site must be served over **HTTPS** (or `localhost`) — service workers and install prompts are blocked on plain HTTP.

| Platform | Path |
| --- | --- |
| Android / Chrome / Edge | Install icon in the address bar, or menu → *Install app*. Uses `beforeinstallprompt`, so the in-app **Install app** button opens the native prompt. |
| Windows / Linux (Chrome, Edge, Brave) | Same prompt; the app installs as a standalone window and appears in the applications list. |
| macOS (Chrome/Edge) | Menu → *Install E-Meza*. |
| macOS (Safari) | File → *Add to Dock*. |
| iPhone / iPad (Safari, iOS 16.4+) | Share → *Add to Home Screen*. iOS exposes no programmatic prompt, so the app shows step-by-step instructions. |

Where the browser has no prompt (or the app is already installed), the Install button opens a guide instead of doing nothing. Once installed, the button is replaced by an **App installed** status (detected through `display-mode: standalone` and `navigator.getInstalledRelatedApps()`).

Files involved:

- `public/manifest.webmanifest` — identity, icons (192/512/maskable), standalone display, theme and background colours, shortcuts.
- `public/service-worker.js` — app-shell precache, offline fallback to `public/offline.html`, safe cache versioning (`e-meza-app-v<n>`), update activation via `SKIP_WAITING`.
- `src/lib/sw-update.js` — registers the worker and surfaces "new version ready" so the UI can offer *Refresh now*.
- `src/lib/install.js` — install prompt capture, installed-state detection, per-platform instructions.
- `src/components/AdminInstall.jsx` — the **Install app** control in the restaurant and platform dashboard sidebars (with its install guide). The guest experience has no install button.

**Not cached on purpose:** `/api/*` responses, Socket.IO traffic, session tokens and uploaded private data. Only the app shell, hashed build assets, public menu images and the hero video are cached.

## 2. Deploying the web app

```sh
npm install
npm run db:setup      # once, against MySQL
npm run build         # emits dist/
NODE_ENV=production npm start
```

Set `NODE_ENV=production`, `WEB_ORIGIN=https://your-domain`, a strong `JWT_SECRET`, database credentials and a persistent `UPLOAD_DIR`. Express serves `dist/`, the API, uploads and Socket.IO on one origin, which is the simplest configuration for PWA installability.

Netlify/static hosting only serves the frontend; point `VITE_API_BASE_URL` at the API origin (see `netlify.toml` and `README.md`) — service workers still work there because the site is static.

## 3. Android and iOS packages (Capacitor)

`capacitor.config.json` is already configured (`appId: com.emeza.app`, `webDir: dist`).

```sh
npm i -D @capacitor/cli
npm i @capacitor/core @capacitor/android @capacitor/ios
npm run build
npx cap add android
npx cap add ios
npx cap sync
npx cap open android   # Android Studio: Build → Generate Signed Bundle (AAB)
npx cap open ios       # Xcode: Product → Archive (IPA)
```

The packaged app talks to your hosted API; set the API origin in the build (`VITE_API_BASE_URL`) or ship a `.env` per build. Required tooling:

- **Android:** JDK 17, Android Studio + SDK 34, a keystore for release signing, a Google Play developer account for distribution.
- **iOS:** macOS with Xcode 15+, an Apple Developer account, provisioning profiles and certificates for TestFlight/App Store.

Neither an APK/AAB nor an IPA has been produced in this repository — these are the commands that generate them.

## 4. Desktop packages (Electron, already configured)

```sh
npm run desktop:dev
npm run desktop:dist:win     # NSIS installer
npm run desktop:dist:mac     # DMG (Intel + Apple silicon)
npm run desktop:dist:linux   # AppImage + .deb
```

Electron builds must be produced on the matching operating system (`.github/workflows/desktop-build.yml` does all three). Public distribution needs Windows code signing and Apple Developer ID signing/notarisation.

## 5. Offline behaviour

- Installed and previously visited pages load from the cached app shell.
- A missing page while offline shows the branded `offline.html` page.
- The guest menu keeps the last loaded menu on screen; ordering, bills and service requests require a connection and are **never** queued silently.
- The staff dashboards show an offline notice and disable server actions.
- When the connection returns, the app announces it and refreshes live data.

## 6. Verifying an install locally

```sh
npm run build
npx vite preview --port 4173   # serves dist/ over http://localhost
```

Open `http://localhost:4173`, reload once so the service worker controls the page, then check:

1. DevTools → Application → Manifest: name, icons, standalone, colours.
2. Application → Service Workers: `e-meza-app-v4` activated.
3. Application → Cache Storage: shell entries only (no `/api/`).
4. Install icon in the address bar, or the in-app **Install app** button.
5. Offline emulation (Network → Offline): app shell still loads, offline page appears for uncached routes.

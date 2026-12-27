# Limitations

This template runs PHP in a browser Service Worker via
[`php-cgi-wasm`](https://github.com/seanmorris/php-wasm). That makes static
hosting capable of real PHP execution, but it is still a browser sandbox, not a
PHP server. Read this before adapting a project.

## Hosting vs. network access

- **“Static” describes hosting, not connectivity.** The deployed site is static
  files; client-side JavaScript can still call external APIs, WebSockets, or
  third-party services subject to browser CORS/CSP rules.
- **PHP itself has no full server-side networking stack.** Don't expect cURL,
  raw TCP sockets, SMTP, or arbitrary outbound HTTP from PHP-WASM by default.
  Use browser `fetch()` from JS, a compatible PHP-WASM extension/bridge, or a
  separate backend for those needs.
- **No secrets in static builds.** Everything in the deployed branch (PHP, JS,
  WebAssembly, seed data) is public. Use a backend/API for private keys,
  payments, webhooks, or admin credentials.
- **External APIs still need browser compatibility.** CORS, auth tokens, rate
  limits, and CSP all apply as they would to any front-end app. Service Workers
  cannot bypass CORS for opaque cross-origin responses.

## Browser platform requirements

- **Service Workers + Cache Storage are required.** The site must run in a
  secure context (`https://` or `http://localhost`). `file://` and restricted
  browser modes will not work.
- **First load is large (~15–16 MiB with SQLite).** The PHP WebAssembly binary
  and extensions are fetched once and cached by content hash. Later visits only
  fetch changed files. A shared runtime helps apps on the **same origin**: the
  first such app downloads the runtime (~12.3 MiB PHP core plus any extensions),
  and other apps on that origin reuse it from the origin-wide
  `php-wasm-static-runtime` cache. Unrelated origins still download their own
  copy because browsers isolate and partition caches per origin/top-level site.
- **Shared runtime manifest is pinned at app build time.** Rebuild the app after
  updating runtime packages; builds fail if the published runtime manifest is
  missing or has a hash mismatch. Keeping an old app version does not force
  runtime updates, and old shared runtime versions can remain in Cache Storage
  until browser eviction/site-data clear.
- **Deferred (`lazy`) extension assets are not optional at PHP startup unless
  your app supports it.** PHP's `dl()` is unavailable in this php-cgi-wasm
  build, so `ini: true` extensions are loaded when PHP initializes. Marking them
  `lazy` removes them from the loader manifest and fetches/verifies/caches them
  during the runtime-startup phase instead; it still downloads the bytes for
  apps that need that extension. Apps that do not declare an extension do not
  download it at all.
- **Cold startup initializes PHP-WASM.** Compiling the WebAssembly runtime and
  hydrating IndexedDB can take a moment; the loader shows an animated
  `Starting PHP runtime…` state.
- **Service Worker / IDBFS lifetime.** Browser storage eviction, clearing site
  data, or switching origin/profile resets persisted state. Multiple tabs share
  one browser profile and its write lock; this is not a multi-user database.
- **Hard reloads bypass the Service Worker for the document request.** On
  GitHub Pages, loading `/app/index.php?...` with `Ctrl+Shift+R` asks GitHub
  Pages for that path, gets the custom `404.html`, boots the Service Worker,
  and replays the URL locally. One document request to the host is expected.
- **Memory and CPU are browser-bound.** Large uploads, huge result sets, or
  CPU-heavy PHP loops can freeze the worker or hit storage/memory quotas.
- **No background processes.** No cron, queues, or jobs continue after the tab
  closes. Every request is driven by an open browser page/worker.

## PHP runtime scope

- **Extensions are opt-in.** The core template ships only `php-cgi-wasm`;
  projects declare `.so` extension packages (SQLite and zlib are common
  examples). Unsupported native extensions or compiled binaries will not load
  unless a compatible WebAssembly build exists.
- **Single PHP request queue.** PHP requests are serialized through one runtime
  instance. Long-running requests delay other requests from that worker.
- **Filesystem is virtual.** Preloaded files live in a per-build virtual FS.
  Persistent state must go under mounted paths such as `/persist` or `/config`;
  ordinary writes elsewhere are ephemeral. The template flushes mutations to
  IndexedDB, not a real server disk.
- **No native process/shell tools.** `exec`, background daemons, system packages,
  and services are unavailable. Pure PHP and compatible extensions work best.

## GitHub Pages specifics

- Pages serves static files only: no server redirects or custom headers. Deep
  links rely on `404.html`; `/app/*` routing happens in the Service Worker.
- CI publishes the `gh-pages` branch. Repository workflows need read/write
  permissions, and Pages must be configured to deploy from that branch.
- Pages/CDN propagation can lag briefly after a deployment; the content-hash
  cache means clients pick up new files once they appear.

## Adminer example notes

Adminer is an optional example, not part of the template core. In the example
it runs unmodified/unthemed with SQLite only; server administration, remote
MySQL/PostgreSQL drivers, and upstream Adminer service-worker/version-check
features are disabled or inapplicable in the browser demo. See the example
repository's own README for details.

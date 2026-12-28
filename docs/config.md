# Configuration reference

Every project supplies a `php-wasm.config.mjs` file and optional branding
overrides (`site.config.json`, `assets/logo.svg`) in its own repository. Paths
in `php-wasm.config.mjs` are relative to the project root.

```js
export default {
  dependencies: ["php-cgi-wasm@latest", "php-wasm-sqlite@latest"],
  phpVersion: "8.4",
  entrypoint: "index.php",
  docroot: "/preload/www",
  sharedRuntime: null,
  extensions: [],
  preload: [],
  formShim: null,
  seed: null,
  staticFileRequest: null,
  appAssetRoutes: [],
  siteConfig: "site.config.json",
  logo: "assets/logo.svg",
  labels: { index: "Loading page", fallback: "Deep-link fallback" },
  demoBanner: { title: "My Browser Demo", repoUrl: "https://github.com/you/your-app" },
  publisher: { name: "your-bot", email: "you@example.com" },
  publishMessage: "Update static PHP-WASM demo",
  outDir: "dist-static-demo",
};
```

## Top-level fields

| Field | Purpose |
| --- | --- |
| `dependencies` | npm packages installed by `php-wasm-static install`. Use `@latest` to track upstream. Always include `php-cgi-wasm@latest`. |
| `sharedRuntime` | Optional `{ manifestUrl }` (or URL string) pointing at a published runtime manifest. Runtime files are downloaded into the shared `php-wasm-static-runtime` cache and not copied into the app build. |
| `runtimeOutDir` | Default output directory for `build-runtime` / `validate-runtime` (default `dist-runtime`). |
| `phpVersion` | PHP runtime version shipped by `php-cgi-wasm` (default `"8.4"`). Selects `php<version>-cgi-worker.mjs`. |
| `entrypoint` | PHP entry file under the virtual `/preload/www` docroot (default `"index.php"`). |
| `docroot` | Virtual docroot for PHP-WASM (default `"/preload/www"`). |
| `extensions` | Array of npm PHP extension packages and files to vendor. |
| `preload` | Files copied into the static build and preloaded into PHP's virtual filesystem. |
| `formShim` | Optional copy/route of the generic POST form shim. |
| `seed` | Optional SQLite seed database + persistence wiring. |
| `staticFileRequest` | Optional PHP endpoint + query parameter whose successful responses should be cached by the Service Worker. |
| `appAssetRoutes` | Direct `/app/*` GET routes served from content-addressed cached assets without PHP. |
| `siteConfig` | Path to loader branding JSON; project file overrides template default. |
| `logo` | Path to inline logo SVG; project file overrides template default. |
| `labels` | Manifest labels for `index.html` and `404.html`. |
| `demoBanner` | Optional non-dismissible banner shown on the loader and in app pages (when `formShim` is enabled). Fields: `title`, `text`, `badge`, `repoUrl` (defaults to `site.config.json` `repoUrl`) for the Source Code link; `false`/unset disables it. |
| `publisher` | Git author/committer name/email used by `publish`. |
| `publishMessage` | Default `gh-pages` commit message. |
| `outDir` | Default output directory (default `dist-static-demo`). |

## `extensions`

Each entry describes an npm package and the files copied into the build:

```js
{
  package: "php-wasm-sqlite",
  files: [
    {
      file: "php8.4-sqlite.so",             // inside node_modules/<package>/
      output: "vendor/php-wasm-sqlite/php8.4-sqlite.so",
      label: "PHP SQLite extension",         // shown in loader UI
      lib: { name: "php8.4-sqlite.so", ini: true }, // load through php.ini
    },
    {
      file: "libsqlite3.so",
      output: "vendor/php-wasm-sqlite/libsqlite3.so",
      label: "SQLite library",
      lib: { name: "libsqlite3.so", ini: false },
    },
  ],
}
```

Set `lazy: true` on an extension or on an individual file to defer its
download from the initial loader manifest:

```js
{ package: "php-wasm-zlib", lazy: true, files: [/* ... */] }
```

Deferred files still appear in the app's asset URLs and config/hash data, but
the loader does not download them up front. The Service Worker fetches, SHA-256
verifies, and caches them on first runtime demand (for example when PHP
initializes an `ini: true` extension or opens a side library). Note that an
extension loaded from `php.ini` is still requested during PHP startup, so its
bytes move from the loader phase to the runtime-startup phase; truly optional
extensions require an app/runtime integration that reloads PHP with the extra
library.

- Files with a `lib` definition are added to `sharedLibs` in the generated
  Service Worker. Set `ini: true` for PHP extensions and `ini: false` for
  dependency shared libraries.
- License files (`LICENSE`, `LICENSE-GPL`, `NOTICE`) are copied beside each
  package's vendor directory when present.
- Add any package that ships compatible `php<version>-*.so` WebAssembly
  extensions; SQLite is only one example.

## `preload`

```js
{
  source: "app/index.php",                 // project file
  output: "static/files/index.php.txt",    // build output + manifest key
  label: "My application entry",
  parent: "/preload/www/",                 // virtual filesystem directory
  name: "index.php",                       // virtual filesystem filename
}
```

Every preload entry is added to the static manifest, downloaded/verified by the
loader, mounted into PHP-WASM, and awaited before the first request. Keep
paths/labels unique.

## `formShim`

The template includes `runtime/form-shim.js`: it intercepts same-origin POST
form submissions, sends them through `fetch()`, caches HTML response snapshots
under `/app/result-*`, and handles file downloads. Enable it when your app uses
normal POST forms:

```js
formShim: {
  asset: "static/files/demo-shim.js",
  label: "Browser form shim",
  preload: { parent: "/preload/www/", name: "demo-shim.js" },
  route: { path: "demo-shim.js", type: "text/javascript; charset=utf-8" },
}
```

- `preload` is optional but useful if PHP reads the shim file (for example to
  compute a cache-busting version).
- `route` makes `<script src="demo-shim.js">` load directly from Cache Storage
  without invoking PHP.
- Your HTML must include the script tag; the template does not inject it into
  your app HTML.

## `seed` (optional SQLite helper)

```js
seed: {
  sql: "app/seed.sql",                     // or: ddl + insertsFrom
  output: "static/files/demo.sqlite",
  label: "Notes SQLite database",
  parent: "/preload/seed/",
  name: "demo.sqlite",
  persist: "/persist/demo.sqlite",
  live: "/preload/www/demo.sqlite",
  marker: "/config/demo-seed-version",
}
```

- Builds the SQLite file with Python's `sqlite3` module. Use `sql` for a single
  script, or `ddl` plus `insertsFrom` (the builder appends text starting at the
  first `INSERT INTO` statement).
- The seed is preloaded at `parent + name`. On first request the Service Worker
  copies it to `persist`, writes the content hash to `marker`, and copies the
  persisted copy to `live` for PHP to open.
- After any mutation (POST/PUT/PATCH/DELETE), `live` is copied back to `persist`
  and IndexedDB is synced. Straight GET/HEAD requests skip that sync for speed.
- Changing `seed.output` content changes its hash and resets users' persisted
  database; changing unrelated files leaves user data intact.
- Apps that do not use SQLite can omit `seed` entirely and persist their own
  files under `/persist` or `/config` using PHP file functions.

## `sharedRuntime` and runtime manifests

Build a shared runtime artifact from a config with `php-wasm-static
build-runtime`:

```sh
php-wasm-static build-runtime --project shared-runtime --out dist-runtime
php-wasm-static validate-runtime --project shared-runtime --out dist-runtime
```

The output contains `vendor/...` runtime files and `runtime-manifest.json`:

```json
{
  "version": 1,
  "phpVersion": "8.4",
  "files": [
    {
      "url": "vendor/php-cgi-wasm/<hash>.wasm?h=<sha256-prefix>",
      "hash": "<sha256-prefix>",
      "bytes": 12942504,
      "label": "PHP 8.4 WebAssembly runtime"
    }
  ]
}
```

Publish `dist-runtime/` to a static branch (for example the template repo's
`gh-pages`). An app on the **same origin** references it with:

```js
sharedRuntime: {
  manifestUrl: "https://padidnet.github.io/php-wasm-static-template/runtime-manifest.json",
},
```

At app build time the builder fetches the runtime manifest, verifies that
every runtime asset required by the app is present with the exact same content
hash as the installed npm packages, and embeds those entries in
`static/manifest.json` under `runtime.files`. The app does not copy the large
runtime files into its own build. Runtime files are downloaded into the
origin-wide `php-wasm-static-runtime` Cache Storage bucket, which same-origin
apps share; app-specific files and pruning stay under the app's base path.
Hosting the runtime on a different origin works only if that host sends
permissive CORS headers, and browser cache partitioning still prevents sharing
across unrelated top-level origins.

## `staticFileRequest`

Optional cache for PHP-generated static assets with stable versioned URLs:

```js
staticFileRequest: { entrypoint: "index.php", param: "file" }
```

For `GET /app/index.php?file=default.css&version=...`, the first response is
stored in `php-wasm-demo-static`; subsequent loads are served from Cache Storage
without entering PHP. Leave unset (or `null`) if your app does not have such a
route. Do not enable it for session-specific or mutation endpoints.

## `appAssetRoutes`

```js
appAssetRoutes: [
  { path: "adminer.css", asset: "static/files/adminer.css", type: "text/css; charset=utf-8" },
]
```

Maps `/app/<path>` GET requests directly to a manifest asset (returned with the
declared content type and `Cache-Control: no-store`). Values are served from
the same content-addressed asset cache the loader populated, bypassing PHP.

## Branding files

`site.config.json`:

```json
{
  "title": "My Browser PHP App",
  "tagline": "Short description shown under the loader title",
  "repoUrl": "https://github.com/you/your-app",
  "repoLabel": "you/your-app"
}
```

`assets/logo.svg` is injected inline on both loading pages and as the favicon.
If a project does not provide these files, the template defaults are used.
Loader colors and layout live in `runtime/loader/loader.css` in the template
repository.

# Step-by-step guide: run your PHP project with this template

## 1. Choose a usage model

### A. Your project lives in its own repo (recommended for apps)

Add the template as a Git dependency in `package.json`:

```json
{
  "devDependencies": {
    "php-wasm-static-template": "github:padidnet/php-wasm-static-template#main"
  }
}
```

Then `php-wasm-static` is available through `npx`/npm scripts. Add a
`php-wasm.config.mjs` and your app files as described below.

### B. Copy the template repository

Use GitHub's **Use this template** button, edit `examples/sqlite` into your app
(or replace it), then adjust `site.config.json`, `assets/logo.svg`, and
`php-wasm.config.mjs`.

## 2. Brand the loading screen

- Edit `site.config.json` (`title`, `tagline`, `repoUrl`, `repoLabel`).
- Replace `assets/logo.svg` with your logo. It is injected inline and as the
  favicon; it must be self-contained (no remote assets).
- For deeper styling, fork the template and edit
  `runtime/loader/loader.css` (CSS variables at the top).

The loader template supplies a dark card, inline logo + GitHub link, overall
progress, per-asset progress with `Queued / Downloading / Verifying / Verified /
Cached` states, and `Starting PHP runtime…` animation.

## 3. Add your app files and wrapper

Put your PHP app in your repo. Prefer an upstream release with checksums if the
app is third-party; download it in a `prepare` step instead of committing it.

Example from `adminer-browser-demo`:

- `scripts/fetch-adminer.mjs` downloads the latest upstream release, verifies
  the GitHub release SHA-256 digest, and writes `demo/adminer.php` (gitignored).
- `demo/static/files/index.php` is a thin wrapper that sets up SQLite
  credentials/session, disables upstream self-registration hooks, and includes
  the app.
- `demo/static/files/demo-shim.js` became the template's generic
  `runtime/form-shim.js`; the Adminer example enables it via `formShim` config
  instead of carrying its own copy.

For your app:

1. Keep entrypoints under a preload path (e.g. `/preload/www/index.php`).
2. Use relative URLs so the app works behind any base path.
3. Disable upstream service workers/version pings that would conflict with the
   demo worker (see the Adminer wrapper for an example).
4. Store persistent files under `/persist` or `/config` so IndexedDB sync keeps
   them; use GET-safe reads and POST/PUT/PATCH/DELETE for mutations.

## 4. Write `php-wasm.config.mjs`

Minimal config with PHP only:

```js
export default {
  dependencies: ["php-cgi-wasm@latest"],
  phpVersion: "8.4",
  entrypoint: "index.php",
  preload: [
    {
      source: "app/index.php",
      output: "static/files/index.php.txt",
      label: "My app",
      parent: "/preload/www/",
      name: "index.php",
    },
  ],
};
```

Add extensions, seed, routes, and the form shim as needed. See
[config.md](config.md) for the full reference. Notes:

- **Extensions are optional.** For SQLite add `php-wasm-sqlite@latest` +
  `php-wasm-zlib@latest` to `dependencies` and declare their `.so` files under
  `extensions`. For another extension package, do the same with its package
  and files. The template core does not assume a database.
- **Seed helper is optional.** If you use SQLite and want an initial database
  + IndexedDB persistence, set `seed` (see `examples/sqlite`). Other apps can
  omit it and use `/persist` files directly.
- **Form shim is optional.** If you have standard POST forms, enable
  `formShim` and include `<script src="demo-shim.js?v=1" defer></script>` in
  your HTML.
- **Static PHP assets (optional).** If your app generates versioned static
  files at `index.php?file=...`, set `staticFileRequest: { entrypoint:
  "index.php", param: "file" }` so the Service Worker caches them after first
  render.
- **Direct asset routes.** Use `appAssetRoutes` for `/app/foo.js` files that
  can skip PHP entirely.

## Share one runtime across same-origin apps

A suite of apps hosted under one origin (for example multiple project pages
under `https://<user>.github.io/`) can share the ~12–15 MiB PHP-WASM runtime:

1. Build and publish a runtime artifact once:

   ```sh
   php-wasm-static install --project shared-runtime
   php-wasm-static build-runtime --project shared-runtime --out dist-runtime
   php-wasm-static validate-runtime --project shared-runtime --out dist-runtime
   php-wasm-static publish dist-runtime gh-pages "Update shared runtime" --project shared-runtime
   ```

   This template repo does exactly that in `.github/workflows/ci.yml`, serving
   <https://padidnet.github.io/php-wasm-static-template/runtime-manifest.json>.

2. In each app config, point at the runtime manifest:

   ```js
   sharedRuntime: {
     manifestUrl: "https://<user>.github.io/<runtime-repo>/runtime-manifest.json",
   },
   ```

3. Build the app normally. The app manifest embeds the runtime entries it needs,
   but its deployment no longer duplicates the runtime binaries. A first visit
   to any app on that origin downloads and verifies the runtime into the shared
   `php-wasm-static-runtime` cache; later visits to another app on the same
   origin load it from cache. Each app still has its own `php-wasm-demo-assets`
   entries and only prunes its own base-path entries.

Keep runtime packages synchronized: if an app updates `php-cgi-wasm` or an
extension package, rebuild and republish the shared runtime first. The app
build fails with a clear stale/missing hash error otherwise.

**Limits:** only apps on the same origin share Cache Storage. Separate
`*.github.io` accounts, custom domains, and unrelated sites remain isolated by
browser origin/partitioning rules. A shared runtime still needs a first-load
download per visitor origin; CDN hosting improves bandwidth and caching within
a site but does not bypass cross-site cache partitioning.

## 5. Build and test locally

```sh
npm install
npx php-wasm-static install
npx php-wasm-static build
npx php-wasm-static validate
PORT=8080 npx php-wasm-static serve
```

Or with npm scripts:

```json
{
  "scripts": {
    "build": "php-wasm-static install && php-wasm-static build",
    "validate": "php-wasm-static validate",
    "serve": "php-wasm-static serve"
  }
}
```

Test:

- first load shows loader, asset progress, verification, startup state;
- app works with no auth (or your auth flow) and mutations persist after
  closing/reopening the browser;
- direct deep links work in a fresh browser profile (they should hit `404.html`
  once and replay locally);
- normal reload and offline reload after first visit work;
- hard reload causes one document request to the host, then loads locally;
- `BASE_PATH=/my-repo/ PORT=8080 npx php-wasm-static serve` works if hosting
  under a static subpath.

## 6. Add the GitHub Actions workflow

With the template as a dependency, `.github/workflows/ci.yml` can be tiny using
the reusable workflow:

```yaml
name: ci
on:
  push:
    branches: [main]
    tags: ["v*"]
  pull_request:
  release:
    types: [released]
  workflow_dispatch:
permissions:
  contents: write
jobs:
  demo:
    uses: padidnet/php-wasm-static-template/.github/workflows/static-demo.yml@main
    with:
      prepare_command: node scripts/fetch-adminer.mjs demo/adminer.php
      publish: ${{ (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') && !contains(github.ref_name, '-')) || (github.event_name == 'release' && github.event.release.prerelease == false) }}
      publish_message: Update Adminer browser demo
```

If you have no prepare command, omit `prepare_command` (or set it to `""`). For
an app that needs an earlier build step, put it in `prepare_command` or chain
the template CLI steps in your own job after building your theme/app assets.

The reusable workflow:

1. Checks out your repo.
2. `npm install`.
3. Runs `prepare_command` (for example fetching upstream Adminer + checksum).
4. Runs `php-wasm-static install` (installs runtime packages from config).
5. Builds, validates, and (on stable `v*` release tags, when a pre-release is
   promoted to a release, or on explicit workflow dispatch) publishes
   `dist-static-demo/` to `gh-pages` with the configured publisher identity.

Then in GitHub:

1. **Settings → Actions → General → Workflow permissions** → Read and write.
2. Push a stable `v*` release tag (or publish/promote a GitHub release); wait
   for the workflow to publish `gh-pages`.
3. **Settings → Pages** → Deploy from a branch → `gh-pages` → `/`.
4. Open `https://<owner>.github.io/<repo>/`.

## 7. Updates and cache behavior

- Update app code or dependencies; commit; CI rebuilds. Only changed files get
  new `?h=` URLs and download in visitors' browsers. Unchanged PHP-WASM
  binaries/extensions stay cached.
- Updating `seed` content resets the persisted SQLite database on next load.
  Updating unrelated files keeps user data.
- If you change template logic, bump/point your template dependency (or keep
  `#main` to follow latest). For production repos you may pin a commit/tag.

## 8. Troubleshooting

| Symptom | Check |
| --- | --- |
| Loader never finishes | Browser console; verify all `dependencies` installed and manifest assets reachable; check SW syntax with `validate` |
| Blank app / 500 response | PHP wrapper or missing preload; inspect `php-wasm request failed` logs and ensure `preload` paths/names match app expectations |
| Deep link 404 in fresh browser | `404.html` present in deployed root; app URL contains `/app/`; Service Worker scope matches base path |
| Checksum mismatch | CDN/browser served stale content for a new hash URL; redeploy/reload; verify manifest via `validate` |
| Changes lost after restart | Mutations must use POST/PUT/PATCH/DELETE and write under `/persist` or `/config`; GET/HEAD skip IndexedDB sync |
| Missing extension / function | Add the extension package to `dependencies`, declare its `.so` files in `extensions`, ensure `lib.ini` is correctly set |
| External API fails | Browser CORS/CSP or PHP-WASM network limitation; call API from client JS or use a backend proxy |
| Old version keeps loading | Service Worker update check is throttled; reload; confirm `gh-pages` deployed and check `sw.mjs` cache |

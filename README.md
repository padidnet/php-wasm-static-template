<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="PHP-WASM Static Template logo">
</p>

<h1 align="center">PHP-WASM Static Template</h1>

<p align="center">
  Run PHP apps entirely in the browser on static hosting — built on <a href="https://github.com/seanmorris/php-wasm"><code>seanmorris/php-wasm</code></a>.
</p>

> This is an independent community template, not an official `php-wasm` project.

## What it is

A reusable runtime, loader, build pipeline, and reusable GitHub Actions workflow
for publishing PHP applications as static sites:

- **Static hosting means no PHP server or database server.** The build output is
  just files: HTML, JavaScript, WebAssembly, preloaded app files, and optional
  seed data. PHP 8.x runs inside a Service Worker through `php-cgi-wasm`.
- **Not “static content” or “offline only”.** Client-side JS can still call
  external APIs (CORS/CSP permitting), and apps can use JSON APIs, WebSockets,
  or a separate backend. PHP-WASM's own server-side network stack is limited —
  see [docs/limitations.md](docs/limitations.md).
- **Database-agnostic core.** PHP extensions are optional configuration:
  `php-wasm-sqlite`, `php-wasm-zlib`, or other compatible `.so` packages can
  be added per project. SQLite is an optional seed/persistence helper, not a
  requirement of the template.
- **Incremental, verified loading.** Assets are content-addressed with SHA-256
  hashes. The loading screen downloads up to 5 files in parallel with per-file
  progress bars and verification states; later updates only download changed
  files.
- **Shared runtimes for same-origin apps.** Multiple apps on one origin (for
  example several `*.github.io/<repo>/` sites under the same account) can
  reference one published PHP-WASM runtime. The runtime lives in a separate
  origin-wide Cache Storage bucket, so visiting a second app downloads only its
  app files and seed. Apps on unrelated origins still download their own copy —
  browser caches are origin- and site-partitioned.
- **Deferred extension assets.** Mark extension files or whole extensions as
  `lazy` to keep them out of the initial loader manifest. They are fetched and
  SHA-256 verified on first runtime demand, then cached.
- **Curated loader.** Inline SVG logo, repository link, responsive dark card,
  per-asset progress, and a visible runtime startup state.
- **GitHub Pages ready.** `404.html` handles deep links in fresh browsers, and
  the publisher preserves `gh-pages` history while only adding changed files.

## Examples built with this template

- [`examples/sqlite`](examples/sqlite) — minimal plain PHP notes app + SQLite.
- [`shared-runtime`](shared-runtime) — canonical shared runtime published for
  same-origin apps on `padidnet.github.io`.
- [`padidnet/adminer-browser-demo`](https://github.com/padidnet/adminer-browser-demo) — official unmodified Adminer release with SQLite ([live demo](https://padidnet.github.io/adminer-browser-demo/)).
- [`padidnet/adminer-r3panel-theme`](https://github.com/padidnet/adminer-r3panel-theme) — themed r3panel Adminer showcase ([live demo](https://padidnet.github.io/adminer-r3panel-theme/)).

SQLite appears in these examples because it is a convenient browser-local
database, but the core runtime only requires `php-cgi-wasm` plus whatever
extensions a project config declares.

## Use as a template

### Option A: Copy this repository

Use GitHub's **Use this template** button (or clone/copy the repo) and edit:

1. `site.config.json` and `assets/logo.svg` for loader branding.
2. `php-wasm.config.mjs` for extensions, preloads, seed, and asset routes.
3. Your app files (the example uses `examples/sqlite/app/`).
4. `.github/workflows/ci.yml` to install runtime packages, build, validate, and
   publish.

### Option B: Keep your app in its own repo

Install this repository as a Git dependency and keep only app files + config in
your project:

```json
{
  "devDependencies": {
    "php-wasm-static-template": "github:padidnet/php-wasm-static-template#main"
  },
  "scripts": {
    "build": "php-wasm-static install && php-wasm-static build",
    "validate": "php-wasm-static validate",
    "serve": "php-wasm-static serve",
    "publish": "php-wasm-static publish dist-static-demo gh-pages \"Update demo\""
  }
}
```

Then use the reusable workflow in `.github/workflows/static-demo.yml`:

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
      prepare_command: node scripts/fetch-your-app.mjs
      publish: ${{ (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') && !contains(github.ref_name, '-')) || (github.event_name == 'release' && github.event.release.prerelease == false) }}
      publish_message: Update my browser demo
```

See [docs/guide.md](docs/guide.md) for the step-by-step guide and
[docs/config.md](docs/config.md) for every config field.

## CLI

```sh
php-wasm-static install            # install config.dependencies with npm
php-wasm-static build              # build dist-static-demo/
php-wasm-static validate           # verify hashes, manifest, loader, SW syntax
php-wasm-static build-runtime      # build a shared runtime artifact (dist-runtime/)
php-wasm-static validate-runtime   # verify a shared runtime manifest + hashes
php-wasm-static serve              # local static server with MIME types + 404 fallback
php-wasm-static publish            # history-preserving push to gh-pages
```

Useful flags: `--project <dir>`, `--config <file>`, `--out <dir>`,
`--port <number>`, `--base-path <path>`.

## Repository layout

```text
bin/php-wasm-static.mjs     CLI entry point
lib/                        config loader, builder, validator, local server
runtime/
  loader/bootstrap.js       loader: parallel downloads + SHA-256 verification
  loader/loader.css         loader styles + inline-logo layout
  pages/index.html          root loading page template
  pages/404.html            deep-link loading fallback template
  sw.mjs                    generic PHP-WASM Service Worker template
  form-shim.js              optional POST form / snapshot helper
scripts/publish-demo-branch.sh  history-preserving gh-pages publisher
assets/logo.svg             default inline logo / favicon
site.config.json            default loader title/tagline/repo link
docs/                       guide, config reference, limitations, architecture
examples/sqlite/            plain PHP + SQLite example app
shared-runtime/             canonical shared runtime project (published from release tags)
```

## How it works

The loader downloads `static/manifest.json`, reuses content-addressed cached
files, downloads missing/changed files (max 5 concurrent), verifies each with
SHA-256, and caches them. App files live in `php-wasm-demo-assets`; when a
project configures `sharedRuntime`, runtime files come from the shared manifest
and live in the origin-wide `php-wasm-static-runtime` cache. The Service Worker
runs PHP-WASM, routes `/app/*` to PHP, serves preloaded/static assets from Cache
Storage, and optionally persists SQLite/files through IndexedDB (`/persist`,
`/config`). See [docs/architecture.md](docs/architecture.md) and the
[shared runtime section](docs/guide.md#share-one-runtime-across-same-origin-apps).

## Important limitations

Read [docs/limitations.md](docs/limitations.md) first. In short: this fits
single-user/browser-local PHP tools and demos; it needs a secure context
(Service Workers), has a ~16 MiB cold runtime download, lacks native server-side
network/shell/background capabilities in PHP, and is not a substitute for
multi-user hosting or secret-bearing backends.

## License and credits

- Template code, loader, CLI, docs, and examples: MIT (`LICENSE`).
- [`php-cgi-wasm` / `php-wasm`](https://github.com/seanmorris/php-wasm) and
  extension packages retain their own licenses; the build copies their license
  files into `vendor/`.
- Examples such as Adminer retain their own upstream licenses.

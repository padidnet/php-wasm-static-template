# Shared runtime

This project builds the canonical PHP 8.4 runtime artifact (php-cgi-wasm + the
SQLite and zlib extensions) published to GitHub Pages at:

<https://padidnet.github.io/php-wasm-static-template/runtime-manifest.json>

Apps hosted on `padidnet.github.io` can set in their `php-wasm.config.mjs`:

```js
sharedRuntime: {
  manifestUrl: "https://padidnet.github.io/php-wasm-static-template/runtime-manifest.json",
},
```

Their builds embed only the runtime entries they use and download them into the
origin-wide `php-wasm-static-runtime` Cache Storage bucket, so visiting one app
on `padidnet.github.io` and then another reuses the same verified runtime files.
The shared artifact contains both SQLite and zlib; each app downloads only the
extensions it declares.

Build, validate, and publish locally with the template CLI:

```sh
node bin/php-wasm-static.mjs install --project shared-runtime
node bin/php-wasm-static.mjs build-runtime --project shared-runtime --out dist-runtime
node bin/php-wasm-static.mjs validate-runtime --project shared-runtime --out dist-runtime
node bin/php-wasm-static.mjs publish dist-runtime gh-pages "Update shared PHP-WASM runtime" --project shared-runtime
```

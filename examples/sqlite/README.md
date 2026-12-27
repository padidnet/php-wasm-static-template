# SQLite example

A minimal PHP 8.4 + SQLite notes app built with the template. It has no
Adminer dependency and shows the optional SQLite extension, seed database,
persistence, direct asset route, and form shim configuration:

```sh
node ../../bin/php-wasm-static.mjs install --project .
node ../../bin/php-wasm-static.mjs build --project . --out dist-example
node ../../bin/php-wasm-static.mjs validate --project . --out dist-example
PORT=8080 node ../../bin/php-wasm-static.mjs serve --project . --out dist-example
```

Open `http://127.0.0.1:8080/`. The first note is seeded from `app/seed.sql`;
new notes persist in the browser’s IndexedDB-backed SQLite database. See the
[template configuration guide](../../docs/guide.md) for every config field.

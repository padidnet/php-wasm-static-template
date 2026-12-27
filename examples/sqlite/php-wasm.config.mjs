export default {
  dependencies: [
    "php-cgi-wasm@latest",
    "php-wasm-sqlite@latest",
    "php-wasm-zlib@latest",
  ],
  phpVersion: "8.4",
  entrypoint: "index.php",
  extensions: [
    {
      package: "php-wasm-sqlite",
      files: [
        {
          file: "php8.4-sqlite.so",
          output: "vendor/php-wasm-sqlite/php8.4-sqlite.so",
          label: "PHP SQLite extension",
          lib: { name: "php8.4-sqlite.so", ini: true },
        },
        {
          file: "libsqlite3.so",
          output: "vendor/php-wasm-sqlite/libsqlite3.so",
          label: "SQLite library",
          lib: { name: "libsqlite3.so", ini: false },
        },
      ],
    },
    {
      package: "php-wasm-zlib",
      files: [
        {
          file: "php8.4-zlib.so",
          output: "vendor/php-wasm-zlib/php8.4-zlib.so",
          label: "PHP zlib extension",
          lib: { name: "php8.4-zlib.so", ini: true },
        },
        {
          file: "libz.so",
          output: "vendor/php-wasm-zlib/libz.so",
          label: "zlib library",
          lib: { name: "libz.so", ini: false },
        },
      ],
    },
  ],
  preload: [
    {
      source: "app/index.php",
      output: "static/files/index.php.txt",
      label: "Notes application",
      parent: "/preload/www/",
      name: "index.php",
    },
  ],
  formShim: {
    asset: "static/files/demo-shim.js",
    label: "Browser form shim",
    preload: { parent: "/preload/www/", name: "demo-shim.js" },
    route: { path: "demo-shim.js", type: "text/javascript; charset=utf-8" },
  },
  seed: {
    sql: "app/seed.sql",
    output: "static/files/demo.sqlite",
    label: "Notes SQLite database",
    parent: "/preload/seed/",
    name: "demo.sqlite",
    persist: "/persist/demo.sqlite",
    live: "/preload/www/demo.sqlite",
    marker: "/config/demo-seed-version",
  },
};

// Canonical shared PHP-WASM runtime for apps hosted on padidnet.github.io.
// Build with:
//   node bin/php-wasm-static.mjs install --project shared-runtime
//   node bin/php-wasm-static.mjs build-runtime --project shared-runtime --out dist-runtime
//   node bin/php-wasm-static.mjs publish dist-runtime gh-pages "Update shared PHP-WASM runtime" --project shared-runtime
export default {
  dependencies: [
    "php-cgi-wasm@latest",
    "php-wasm-sqlite@latest",
    "php-wasm-zlib@latest",
  ],
  phpVersion: "8.4",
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
  publisher: {
    name: "padidadmin",
    email: "362358943+padidadmin@users.noreply.github.com",
  },
  runtimeOutDir: "dist-runtime",
};

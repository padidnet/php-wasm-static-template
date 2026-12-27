import { PhpCgiWebBase } from './vendor/php-cgi-wasm/PhpCgiWebBase.mjs';
import PhpCgiWorker from './vendor/php-cgi-wasm/__PHP_WORKER_MODULE__';

const RUNTIME_CONFIG = __RUNTIME_CONFIG__;
const ASSET_URLS = RUNTIME_CONFIG.assetUrls || {};
const CACHE_NAME = 'php-wasm-demo-assets';
const RUNTIME_CACHE_NAME = 'php-wasm-static-runtime';
const APP_STATIC_CACHE = 'php-wasm-demo-static';
const HASH_LENGTH = 16;
const baseUrl = new URL('./', import.meta.url);
const scopePath = new URL('./', self.location.href).pathname;
const prefix = scopePath + 'app/';
const seed = RUNTIME_CONFIG.seed || null;
const prefetchCache = caches.open(CACHE_NAME);
const runtimeCachePromise = caches.open(RUNTIME_CACHE_NAME);
const runtimeAssetUrls = new Set(
  (RUNTIME_CONFIG.runtimeAssetUrls || []).map((url) => new URL(url, baseUrl).href),
);

function assetUrl(path) {
  const key = String(path).replace(/^(\.\/|\/)+/, '');
  if (ASSET_URLS[key]) return new URL(ASSET_URLS[key], baseUrl).href;
  return new URL(path, baseUrl).href;
}

const seedVersion = seed ? new URL(assetUrl('./' + seed.asset)).searchParams.get('h') : null;

async function hashPrefix(buffer) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HASH_LENGTH);
}

function cacheForUrl(url) {
  const href = new URL(url, self.location.href).href;
  return RUNTIME_CONFIG.sharedRuntime && runtimeAssetUrls.has(href)
    ? runtimeCachePromise
    : prefetchCache;
}

async function matchCached(url) {
  const primary = await cacheForUrl(url);
  const hit = await primary.match(url);
  if (hit) return hit;
  // Read caches from older builds or the other cache namespace if present.
  const legacy = await (await prefetchCache).match(url);
  if (legacy) return legacy;
  const runtime = await (await runtimeCachePromise).match(url);
  return runtime || undefined;
}

async function fetchVerified(request) {
  const expectedHash = new URL(request.url).searchParams.get('h');
  const response = await networkFetch(request);
  if (!response.ok || !expectedHash) return response;
  let actualHash = null;
  try {
    actualHash = await hashPrefix(await response.clone().arrayBuffer());
  } catch {
    // If the body cannot be buffered, return the network response unchanged.
    return response;
  }
  if (actualHash && actualHash !== expectedHash) {
    throw new Error(`Checksum mismatch for ${new URL(request.url).pathname}`);
  }
  try {
    const cache = await cacheForUrl(request.url);
    await cache.put(request.url, response.clone());
  } catch {
    // A cache write failure should not prevent the runtime from loading.
  }
  return response;
}

// The page prefetches runtime assets into Cache Storage with per-file progress.
// Serve those responses to the PHP runtime so they are never fetched again.
// Deferred/lazy runtime assets are fetched and verified here on first demand.
const networkFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  if (request.method === 'GET') {
    const cached = await matchCached(request.url);
    if (cached) return cached;
    return fetchVerified(request);
  }
  return networkFetch(input, init);
};

class BrowserPhpCgiWorker extends PhpCgiWebBase {
  constructor(options) {
    super(Promise.resolve({ default: PhpCgiWorker }), {
      version: RUNTIME_CONFIG.phpVersion,
      ...options,
    });
    this.forwardedHeaderKeys = [];
  }

  _applyRequestHeaders(request) {
    const forwarded = [];
    const skip = new Set([
      'cookie',
      'host',
      'content-length',
      'content-type',
      'connection',
      'transfer-encoding',
    ]);
    for (const [rawName, value] of request.headers) {
      const name = rawName.toLowerCase();
      if (skip.has(name)) continue;
      const key = 'HTTP_' + name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      this.env[key] = value;
      forwarded.push(key);
    }
    // CGI environment variables persist across PHP requests in php-cgi-wasm,
    // so clear headers that were present on the previous request but not this
    // one. Otherwise e.g. X-Requested-With would leak into normal navigation.
    for (const key of this.forwardedHeaderKeys || []) {
      if (!forwarded.includes(key)) this.env[key] = '';
    }
    this.forwardedHeaderKeys = forwarded;
  }

  async _request(request, php) {
    const previousMethod = this._requestMethod;
    this._requestMethod = (request.method || 'GET').toUpperCase();
    this._applyRequestHeaders(request);
    try {
      return await super._request(request, php);
    } finally {
      this._requestMethod = previousMethod;
    }
  }

  async _waitForPreloads(php) {
    const required = (RUNTIME_CONFIG.preloads || []).map(
      (file) => `${file.parent.replace(/\/+$/, '')}/${file.name}`,
    );
    const deadline = Date.now() + 20000;
    for (;;) {
      const missing = required.filter((path) => !php.FS.analyzePath(path).exists);
      if (!missing.length) return;
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for preloaded files: ' + missing.join(', '));
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async _beforeRequest(php) {
    let stage = 'wait-preloads';
    try {
      // php-cgi-wasm 0.2.0 starts FS.createPreloadedFile() without awaiting it;
      // wait for our preloads before reading the filesystem.
      await this._waitForPreloads(php);
      // Runtime refresh already hydrated IndexedDB and loaded init settings.
      this.initialized = true;
      if (!seed) return;
      if (!seedVersion) throw new Error('Configured seed asset is missing from the manifest');
      stage = 'read-marker';
      let version = '';
      if (php.FS.analyzePath(seed.marker).exists) {
        version = new TextDecoder().decode(php.FS.readFile(seed.marker)).trim();
      }
      stage = 'seed-persist';
      if (!php.FS.analyzePath(seed.persist).exists || version !== seedVersion) {
        php.FS.writeFile(seed.persist, php.FS.readFile(seed.source));
        stage = 'write-marker';
        php.FS.writeFile(seed.marker, seedVersion, { encoding: 'utf8' });
      }
      stage = 'copy-live';
      php.FS.writeFile(seed.live, php.FS.readFile(seed.persist));
    } catch (error) {
      if (error && typeof error === 'object') error.demoStage = stage;
      throw error;
    }
  }

  async _afterRequest(php) {
    const method = this._requestMethod || 'GET';
    // Read-only GET/HEAD requests do not modify persisted state. Skipping the
    // IndexedDB sync keeps cached page loads fast; mutations are still flushed.
    if (method === 'GET' || method === 'HEAD') return;
    if (seed && php.FS.analyzePath(seed.live).exists) {
      php.FS.writeFile(seed.persist, php.FS.readFile(seed.live));
    }
    await super._afterRequest(php);
  }

  _errorResponse(request, error) {
    const details = {};
    if (error && typeof error === 'object') {
      for (const key of ['name', 'message', 'code', 'errno', 'demoStage']) {
        if (error[key] !== undefined) details[key] = String(error[key]);
      }
    } else {
      details.message = String(error);
    }
    console.error('php-wasm request failed', details);
    return new Response(
      '500: Internal Server Error.\n' + JSON.stringify(details, null, 2) + '\n',
      { status: 500, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  }
}

const php = new BrowserPhpCgiWorker({
  prefix,
  docroot: RUNTIME_CONFIG.docroot,
  entrypoint: RUNTIME_CONFIG.entrypoint,
  staticFS: false,
  staticCacheTime: 0,
  locateFile: (path) => {
    if (path === 'libxml2.so') return 'data:,';
    if (/^[0-9a-f]{40}\.wasm$/i.test(path)) {
      return assetUrl('./vendor/php-cgi-wasm/' + path);
    }
    return undefined;
  },
  sharedLibs: (RUNTIME_CONFIG.sharedLibs || []).map((lib) => ({
    name: lib.name,
    url: assetUrl('./' + lib.asset),
    ini: Boolean(lib.ini),
  })),
  files: (RUNTIME_CONFIG.preloads || []).map((file) => ({
    parent: file.parent,
    name: file.name,
    url: assetUrl('./' + file.asset),
  })),
  types: {
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    sqlite: 'application/octet-stream',
    svg: 'image/svg+xml',
  },
});

const resultPattern = new RegExp(
  '^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 'result-[a-z0-9-]+$',
  'i',
);

self.addEventListener('install', (event) => php.handleInstallEvent(event));
self.addEventListener('activate', (event) => php.handleActivateEvent(event));
self.addEventListener('message', (event) => php.handleMessageEvent(event));

async function serveCachedDemoFile(request, url) {
  const cache = await prefetchCache;
  let key = url.href;
  if (url.pathname === scopePath || url.pathname === scopePath + 'index.html') {
    key = assetUrl('./index.html');
  } else if (url.pathname === scopePath + '404.html') {
    key = assetUrl('./404.html');
  } else if (url.pathname === scopePath + 'static/manifest.json') {
    key = assetUrl('./static/manifest.json');
  }
  const cached = (await cache.match(key)) || (await cache.match(url.href));
  if (cached) return cached;
  const response = await networkFetch(url.href, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (response.ok && response.type === 'basic') {
    try {
      let matchesHash = true;
      const expectedHash = new URL(key).searchParams.get('h');
      if (expectedHash) {
        const actualHash = await hashPrefix(await response.clone().arrayBuffer());
        matchesHash = !actualHash || actualHash === expectedHash;
      }
      if (matchesHash) await cache.put(key, response.clone());
    } catch {
      // The fallback response is still usable even when caching is unavailable.
    }
  }
  return response;
}

const appAssetRoutes = new Map(
  (RUNTIME_CONFIG.appAssetRoutes || []).map((route) => [
    prefix + route.path.replace(/^\/+/, ''),
    { asset: './' + route.asset.replace(/^\.?\//, ''), type: route.type },
  ]),
);

async function servePreloadedAppAsset(request, spec) {
  const cache = await prefetchCache;
  const cached = await cache.match(assetUrl(spec.asset));
  if (cached) {
    try {
      const body = await cached.arrayBuffer();
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': spec.type, 'Cache-Control': 'no-store' },
      });
    } catch {
      // Fall back to the PHP runtime if the cached response is unavailable.
    }
  }
  return php.request(request);
}

// Optionally cache stable static responses generated by the PHP entry point
// (for example a framework's versioned ?file=css/js endpoint).
async function serveCachedStaticResponse(request, url) {
  const cache = await caches.open(APP_STATIC_CACHE);
  const key = url.href;
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await php.request(request);
  if (response instanceof Response && response.ok) {
    try {
      await cache.put(key, response.clone());
    } catch {
      // Do not fail the response if the static cache is unavailable.
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'GET' && resultPattern.test(url.pathname)) {
    event.respondWith(
      caches
        .open('php-wasm-demo-results')
        .then((cache) => cache.match(url.pathname))
        .then(
          (response) =>
            response ||
            new Response('Result expired. Please resubmit the form.', {
              status: 404,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            }),
        ),
    );
    return;
  }
  // Keep every demo-owned request off the network once the worker is active:
  // application routes go to PHP-WASM, shell/assets come from Cache Storage.
  if (
    event.request.method === 'GET' &&
    url.origin === self.location.origin &&
    url.pathname.startsWith(scopePath) &&
    !url.pathname.startsWith(prefix)
  ) {
    event.respondWith(serveCachedDemoFile(event.request, url));
    return;
  }
  if (
    event.request.method === 'GET' &&
    url.origin === self.location.origin &&
    url.pathname.startsWith(prefix)
  ) {
    const preloaded = appAssetRoutes.get(url.pathname);
    if (preloaded) {
      event.respondWith(servePreloadedAppAsset(event.request, preloaded));
      return;
    }
    const staticFile = RUNTIME_CONFIG.staticFileRequest;
    if (
      staticFile &&
      url.pathname === prefix + staticFile.entrypoint.replace(/^\/+/, '') &&
      url.searchParams.has(staticFile.param)
    ) {
      event.respondWith(serveCachedStaticResponse(event.request, url));
      return;
    }
  }
  php.handleFetchEvent(event);
});

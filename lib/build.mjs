import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { loadConfig } from "./config.mjs";

const ASSET_HASH_LENGTH = 16;
export const RUNTIME_CACHE_NAME = "php-wasm-static-runtime";

const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, ASSET_HASH_LENGTH);
const hashFile = (fullPath) => hashBytes(readFileSync(fullPath));

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function findPackageDir(startDir, packageName) {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, "node_modules", packageName);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function copy(source, dest, label) {
  if (!existsSync(source)) throw new Error(`missing ${label || "file"}: ${source}`);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(source, dest);
}

function copyLicenseFiles(packageDir, destDir) {
  for (const name of ["LICENSE", "LICENSE-GPL", "NOTICE"]) {
    const source = join(packageDir, name);
    if (existsSync(source)) copy(source, join(destDir, name));
  }
}

function packageVersion(packageDir) {
  try {
    return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).version || "?";
  } catch {
    return "?";
  }
}

function buildSqliteSeed(projectRoot, outDir, seedConfig) {
  let sql = "";
  if (seedConfig.sql) {
    sql = readFileSync(join(projectRoot, seedConfig.sql), "utf8");
  } else {
    if (!seedConfig.ddl) throw new Error("seed config needs sql or ddl");
    sql = readFileSync(join(projectRoot, seedConfig.ddl), "utf8");
    if (seedConfig.insertsFrom) {
      const source = readFileSync(join(projectRoot, seedConfig.insertsFrom), "utf8");
      const insertAt = source.search(/^INSERT INTO /m);
      if (insertAt < 0) throw new Error(`${seedConfig.insertsFrom} has no INSERT statements`);
      sql += "\n" + source.slice(insertAt) + "\n";
    }
  }
  const sqlTemp = join(tmpdir(), `php-wasm-static-${process.pid}.sql`);
  const output = join(outDir, seedConfig.output);
  writeFileSync(sqlTemp, sql);
  const python = spawnSync(
    "python3",
    [
      "-c",
      [
        "import pathlib, sqlite3, sys",
        "out = pathlib.Path(sys.argv[1])",
        "out.parent.mkdir(parents=True, exist_ok=True)",
        "if out.exists(): out.unlink()",
        "sql = pathlib.Path(sys.argv[2]).read_text()",
        "db = sqlite3.connect(out)",
        "db.executescript(sql)",
        "db.commit()",
        "db.execute('VACUUM')",
        "db.close()",
      ].join("\n"),
      output,
      sqlTemp,
    ],
    { encoding: "utf8" },
  );
  rmSync(sqlTemp, { force: true });
  if (python.status !== 0) {
    throw new Error(`could not build SQLite seed: ${python.stderr || python.stdout}`);
  }
}

const CGI_JS_FILES = [
  "PhpCgiWebBase.mjs",
  "PhpCgiBase.mjs",
  "breakoutRequest.mjs",
  "parseResponse.mjs",
  "fsOps.mjs",
  "resolveDependencies.mjs",
  "webTransactions.mjs",
  "idbfsSync.mjs",
];

function collectRuntime(projectRoot, config) {
  const phpVersion = config.phpVersion || "8.4";
  const cgiPackage = findPackageDir(projectRoot, "php-cgi-wasm");
  if (!cgiPackage) {
    throw new Error("node_modules/php-cgi-wasm is missing; run php-wasm-static install first");
  }
  const workerModule = `php${phpVersion}-cgi-worker.mjs`;
  const workerSource = join(cgiPackage, workerModule);
  if (!existsSync(workerSource)) {
    throw new Error(`php-cgi-wasm does not include ${workerModule}`);
  }
  const workerWasm = /["']([0-9a-f]{40}\.wasm)["']/.exec(readFileSync(workerSource, "utf8"))?.[1];
  if (!workerWasm) throw new Error(`could not find the PHP ${phpVersion} wasm asset`);

  const runtimeAssets = [
    {
      output: `vendor/php-cgi-wasm/${workerWasm}`,
      source: join(cgiPackage, workerWasm),
      label: `PHP ${phpVersion} WebAssembly runtime`,
      lazy: false,
      packageDir: cgiPackage,
      packageName: "php-cgi-wasm",
    },
  ];
  const sharedLibs = [];
  const extensionPackages = [];
  for (const extension of config.extensions || []) {
    const packageDir = findPackageDir(projectRoot, extension.package);
    if (!packageDir) {
      throw new Error(`extension package ${extension.package} is missing; run php-wasm-static install`);
    }
    extensionPackages.push({ package: extension.package, packageDir });
    for (const file of extension.files || []) {
      runtimeAssets.push({
        output: file.output,
        source: join(packageDir, file.file),
        label: file.label || `${extension.package}/${file.file}`,
        lazy: Boolean(extension.lazy || file.lazy),
        packageDir,
        packageName: extension.package,
      });
      if (file.lib) {
        sharedLibs.push({
          name: file.lib.name || file.file,
          asset: file.output,
          ini: Boolean(file.lib.ini),
        });
      }
    }
  }
  return {
    phpVersion,
    cgiPackage,
    workerModule,
    workerWasm,
    cgiJsFiles: [...CGI_JS_FILES, workerModule],
    runtimeAssets,
    sharedLibs,
    extensionPackages,
  };
}

async function loadSharedRuntimeManifest(projectRoot, sharedConfig) {
  const manifestUrl =
    typeof sharedConfig === "string" ? sharedConfig : sharedConfig?.manifestUrl;
  if (!manifestUrl) throw new Error("sharedRuntime.manifestUrl is required");
  const url = new URL(manifestUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("sharedRuntime.manifestUrl must be an http(s) URL");
  }
  const response = await fetch(url.href, {
    headers: { "User-Agent": "php-wasm-static-template" },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`could not load shared runtime manifest ${url.href} (HTTP ${response.status})`);
  }
  let manifest;
  try {
    manifest = await response.json();
  } catch (error) {
    throw new Error(`shared runtime manifest is not valid JSON: ${url.href}`);
  }
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files)) {
    throw new Error(`unsupported shared runtime manifest format: ${url.href}`);
  }
  return { manifestUrl: url.href, manifest };
}

function matchSharedRuntimeEntries(runtime, shared) {
  const { manifestUrl, manifest } = shared;
  if (manifest.phpVersion && String(manifest.phpVersion) !== runtime.phpVersion) {
    throw new Error(
      `shared runtime at ${manifestUrl} targets PHP ${manifest.phpVersion}, project needs PHP ${runtime.phpVersion}`,
    );
  }
  const byOutput = new Map();
  for (const file of manifest.files) {
    if (!file || typeof file.url !== "string") continue;
    const rel = file.url.split("?")[0].replace(/^\.?\//, "");
    if (byOutput.has(rel)) throw new Error(`duplicate shared runtime asset: ${rel}`);
    byOutput.set(rel, file);
  }
  const entries = new Map();
  for (const asset of runtime.runtimeAssets) {
    const entry = byOutput.get(asset.output);
    const localBytes = readFileSync(asset.source);
    const localHash = hashBytes(localBytes);
    if (!entry) {
      throw new Error(
        `shared runtime at ${manifestUrl} is missing ${asset.output}; rebuild/publish the shared runtime after updating runtime packages`,
      );
    }
    if (entry.hash !== localHash || entry.bytes !== localBytes.length) {
      throw new Error(
        `shared runtime at ${manifestUrl} is stale for ${asset.output} (manifest ${entry.hash || "?"}, installed ${localHash}); rebuild/publish the shared runtime`,
      );
    }
    const url = new URL(entry.url, manifestUrl).href;
    entries.set(asset.output, {
      output: asset.output,
      url,
      hash: localHash,
      bytes: localBytes.length,
      label: asset.label,
      lazy: asset.lazy,
    });
  }
  return entries;
}

export async function buildRuntime({
  projectRoot = process.cwd(),
  configPath = "php-wasm.config.mjs",
  outDir = "dist-runtime",
} = {}) {
  projectRoot = resolve(projectRoot);
  const config = await loadConfig(projectRoot, configPath);
  const out = resolve(projectRoot, outDir);
  const runtime = collectRuntime(projectRoot, config);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const copiedLicenses = new Set();
  for (const asset of runtime.runtimeAssets) {
    const dest = join(out, asset.output);
    copy(asset.source, dest, `${asset.packageName}/${relative(asset.packageDir, asset.source)}`);
    const vendorDir = dirname(dest);
    const key = `${asset.packageDir}:${vendorDir}`;
    if (!copiedLicenses.has(key)) {
      copyLicenseFiles(asset.packageDir, vendorDir);
      copiedLicenses.add(key);
    }
  }
  writeFileSync(join(out, ".nojekyll"), "");

  const files = runtime.runtimeAssets.map((asset) => {
    const fullPath = join(out, asset.output);
    const bytes = statSync(fullPath).size;
    const hash = hashFile(fullPath);
    return { url: `${asset.output}?h=${hash}`, hash, bytes, label: asset.label };
  });
  const manifest = { version: 1, phpVersion: runtime.phpVersion, files };
  const manifestPath = join(out, "runtime-manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(
    `Shared PHP ${runtime.phpVersion} runtime built in ${relative(projectRoot, out) || "."} (${files.length} assets, ${(files.reduce((sum, file) => sum + file.bytes, 0) / 1024 / 1024).toFixed(1)} MiB)`,
  );
  return { outDir: out, manifest };
}

export async function buildDemo({
  projectRoot = process.cwd(),
  templateRoot,
  configPath = "php-wasm.config.mjs",
  outDir = "dist-static-demo",
} = {}) {
  projectRoot = resolve(projectRoot);
  const config = await loadConfig(projectRoot, configPath);
  const out = resolve(projectRoot, outDir);
  const runtime = collectRuntime(projectRoot, config);

  let shared = null;
  let sharedEntries = null;
  if (config.sharedRuntime) {
    shared = await loadSharedRuntimeManifest(projectRoot, config.sharedRuntime);
    sharedEntries = matchSharedRuntimeEntries(runtime, shared);
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "static", "files"), { recursive: true });
  mkdirSync(join(out, "vendor"), { recursive: true });

  const assets = new Map();
  const addAsset = (output, label) => {
    if (assets.has(output)) {
      throw new Error(`duplicate manifest asset: ${output}`);
    }
    assets.set(output, label || output);
  };
  const runtimeAssetUrls = [];
  const deferredFiles = [];

  const cgiVendor = join(out, "vendor", "php-cgi-wasm");
  for (const file of runtime.cgiJsFiles) {
    copy(join(runtime.cgiPackage, file), join(cgiVendor, file), "php-cgi-wasm file");
  }
  copyLicenseFiles(runtime.cgiPackage, cgiVendor);

  if (shared) {
    for (const asset of runtime.runtimeAssets) {
      const entry = sharedEntries.get(asset.output);
      runtimeAssetUrls.push({ output: asset.output, url: entry.url });
      if (entry.lazy) deferredFiles.push({ ...entry, shared: true });
    }
    const copiedLicenses = new Set();
    for (const asset of runtime.runtimeAssets) {
      const vendorDir = join(out, dirname(asset.output));
      const key = `${asset.packageDir}:${vendorDir}`;
      if (!copiedLicenses.has(key)) {
        mkdirSync(vendorDir, { recursive: true });
        copyLicenseFiles(asset.packageDir, vendorDir);
        copiedLicenses.add(key);
      }
    }
  } else {
    const copiedLicenses = new Set();
    for (const asset of runtime.runtimeAssets) {
      const dest = join(out, asset.output);
      copy(asset.source, dest, `${asset.packageName}/${relative(asset.packageDir, asset.source)}`);
      const vendorDir = dirname(dest);
      const key = `${asset.packageDir}:${vendorDir}`;
      if (!copiedLicenses.has(key)) {
        copyLicenseFiles(asset.packageDir, vendorDir);
        copiedLicenses.add(key);
      }
      const bytes = statSync(dest).size;
      const hash = hashFile(dest);
      const url = `./${asset.output}?h=${hash}`;
      runtimeAssetUrls.push({ output: asset.output, url });
      if (asset.lazy) {
        deferredFiles.push({
          url: `${asset.output}?h=${hash}`,
          hash,
          bytes,
          label: asset.label,
          shared: false,
        });
      } else {
        addAsset(asset.output, asset.label);
      }
    }
  }

  const sharedLibs = runtime.sharedLibs;
  const preloads = [];
  for (const file of config.preload || []) {
    copy(join(projectRoot, file.source), join(out, file.output), file.source);
    addAsset(file.output, file.label || file.source);
    preloads.push({ parent: file.parent, name: file.name, asset: file.output });
  }

  const resolveAssetFile = (value, fallback) => {
    if (value) {
      const projectFile = join(projectRoot, value);
      if (existsSync(projectFile)) return projectFile;
      const templateFile = join(templateRoot, value);
      if (existsSync(templateFile)) return templateFile;
      throw new Error(`missing project/template asset: ${value}`);
    }
    return fallback;
  };
  const siteConfigPath = resolveAssetFile(
    config.siteConfig || "site.config.json",
    join(templateRoot, "site.config.json"),
  );
  const siteConfig = JSON.parse(readFileSync(siteConfigPath, "utf8"));

  const bannerConfig = config.demoBanner
    ? {
        enabled: true,
        title: config.demoBanner.title || siteConfig.title || "Browser demo",
        text: config.demoBanner.text || "Runs locally in your browser \u2014 changes persist across reloads.",
        badge: config.demoBanner.badge || "Demo",
        repoUrl: config.demoBanner.repoUrl || siteConfig.repoUrl || "https://github.com",
      }
    : null;
  const bannerSource = bannerConfig
    ? readFileSync(join(templateRoot, "runtime", "browser-demo-banner.js"), "utf8").trim()
    : "";
  const bannerScript = bannerConfig
    ? `window.__BROWSER_DEMO_BANNER__ = ${JSON.stringify(bannerConfig)};\n${bannerSource}\n`
    : "";

  const appAssetRoutes = [...(config.appAssetRoutes || [])];
  if (config.formShim) {
    const shim = config.formShim;
    const asset = shim.asset || "static/files/demo-shim.js";
    const shimDest = join(out, asset);
    mkdirSync(dirname(shimDest), { recursive: true });
    const shimSource = readFileSync(join(templateRoot, "runtime", "form-shim.js"), "utf8");
    writeFileSync(shimDest, bannerScript ? `${bannerScript}${shimSource}` : shimSource);
    addAsset(asset, shim.label || "Browser form shim");
    if (shim.preload) {
      preloads.push({ parent: shim.preload.parent, name: shim.preload.name, asset });
    }
    if (shim.route) {
      appAssetRoutes.push({
        path: shim.route.path,
        asset,
        type: shim.route.type || "text/javascript; charset=utf-8",
      });
    }
  }

  let seedRuntime = null;
  if (config.seed) {
    const seed = config.seed;
    buildSqliteSeed(projectRoot, out, seed);
    addAsset(seed.output, seed.label || "SQLite database");
    preloads.push({ parent: seed.parent, name: seed.name, asset: seed.output });
    seedRuntime = {
      asset: seed.output,
      source: `${seed.parent.replace(/\/+$/, "")}/${seed.name}`,
      persist: seed.persist,
      live: seed.live,
      marker: seed.marker,
    };
  }

  const logoPath = resolveAssetFile(config.logo || "assets/logo.svg", join(templateRoot, "assets", "logo.svg"));
  const logoSvg = readFileSync(logoPath, "utf8").trim();
  const favicon = `data:image/svg+xml,${encodeURIComponent(logoSvg)}`;
  const loaderCss = readFileSync(join(templateRoot, "runtime", "loader", "loader.css"), "utf8").trim();
  const bootstrapSource = readFileSync(join(templateRoot, "runtime", "loader", "bootstrap.js"), "utf8")
    .replace(/^export\s+/gm, "")
    .trim();
  const replacements = {
    "__LOADER_CSS__": loaderCss,
    "__LOGO_SVG__": logoSvg,
    "__LOGO_FAVICON__": favicon,
    "__SITE_TITLE__": escapeHtml(siteConfig.title || "PHP Browser Demo"),
    "__SITE_TAGLINE__": escapeHtml(siteConfig.tagline || ""),
    "__REPO_URL__": escapeHtml(siteConfig.repoUrl || "#"),
    "__REPO_LABEL__": escapeHtml(siteConfig.repoLabel || "source"),
    "/*__BOOTSTRAP_INLINE__*/": bootstrapSource,
  };
  for (const page of ["index.html", "404.html"]) {
    let html = readFileSync(join(templateRoot, "runtime", "pages", page), "utf8");
    for (const [marker, value] of Object.entries(replacements)) {
      if (!html.includes(marker)) throw new Error(`${page} is missing marker ${marker}`);
      html = html.split(marker).join(value);
    }
    if (/__(?:LOADER_CSS|LOGO_SVG|LOGO_FAVICON|SITE_TITLE|SITE_TAGLINE|REPO_URL|REPO_LABEL)__/.test(html)) {
      throw new Error(`${page} has unresolved template markers`);
    }
    if (bannerConfig) {
      html = html.replace("</body>", `<script>\n${bannerScript}</script>\n</body>`);
    }
    writeFileSync(join(out, page), html);
  }
  addAsset("index.html", config.labels?.index || "Loading page");
  addAsset("404.html", config.labels?.fallback || "Deep-link fallback");
  writeFileSync(join(out, ".nojekyll"), "");

  const assetUrls = {};
  const manifestFiles = [...assets.entries()].map(([path, label]) => {
    const fullPath = join(out, path);
    const bytes = statSync(fullPath).size;
    const hash = hashFile(fullPath);
    assetUrls[path] = `./${path}?h=${hash}`;
    return { url: `${path}?h=${hash}`, hash, bytes, label };
  });
  for (const entry of runtimeAssetUrls) {
    assetUrls[entry.output] = entry.url;
  }
  const manifestPath = join(out, "static", "manifest.json");
  const runtimeManifestFiles = [];
  if (shared) {
    for (const asset of runtime.runtimeAssets) {
      const entry = sharedEntries.get(asset.output);
      if (entry.lazy) continue;
      runtimeManifestFiles.push({
        url: entry.url,
        hash: entry.hash,
        bytes: entry.bytes,
        label: entry.label,
      });
    }
  }
  const manifestData = { files: manifestFiles };
  if (shared) {
    manifestData.runtime = {
      manifestUrl: shared.manifestUrl,
      cache: RUNTIME_CACHE_NAME,
      files: runtimeManifestFiles,
      deferredFiles: deferredFiles.map((entry) => ({
        url: entry.url,
        hash: entry.hash,
        bytes: entry.bytes,
        label: entry.label,
      })),
    };
  } else if (deferredFiles.length) {
    manifestData.deferredFiles = deferredFiles;
  }
  writeFileSync(manifestPath, JSON.stringify(manifestData, null, 2) + "\n");
  const finalManifestHash = hashFile(manifestPath);
  assetUrls["static/manifest.json"] = `./static/manifest.json?h=${finalManifestHash}`;

  const runtimeConfig = {
    assetUrls,
    sharedRuntime: Boolean(shared),
    runtimeAssetUrls: runtimeAssetUrls.map((entry) => entry.url),
    phpVersion: runtime.phpVersion,
    entrypoint: config.entrypoint || "index.php",
    docroot: config.docroot || "/preload/www",
    preloads,
    sharedLibs,
    appAssetRoutes,
    staticFileRequest: config.staticFileRequest || null,
    seed: seedRuntime,
  };
  let sw = readFileSync(join(templateRoot, "runtime", "sw.mjs"), "utf8");
  for (const marker of ["__PHP_WORKER_MODULE__", "__RUNTIME_CONFIG__"]) {
    if (!sw.includes(marker)) throw new Error(`runtime/sw.mjs is missing marker ${marker}`);
  }
  sw = sw
    .replace("__PHP_WORKER_MODULE__", runtime.workerModule)
    .replace("__RUNTIME_CONFIG__", JSON.stringify(runtimeConfig, null, 2));
  writeFileSync(join(out, "sw.mjs"), sw);

  const versionLine = [
    `php-cgi-wasm ${packageVersion(runtime.cgiPackage)}`,
    ...runtime.extensionPackages.map((ext) => `${ext.package} ${packageVersion(ext.packageDir)}`),
  ].join(", ");
  const runtimeDesc = shared ? `shared runtime ${shared.manifestUrl}` : "bundled runtime";
  const totalManifestFiles = manifestFiles.length + (shared ? runtimeManifestFiles.length : 0) + 2;
  const runtimeBytes = runtimeManifestFiles.reduce((sum, file) => sum + file.bytes, 0);
  console.log(
    `Static demo built in ${relative(projectRoot, out) || "."} (${totalManifestFiles} manifest files, manifest ${finalManifestHash}, ${runtimeDesc}${shared ? `, ${(runtimeBytes / 1024 / 1024).toFixed(1)} MiB shared runtime not copied` : ""})`,
  );
  console.log(`versions: ${versionLine}`);
  return {
    outDir: out,
    config,
    manifestHash: finalManifestHash,
    manifestFiles,
    runtimeManifestFiles,
    runtimeConfig,
  };
}

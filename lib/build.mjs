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
const hashFile = (fullPath) =>
  createHash("sha256").update(readFileSync(fullPath)).digest("hex").slice(0, ASSET_HASH_LENGTH);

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

export async function buildDemo({
  projectRoot = process.cwd(),
  templateRoot,
  configPath = "php-wasm.config.mjs",
  outDir = "dist-static-demo",
} = {}) {
  projectRoot = resolve(projectRoot);
  const config = await loadConfig(projectRoot, configPath);
  const out = resolve(projectRoot, outDir);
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
  const cgiVendor = join(out, "vendor", "php-cgi-wasm");
  for (const file of [
    "PhpCgiWebBase.mjs",
    "PhpCgiBase.mjs",
    workerModule,
    "breakoutRequest.mjs",
    "parseResponse.mjs",
    "fsOps.mjs",
    "resolveDependencies.mjs",
    "webTransactions.mjs",
    "idbfsSync.mjs",
    workerWasm,
  ]) {
    copy(join(cgiPackage, file), join(cgiVendor, file), "php-cgi-wasm file");
  }
  copyLicenseFiles(cgiPackage, cgiVendor);
  addAsset(`vendor/php-cgi-wasm/${workerWasm}`, `PHP ${phpVersion} WebAssembly runtime`);

  const sharedLibs = [];
  const copiedLicenses = new Set();
  for (const extension of config.extensions || []) {
    const packageDir = findPackageDir(projectRoot, extension.package);
    if (!packageDir) {
      throw new Error(`extension package ${extension.package} is missing; run php-wasm-static install`);
    }
    for (const file of extension.files || []) {
      const dest = join(out, file.output);
      copy(join(packageDir, file.file), dest, `${extension.package}/${file.file}`);
      addAsset(file.output, file.label || `${extension.package}/${file.file}`);
      if (file.lib) {
        sharedLibs.push({
          name: file.lib.name || file.file,
          asset: file.output,
          ini: Boolean(file.lib.ini),
        });
      }
      const vendorDir = dirname(dest);
      const licenseKey = `${packageDir}:${vendorDir}`;
      if (!copiedLicenses.has(licenseKey)) {
        copyLicenseFiles(packageDir, vendorDir);
        copiedLicenses.add(licenseKey);
      }
    }
  }

  const preloads = [];
  for (const file of config.preload || []) {
    copy(join(projectRoot, file.source), join(out, file.output), file.source);
    addAsset(file.output, file.label || file.source);
    preloads.push({ parent: file.parent, name: file.name, asset: file.output });
  }

  const appAssetRoutes = [...(config.appAssetRoutes || [])];
  if (config.formShim) {
    const shim = config.formShim;
    const asset = shim.asset || "static/files/demo-shim.js";
    copy(join(templateRoot, "runtime", "form-shim.js"), join(out, asset), "form shim");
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
  const logoPath = resolveAssetFile(config.logo || "assets/logo.svg", join(templateRoot, "assets", "logo.svg"));
  const siteConfig = JSON.parse(readFileSync(siteConfigPath, "utf8"));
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
    writeFileSync(join(out, page), html);
  }
  addAsset("index.html", config.labels?.index || "Loading page");
  addAsset("404.html", config.labels?.fallback || "Deep-link fallback");
  writeFileSync(join(out, ".nojekyll"), "");

  const assetHashes = {};
  const manifestFiles = [...assets.entries()].map(([path, label]) => {
    const fullPath = join(out, path);
    const bytes = statSync(fullPath).size;
    const hash = hashFile(fullPath);
    assetHashes[path] = hash;
    return { url: `${path}?h=${hash}`, hash, bytes, label };
  });
  const manifestPath = join(out, "static", "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ files: manifestFiles }, null, 2) + "\n");
  const manifestHash = hashFile(manifestPath);
  assetHashes["static/manifest.json"] = manifestHash;

  const runtimeConfig = {
    assetHashes,
    phpVersion,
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
    .replace("__PHP_WORKER_MODULE__", workerModule)
    .replace("__RUNTIME_CONFIG__", JSON.stringify(runtimeConfig, null, 2));
  writeFileSync(join(out, "sw.mjs"), sw);

  const packageVersion = (packageDir) => {
    try {
      return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).version || "?";
    } catch {
      return "?";
    }
  };
  const versionLine = [
    `php-cgi-wasm ${packageVersion(cgiPackage)}`,
    ...(config.extensions || [])
      .filter((ext, index, list) => list.findIndex((e) => e.package === ext.package) === index)
      .map((ext) => `${ext.package} ${packageVersion(findPackageDir(projectRoot, ext.package))}`),
  ].join(", ");
  console.log(
    `Static demo built in ${relative(projectRoot, out) || "."} (${manifestFiles.length + 2} manifest files, ${(manifestFiles.reduce((sum, file) => sum + file.bytes, 0) / 1024 / 1024).toFixed(1)} MiB), manifest ${manifestHash}`,
  );
  console.log(`versions: ${versionLine}`);
  return { outDir: out, config, manifestHash, manifestFiles, runtimeConfig };
}

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Script } from "node:vm";
import { loadConfig } from "./config.mjs";

const HASH_LENGTH = 16;
const fail = (message) => {
  throw new Error(message);
};
const hashBytes = (bytes) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, HASH_LENGTH);
const manifestHashOf = (path) => hashBytes(readFileSync(path));

function checkFileEntry(file, context) {
  if (!file || !file.url || !file.hash || !file.label || !Number.isFinite(file.bytes)) {
    fail(`${context} has incomplete manifest entry: ${JSON.stringify(file)}`);
  }
  if (file.hash.length !== HASH_LENGTH) fail(`${context} has bad hash length for ${file.url}`);
  if (!file.url.endsWith(`?h=${file.hash}`)) fail(`${context} url/hash mismatch for ${file.url}`);
}

function validateLocalFiles(files, out, context) {
  const seen = new Set();
  for (const file of files) {
    checkFileEntry(file, context);
    if (/^[a-z]+:\/\//i.test(file.url)) fail(`${context} must use a relative URL: ${file.url}`);
    const rel = file.url.split("?")[0];
    if (seen.has(rel)) fail(`${context} has duplicate asset ${rel}`);
    seen.add(rel);
    const full = join(out, rel);
    if (!existsSync(full)) fail(`${context} references missing file ${rel}`);
    const bytes = readFileSync(full);
    if (bytes.length !== file.bytes) fail(`${context} size mismatch for ${rel}`);
    if (hashBytes(bytes) !== file.hash) fail(`${context} hash mismatch for ${rel}`);
  }
  return seen;
}

function currentExtensionOutputs(config) {
  const nonLazy = [];
  const lazy = [];
  for (const extension of config.extensions || []) {
    for (const file of extension.files || []) {
      if (extension.lazy || file.lazy) lazy.push(file.output);
      else nonLazy.push(file.output);
    }
  }
  return { nonLazy, lazy };
}

export async function validateRuntime({
  projectRoot = process.cwd(),
  configPath = "php-wasm.config.mjs",
  outDir = "dist-runtime",
} = {}) {
  projectRoot = resolve(projectRoot);
  const out = resolve(projectRoot, outDir);
  const config = await loadConfig(projectRoot, configPath);
  const manifestPath = join(out, "runtime-manifest.json");
  if (!existsSync(manifestPath)) fail(`missing runtime manifest: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || !manifest.files.length) {
    fail("runtime manifest has no files or unsupported version");
  }
  const seen = validateLocalFiles(manifest.files, out, "runtime manifest");
  for (const output of currentExtensionOutputs(config).nonLazy) {
    if (!seen.has(output)) fail(`runtime manifest missing extension asset ${output}`);
  }
  for (const output of currentExtensionOutputs(config).lazy) {
    if (!seen.has(output)) fail(`runtime manifest missing extension asset ${output}`);
  }
  if (![...seen].some((path) => /^vendor\/php-cgi-wasm\/[0-9a-f]{40}\.wasm$/.test(path))) {
    fail("runtime manifest missing the PHP WebAssembly runtime");
  }
  const hash = manifestHashOf(manifestPath);
  console.log(
    `PHP-WASM runtime valid: ${manifest.files.length} runtime assets, ${(
      manifest.files.reduce((sum, file) => sum + file.bytes, 0) / 1024 / 1024
    ).toFixed(1)} MiB, manifest ${hash}`,
  );
  return { outDir: out, manifestHash: hash, files: manifest.files };
}

export async function validateDemo({
  projectRoot = process.cwd(),
  templateRoot,
  configPath = "php-wasm.config.mjs",
  outDir = "dist-static-demo",
} = {}) {
  projectRoot = resolve(projectRoot);
  const out = resolve(projectRoot, outDir);
  const config = await loadConfig(projectRoot, configPath);
  const manifestPath = join(out, "static", "manifest.json");
  if (!existsSync(manifestPath)) fail(`missing built manifest: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  if (!files.length) fail("manifest has no files");

  const shared = Boolean(config.sharedRuntime);
  const extensionOutputs = currentExtensionOutputs(config);
  const expected = {
    preload: (config.preload || []).map((file) => file.output),
    seed: config.seed ? config.seed.output : null,
    formShim: config.formShim ? config.formShim.asset || "static/files/demo-shim.js" : null,
  };
  const localOutputs = [
    ...expected.preload,
    ...(expected.seed ? [expected.seed] : []),
    ...(expected.formShim ? [expected.formShim] : []),
  ];

  const seen = validateLocalFiles(files, out, "manifest");
  for (const required of ["index.html", "404.html", ...localOutputs]) {
    if (!seen.has(required)) fail(`manifest missing expected output ${required}`);
  }

  if (shared) {
    const runtime = manifest.runtime;
    if (!runtime || !Array.isArray(runtime.files) || !runtime.files.length) {
      fail("shared runtime manifest section is missing or empty");
    }
    const runtimeSeen = new Set();
    const runtimeOutputFor = (file) => {
      const pathname = new URL(file.url).pathname;
      const marker = "/vendor/";
      const index = pathname.indexOf(marker);
      return index >= 0 ? pathname.slice(index + 1) : pathname.slice(1);
    };
    for (const file of [...runtime.files, ...(Array.isArray(runtime.deferredFiles) ? runtime.deferredFiles : [])]) {
      checkFileEntry(file, "shared runtime");
      if (!/^https?:\/\//i.test(file.url)) fail(`shared runtime asset must use an absolute URL: ${file.url}`);
      const output = runtimeOutputFor(file);
      if (runtimeSeen.has(output)) fail(`duplicate shared runtime asset ${output}`);
      runtimeSeen.add(output);
      const hashParam = new URL(file.url).searchParams.get("h");
      if (hashParam !== file.hash) fail(`shared runtime url/hash mismatch for ${file.url}`);
      if (!runtime.manifestUrl || !file.url.startsWith(new URL(".", runtime.manifestUrl).href)) {
        fail(`shared runtime asset is not under the runtime manifest base URL: ${file.url}`);
      }
    }
    for (const output of [...extensionOutputs.nonLazy, ...extensionOutputs.lazy]) {
      if (!runtimeSeen.has(output)) fail(`shared runtime missing expected asset ${output}`);
    }
    if (![...runtimeSeen].some((path) => /^vendor\/php-cgi-wasm\/[0-9a-f]{40}\.wasm$/.test(path))) {
      fail("shared runtime missing the PHP WebAssembly runtime");
    }
  } else {
    for (const required of extensionOutputs.nonLazy) {
      if (!seen.has(required)) fail(`manifest missing expected output ${required}`);
    }
    const deferred = Array.isArray(manifest.deferredFiles) ? manifest.deferredFiles : [];
    const deferredSeen = validateLocalFiles(deferred, out, "deferred manifest");
    for (const required of extensionOutputs.lazy) {
      if (seen.has(required) || deferredSeen.has(required)) continue;
      fail(`manifest missing deferred extension output ${required}`);
    }
    if (![...seen].some((path) => /^vendor\/php-cgi-wasm\/[0-9a-f]{40}\.wasm$/.test(path))) {
      fail("manifest missing the PHP WebAssembly runtime");
    }
  }

  for (const required of ["index.html", "404.html", "sw.mjs", "static/manifest.json"]) {
    if (!existsSync(join(out, required))) fail(`missing built file ${required}`);
  }
  const manifestHash = manifestHashOf(manifestPath);
  const sw = readFileSync(join(out, "sw.mjs"), "utf8");
  for (const marker of ["__ASSET_HASHES__", "__RUNTIME_CONFIG__", "__PHP_WORKER_MODULE__"]) {
    if (sw.includes(marker)) fail(`sw.mjs still contains ${marker}`);
  }
  if (!sw.includes(`./static/manifest.json?h=${manifestHash}`)) {
    fail("sw.mjs manifest URL hash does not match built manifest");
  }
  if (shared && !sw.includes(`"sharedRuntime": true`)) {
    fail("sw.mjs is not configured for shared runtime assets");
  }
  execFileSync(process.execPath, ["--check", join(out, "sw.mjs")], { stdio: "inherit" });

  const resolveProjectOrTemplate = (value, fallback) => {
    if (value) {
      const projectFile = join(projectRoot, value);
      if (existsSync(projectFile)) return projectFile;
      const templateFile = join(templateRoot, value);
      if (existsSync(templateFile)) return templateFile;
      fail(`missing project/template asset: ${value}`);
    }
    return fallback;
  };
  const siteConfigPath = resolveProjectOrTemplate(
    config.siteConfig || "site.config.json",
    join(templateRoot, "site.config.json"),
  );
  const siteConfig = JSON.parse(readFileSync(siteConfigPath, "utf8"));
  for (const page of ["index.html", "404.html"]) {
    const html = readFileSync(join(out, page), "utf8");
    if (/__(?:LOADER_CSS|LOGO_SVG|LOGO_FAVICON|SITE_TITLE|SITE_TAGLINE|REPO_URL|REPO_LABEL)__/.test(html)) {
      fail(`${page} has unresolved template markers`);
    }
    if (!html.includes(`href="${String(siteConfig.repoUrl || "").replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`)) {
      fail(`${page} is missing repository link`);
    }
    if (
      !html.includes("<svg") ||
      !html.includes("asset-list") ||
      !html.includes("startStaticDemo") ||
      !html.includes("--track: #22303d")
    ) {
      fail(`${page} is missing loader markup, styles, or script`);
    }
    for (const match of html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) {
      try {
        new Script(match[1]);
      } catch (error) {
        fail(`${page} script syntax error: ${error.message}`);
      }
    }
  }
  const css = readFileSync(join(templateRoot, "runtime", "loader", "loader.css"), "utf8");
  if (/url\(\s*["']?https?:/i.test(css) || css.includes("@import")) {
    fail("loader.css must not load remote assets");
  }
  const runtimeCount = shared ? manifest.runtime.files.length : 0;
  console.log(
    `PHP-WASM static demo valid: ${files.length} app assets${shared ? `, ${runtimeCount} shared runtime assets` : ""}, manifest ${manifestHash}, sw.mjs syntax OK`,
  );
  return { outDir: out, manifestHash, manifestFiles: files };
}

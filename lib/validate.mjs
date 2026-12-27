import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Script } from "node:vm";
import { loadConfig } from "./config.mjs";

const HASH_LENGTH = 16;
const fail = (message) => {
  throw new Error(message);
};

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

  const outputs = new Set();
  for (const extension of config.extensions || []) {
    for (const file of extension.files || []) outputs.add(file.output);
  }
  for (const file of config.preload || []) outputs.add(file.output);
  if (config.seed) outputs.add(config.seed.output);
  if (config.formShim) outputs.add(config.formShim.asset || "static/files/demo-shim.js");

  const seen = new Set();
  for (const file of files) {
    if (!file.url || !file.hash || !file.label || !Number.isFinite(file.bytes)) {
      fail(`incomplete manifest entry: ${JSON.stringify(file)}`);
    }
    if (file.hash.length !== HASH_LENGTH) fail(`bad hash length for ${file.url}`);
    if (!file.url.endsWith(`?h=${file.hash}`)) fail(`url/hash mismatch for ${file.url}`);
    const rel = file.url.split("?")[0];
    if (seen.has(rel)) fail(`duplicate manifest asset ${rel}`);
    seen.add(rel);
    const full = join(out, rel);
    if (!existsSync(full)) fail(`manifest references missing file ${rel}`);
    const bytes = readFileSync(full);
    if (bytes.length !== file.bytes) fail(`size mismatch for ${rel}`);
    const actual = createHash("sha256").update(bytes).digest("hex").slice(0, HASH_LENGTH);
    if (actual !== file.hash) fail(`hash mismatch for ${rel}`);
  }
  for (const required of ["index.html", "404.html", ...outputs]) {
    if (!seen.has(required)) fail(`manifest missing expected output ${required}`);
  }
  for (const required of ["index.html", "404.html", "sw.mjs", "static/manifest.json"]) {
    if (!existsSync(join(out, required))) fail(`missing built file ${required}`);
  }
  const manifestHash = createHash("sha256")
    .update(readFileSync(manifestPath))
    .digest("hex")
    .slice(0, HASH_LENGTH);
  const sw = readFileSync(join(out, "sw.mjs"), "utf8");
  for (const marker of ["__ASSET_HASHES__", "__RUNTIME_CONFIG__", "__PHP_WORKER_MODULE__"]) {
    if (sw.includes(marker)) fail(`sw.mjs still contains ${marker}`);
  }
  if (!sw.includes(`"static/manifest.json": "${manifestHash}"`)) {
    fail("sw.mjs manifest hash does not match built manifest");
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
  console.log(
    `PHP-WASM static demo valid: ${files.length} manifest assets, manifest ${manifestHash}, sw.mjs syntax OK`,
  );
  return { outDir: out, manifestHash, manifestFiles: files };
}

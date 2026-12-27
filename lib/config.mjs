import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export async function loadConfig(projectRoot, configPath = "php-wasm.config.mjs") {
  const fullPath = resolve(projectRoot, configPath);
  if (!existsSync(fullPath)) {
    throw new Error(`config not found: ${fullPath}`);
  }
  const url = `${pathToFileURL(fullPath).href}?t=${Date.now()}`;
  const module = await import(url);
  const config = module.default ?? module.config;
  if (!config || typeof config !== "object") {
    throw new Error(`config must export an object: ${fullPath}`);
  }
  return config;
}

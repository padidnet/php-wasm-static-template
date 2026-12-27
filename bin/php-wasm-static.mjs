#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.mjs";
import { buildDemo, buildRuntime } from "../lib/build.mjs";
import { validateDemo, validateRuntime } from "../lib/validate.mjs";
import { serveDemo } from "../lib/serve.mjs";

const templateRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        index++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function usage() {
  console.log(`Usage: php-wasm-static <command> [options]

Commands:
  install          Install the npm runtime packages listed in php-wasm.config.mjs
  build            Build dist-static-demo/
  validate         Verify the built manifest, hashes, pages, and Service Worker
  build-runtime    Build a reusable shared runtime artifact (dist-runtime/)
  validate-runtime Verify a shared runtime manifest and its asset hashes
  serve            Serve the built demo locally
  publish          Publish a built demo/runtime to a git branch (gh-pages by default)

Options:
  --project <dir>       Project root containing php-wasm.config.mjs (default: .)
  --config <file>       Config filename (default: php-wasm.config.mjs)
  --out <dir>           Build output directory (default: dist-static-demo)
  --port <number>       Port for serve (default: 8080)
  --base-path <path>    Base path for serve (default: /)
`);
}

const { flags, positionals } = parseArgs(process.argv.slice(2));
const command = positionals[0] || "build";
const projectRoot = resolve(flags.project || process.cwd());
const configPath = flags.config || "php-wasm.config.mjs";

try {
  if (command === "help" || command === "--help" || flags.help) {
    usage();
    process.exit(0);
  }
  if (command === "install") {
    const config = await loadConfig(projectRoot, configPath);
    const dependencies = Array.isArray(config.dependencies) ? config.dependencies : [];
    if (!dependencies.length) {
      console.log("No runtime dependencies listed in config");
      process.exit(0);
    }
    const result = spawnSync(
      "npm",
      ["install", "--no-save", "--no-package-lock", "--ignore-scripts", ...dependencies],
      { cwd: projectRoot, stdio: "inherit" },
    );
    process.exit(result.status ?? 1);
  }
  if (command === "build") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = resolve(projectRoot, flags.out || config.outDir || "dist-static-demo");
    await buildDemo({ projectRoot, templateRoot, configPath, outDir });
  } else if (command === "validate") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = resolve(projectRoot, flags.out || config.outDir || "dist-static-demo");
    await validateDemo({ projectRoot, templateRoot, configPath, outDir });
  } else if (command === "build-runtime") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = resolve(projectRoot, flags.out || config.runtimeOutDir || "dist-runtime");
    await buildRuntime({ projectRoot, configPath, outDir });
  } else if (command === "validate-runtime") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = resolve(projectRoot, flags.out || config.runtimeOutDir || "dist-runtime");
    await validateRuntime({ projectRoot, configPath, outDir });
  } else if (command === "serve") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = resolve(projectRoot, flags.out || config.outDir || "dist-static-demo");
    serveDemo({
      outDir,
      port: Number(flags.port || process.env.PORT || 8080),
      host: flags.host || process.env.HOST || "127.0.0.1",
      basePath: flags["base-path"] || process.env.BASE_PATH || "/",
    });
  } else if (command === "publish") {
    const config = await loadConfig(projectRoot, configPath);
    const outDir = positionals[1] || flags.out || config.outDir || "dist-static-demo";
    const branch = positionals[2] || "gh-pages";
    const message = positionals[3] || config.publishMessage || "Update static PHP-WASM demo";
    const result = spawnSync(
      "bash",
      [
        resolve(templateRoot, "scripts", "publish-demo-branch.sh"),
        resolve(projectRoot, outDir),
        branch,
        message,
      ],
      {
        cwd: projectRoot,
        stdio: "inherit",
        env: {
          ...process.env,
          PUBLISH_AUTHOR_NAME: config.publisher?.name || "",
          PUBLISH_AUTHOR_EMAIL: config.publisher?.email || "",
        },
      },
    );
    process.exit(result.status ?? 1);
  } else {
    console.error(`Unknown command: ${command}`);
    usage();
    process.exit(1);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

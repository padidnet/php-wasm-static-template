import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize, resolve, extname } from "node:path";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".so": "application/octet-stream",
  ".sqlite": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
};

export function serveDemo({
  outDir,
  port = 8080,
  host = "127.0.0.1",
  basePath = "/",
} = {}) {
  const root = resolve(outDir);
  if (!existsSync(join(root, "index.html"))) {
    throw new Error(`not a built demo directory: ${root}`);
  }
  const base = `/${String(basePath || "/").replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/");
  return http
    .createServer((request, response) => {
      try {
        const url = new URL(request.url || "/", `http://${host}:${port}`);
        if (!url.pathname.startsWith(base)) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Not found");
          return;
        }
        let rel = normalize(decodeURIComponent(url.pathname.slice(base.length))).replace(/^\/+/, "");
        if (!rel || rel === "." || rel.endsWith("/")) {
          rel = rel && rel !== "." ? `${rel}index.html` : "index.html";
        }
        const file = join(root, rel);
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
          const notFound = join(root, "404.html");
          if (existsSync(notFound)) {
            response.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
            response.end(readFileSync(notFound));
          } else {
            response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            response.end("Not found");
          }
          return;
        }
        response.writeHead(200, {
          "Content-Type": mime[extname(file)] || "application/octet-stream",
          "Cache-Control": "no-cache",
        });
        response.end(readFileSync(file));
      } catch (error) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        response.end(String(error));
      }
    })
    .listen(port, host, () => {
      console.log(`Serving ${root} at http://${host}:${port}${base}`);
    });
}

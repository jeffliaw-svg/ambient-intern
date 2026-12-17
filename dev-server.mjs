// Local server: serves the page and the API routes, for running on a Mac
// without any cloud hosting. Usage: node dev-server.mjs  (then open http://localhost:3000)
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

// Load .env if present (simple KEY=value lines).
try {
  const env = await fs.readFile(path.join(root, ".env"), "utf8");
  for (const line of env.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}

const routes = {
  "/api/token": () => import("./api/token.js"),
  "/api/spot": () => import("./api/spot.js"),
  "/api/research": () => import("./api/research.js"),
  "/api/more": () => import("./api/more.js"),
  "/api/config": () => import("./api/config.js"),
  "/api/account": () => import("./api/account.js"),
};
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (routes[url.pathname]) {
      const mod = await routes[url.pathname]();
      return await mod.default(req, res);
    }
    let p = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = path.join(root, "public", path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(path.join(root, "public"))) throw new Error("bad path");
    const body = await fs.readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch (e) {
    if (!res.headersSent) res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => console.log(`Ambient intern running at http://localhost:${port}`));

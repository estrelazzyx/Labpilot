import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const files = new Map([
  ["/", { file: "index.html", type: "text/html" }],
  ["/companion.js", { file: "companion.js", type: "text/javascript" }],
  ["/companion.css", { file: "companion.css", type: "text/css" }],
]);
for (const asset of files.values()) asset.body = await readFile(new URL(asset.file, import.meta.url));

const port = Number(process.env.COMPANION_UI_PORT ?? "8080");
const host = process.env.COMPANION_UI_LOCAL === "1" ? "127.0.0.1" : "0.0.0.0";
createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 }, (req, res) => {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (req.method === "GET" && req.url === "/health") { res.writeHead(204).end(); return; }
  const entry = req.method === "GET" && files.get(req.url);
  if (!entry) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": entry.type + "; charset=utf-8" }).end(entry.body);
}).listen(port, host, function () {
  console.log("Companion UI port " + this.address().port);
});

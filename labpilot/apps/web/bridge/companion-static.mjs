import { createHash } from "node:crypto";

// Each response must match the assets shipped in this release. Only these paths
// are read from the socket on the separate Docker/loopback UI port.
export const companionAssets = new Map([
  ["/", { type: "text/html", bytes: 2211, hash: "1954fa1bd6e35baa81256fe5e1f1c86a2de2c89b5df5a20c7d6cccbc26f1f3fd" }],
  ["/companion.js", { type: "text/javascript", bytes: 8605, hash: "24ade7c874d37390f7f3cb53cd2c28787043609eab3dd3dd6767c8e2dd49bec2" }],
  ["/companion.css", { type: "text/css", bytes: 3117, hash: "511d5e8d1b4a2cbae747ee1378b483e95e5830f58768bd27e22c1bc87b4f07f3" }],
]);

export async function fetchCompanionAsset(port, path) {
  const asset = companionAssets.get(path);
  if (!asset) throw new Error("Unknown Companion asset.");
  const url = "http://127.0.0.1:" + port + path;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1800) });
  if (!response.ok || !response.body) throw new Error("Companion asset unavailable.");
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > asset.bytes) throw new Error("Companion asset mismatch.");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks, length);
  if (length !== asset.bytes || createHash("sha256").update(data).digest("hex") !== asset.hash) {
    throw new Error("Companion asset mismatch.");
  }
  return data;
}

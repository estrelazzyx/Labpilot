import { closeSync, fsyncSync, openSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

const { url, model, ledger } = JSON.parse(process.env.LABPILOT_PINNED_SINGLE_TRANSPORT);
delete process.env.LABPILOT_PINNED_SINGLE_TRANSPORT;
const endpoint = new URL(url);
if (!(endpoint.protocol === "https:" || endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1") ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    typeof model !== "string" || !model || typeof ledger !== "string" || !ledger) {
  throw new Error("单次验收的传输配置无效。");
}
const send = endpoint.protocol === "https:" ? httpsRequest : httpRequest;

async function guardedFetch(input, options) {
  const request = new Request(input, options);
  if (request.url !== endpoint.href || request.method !== "POST") {
    throw new Error("单次验收拒绝未批准的目标。");
  }
  const body = Buffer.from(await request.arrayBuffer());
  if (JSON.parse(body)?.model !== model) throw new Error("单次验收拒绝未批准的模型。");
  request.signal.throwIfAborted();
  // Claim the slot before network I/O across overlapping calls, child processes, and Bridge restarts.
  const slot = openSync(ledger, "wx", 0o600);
  try { fsyncSync(slot); } finally { closeSync(slot); }
  const headers = Object.fromEntries(request.headers);
  headers["content-length"] = String(body.length);
  return new Promise((resolve, reject) => {
    const outgoing = send(endpoint, { method: "POST", headers, signal: request.signal, agent: false }, response => {
      const status = response.statusCode;
      if (!status || (status >= 300 && status < 400)) {
        response.destroy();
        reject(new Error("单次验收拒绝服务重定向。"));
        return;
      }
      const empty = status === 204 || status === 205;
      if (empty) response.resume();
      const responseHeaders = [];
      for (const [key, value] of Object.entries(response.headers)) {
        for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
          responseHeaders.push([key, item]);
        }
      }
      resolve(new Response(empty ? null : Readable.toWeb(response), { status, headers: responseHeaders }));
    });
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}

// RPC configures Undici after loading preloads. Its install() assigns global fetch;
// this protected getter remains in effect for the entire dedicated RPC process.
Object.defineProperty(globalThis, "fetch", {
  configurable: false,
  get: () => guardedFetch,
  set() {},
});

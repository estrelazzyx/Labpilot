import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a guarded POST survives fetch installation and cannot be repeated by a replacement child", async () => {
  const root = await mkdtemp(join(tmpdir(), "lp-one-shot-"));
  let received = 0;
  const server = createServer((req, res) => {
    received++;
    req.resume();
    res.writeHead(503).end("mock");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/v1/chat/completions";
  const policy = { url, model: "fixture", ledger: join(root, "ledger") };
  const code = `
    const request = fetch;
    globalThis.fetch = () => { throw Error("guard overwritten"); };
    if (fetch !== request) throw Error("guard overwritten");
    try {
      const response = await fetch(${JSON.stringify(url)}, { method: "POST", body: '{"model":"fixture"}' });
      process.exitCode = response.status === 503 ? 0 : 7;
    } catch (error) {
      process.exitCode = error.code === "EEXIST" ? 9 : 8;
    }
  `;
  const child = () => new Promise((resolve, reject) => {
    const processChild = spawn(process.execPath, ["--import", new URL("./single-transport-preload.mjs", import.meta.url).href,
      "--input-type=module", "-e", code], { env: { ...process.env, LABPILOT_PINNED_SINGLE_TRANSPORT: JSON.stringify(policy) } });
    processChild.on("error", reject);
    processChild.on("exit", resolve);
  });
  try {
    assert.deepEqual((await Promise.all([child(), child()])).sort(), [0, 9]);
    assert.equal(await child(), 9);
    assert.equal(received, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

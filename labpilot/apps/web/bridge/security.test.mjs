import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptsWebSocketRequest,
  checkBridgeAuth,
  requireAbsolutePath,
  requireConfiguredProject,
  requireSessionPath,
  rpcCommands,
  validateExtensionResponse,
} from "./security.mjs";

test("accepts only loopback websocket hosts and known origins", () => {
  assert.equal(acceptsWebSocketRequest("http://127.0.0.1:5173", "127.0.0.1:8788", 8788), true);
  assert.equal(acceptsWebSocketRequest(undefined, "localhost:8788", 8788), true);
  assert.equal(acceptsWebSocketRequest("https://attacker.example", "127.0.0.1:8788", 8788), false);
  assert.equal(acceptsWebSocketRequest("http://127.0.0.1:5173", "attacker.example", 8788), false);
});

test("supports a custom origin allowlist for server deployments", () => {
  const allowed = ["https://lab.example.com", "http://127.0.0.1:5173"];
  assert.equal(acceptsWebSocketRequest("https://lab.example.com", "lab.example.com", 8788, allowed), false);
  assert.equal(
    acceptsWebSocketRequest("https://lab.example.com", "127.0.0.1:8788", 8788, allowed),
    true,
    "host check stays loopback-only; reverse proxies terminate public hosts",
  );
  assert.equal(acceptsWebSocketRequest("https://other.example", "127.0.0.1:8788", 8788, allowed), false);
});

test("allows only the Pi RPC commands exposed by the workspace", () => {
  assert.equal(rpcCommands.has("prompt"), true);
  assert.equal(rpcCommands.has("set_model"), true);
  assert.equal(rpcCommands.has("add_project"), true);
  assert.equal(rpcCommands.has("delete_session"), false);
  assert.equal(rpcCommands.has("extension_ui_response"), false);
});

test("requires absolute paths for new projects", () => {
  assert.equal(requireAbsolutePath(" /work/demo "), "/work/demo");
  assert.throws(() => requireAbsolutePath(""), /required/);
  assert.throws(() => requireAbsolutePath("relative/path"), /absolute/);
  assert.throws(() => requireAbsolutePath(42), /required/);
});

test("rejects project paths outside the configured roots", () => {
  assert.equal(requireConfiguredProject(["/work/a"], "/work/a"), "/work/a");
  assert.throws(() => requireConfiguredProject(["/work/a"], "/work/b"), /not configured/);
});

test("rejects session paths outside the active project directory", () => {
  assert.doesNotThrow(() => requireSessionPath("/sessions/a", ["one.jsonl"], "/sessions/a/one.jsonl"));
  assert.throws(() => requireSessionPath("/sessions/a", ["one.jsonl"], "/sessions/b/one.jsonl"), /outside this project/);
  assert.throws(() => requireSessionPath("/sessions/a", ["notes.txt"], "/sessions/a/notes.txt"), /outside this project/);
});

test("accepts one typed response for a pending extension request", () => {
  const pending = new Set(["request-1", "request-2"]);
  validateExtensionResponse({ id: "request-1", confirmed: false }, pending);
  assert.equal(pending.has("request-1"), false);
  assert.throws(() => validateExtensionResponse({ id: "request-1", confirmed: true }, pending), /No matching/);
  assert.throws(() => validateExtensionResponse({ id: "request-2", confirmed: true, cancelled: true }, pending), /Invalid UI response/);
  assert.equal(pending.has("request-2"), true);
  assert.throws(() => validateExtensionResponse({ id: "request-2", confirmed: "yes" }, pending), /Invalid UI response/);
  assert.equal(pending.has("request-2"), true);
});

test("gates bridge traffic behind a shared token when configured", () => {
  assert.equal(checkBridgeAuth({ type: "prompt" }, false, ""), true);
  assert.equal(checkBridgeAuth({ type: "prompt" }, false, "secret"), false);
  assert.equal(checkBridgeAuth({ type: "auth", token: "secret" }, false, "secret"), true);
  assert.equal(checkBridgeAuth({ type: "auth", token: "wrong" }, false, "secret"), false);
  assert.equal(checkBridgeAuth({ type: "prompt" }, true, "secret"), true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { AgentBridge, finishMessage, historyMessages, settleMessages, setThinkingLevelVerified, startAssistantMessage, thinkingUnavailableReason, type DisplayMessage } from "./client";
import type { ClientCommand, RpcMessage, RpcState } from "./types";

test("restore local user images only and give an image-only question a readable label", () => {
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const history = historyMessages([
    { role: "user", content: [image, { ...image, mimeType: "image/svg+xml" }, { ...image, data: "./plot.png" }] },
    { role: "user", content: [{ type: "text", text: "比较两图" }, image, image] },
    { role: "assistant", content: [image] },
  ]);
  assert.equal(history[0].text, "[1 张图片]");
  assert.deepEqual(history[0].images, [image]);
  assert.equal(history[1].text, "比较两图");
  assert.deepEqual(history[1].images, [image, image]);
  assert.equal(history[2].images, undefined);
});

const pending: DisplayMessage[] = [{ id: "user", role: "user", text: "你好", done: true }, { id: "reply", role: "assistant", text: "" }];

test("message_start leaves text for the RPC deltas even when the first delta is already present", () => {
  const live = startAssistantMessage([pending[0]], {
    role: "assistant", content: [{ type: "text", text: "LabPilot " }],
  });
  assert.deepEqual(live[1], { id: live[1].id, role: "assistant", text: "" });
});

test("provider failure survives both live completion and history reload", () => {
  const failure: RpcMessage = { role: "assistant", content: [], stopReason: "error", errorMessage: "401 unauthorized" };
  for (const reply of [finishMessage(pending, failure).at(-1), historyMessages([failure])[0]]) {
    assert.equal(reply?.done, true);
    assert.equal(reply?.error, true);
    assert.match(reply?.status ?? "", /回复失败.*401 unauthorized/);
  }
});

test("partial output and cancellation remain visible without claiming success", () => {
  const live = [...pending.slice(0, 1), { ...pending[1], text: "partial answer" }, { id: "thinking", role: "thinking" as const, text: "checking" }];
  const ended = finishMessage(live, { role: "assistant", content: [], stopReason: "aborted" });
  assert.equal(ended[1].text, "partial answer");
  assert.match(ended[1].status ?? "", /已停止/);
  assert.equal(ended[2].done, true);
  assert.deepEqual(settleMessages(ended), ended);
});

test("tool result end cannot finish an active assistant; missing start still reports failure", () => {
  assert.deepEqual(finishMessage(pending, { role: "toolResult", content: "tool output" }), pending);
  const result = finishMessage([], { role: "assistant", content: [], stopReason: "error" });
  assert.equal(result.length, 1);
  assert.equal(result[0].error, true);
});

test("empty final replies stop loading, distinguish tool use and output limits", () => {
  for (const stopReason of ["stop", "toolUse", "length"] as const) {
    const reply = finishMessage(pending, { role: "assistant", content: [], stopReason }).at(-1)!;
    assert.equal(reply.done, true);
    assert.ok(reply.status);
    assert.equal(reply.error, false);
  }
  assert.match(historyMessages([{ role: "assistant", content: [] }])[0].status ?? "", /未返回文本/);
});

test("disconnect or agent end settles unfinished output without changing prior results", () => {
  const result = settleMessages([...pending, { id: "tool", role: "tool", text: "args" }]);
  assert.deepEqual(result[0], pending[0]);
  assert.equal(result[1].done, true);
  assert.equal(result[1].error, true);
  assert.equal(result[2].done, true);
  assert.match(result[1].status ?? "", /中断/);
});

test("tool history retains tool name and failure", () => {
  assert.equal(historyMessages([{ role: "toolResult", toolName: "read", isError: true, content: "missing file" }])[0].error, true);
});

const state: RpcState = { sessionId: "test", model: { id: "fake", provider: "test", reasoning: false }, thinkingLevel: "off", isStreaming: false, messageCount: 0 };

test("RPC success with clamped thinking reports the actual off and capability reason", async () => {
  const commands: ClientCommand[] = [];
  const result = await setThinkingLevelVerified({ request: async command => {
    commands.push(command);
    if (command.type === "get_state") return state;
    if (command.type === "get_available_thinking_levels") return { levels: ["off"] };
    return undefined;
  } }, "high");
  assert.deepEqual(commands.map(command => command.type), ["set_thinking_level", "get_state", "get_available_thinking_levels"]);
  assert.equal(result.state.thinkingLevel, "off");
  assert.match(result.error, /请求 high，实际为 off/);
  assert.match(result.error, /未启用思考能力/);
});

test("verified supported change succeeds; failed readback cannot report success", async () => {
  const result = await setThinkingLevelVerified({ request: async command => command.type === "get_state" ? { ...state, thinkingLevel: "low" } : command.type === "get_available_thinking_levels" ? { levels: ["off", "low"] } : undefined }, "low");
  assert.equal(result.error, "");
  await assert.rejects(setThinkingLevelVerified({ request: async command => {
    if (command.type === "get_state") throw new Error("offline");
  } }, "high"), /offline/);
  assert.match(thinkingUnavailableReason(state.model, ["off"]), /未启用/);
  assert.match(thinkingUnavailableReason({ ...state.model!, reasoning: true }, ["off"]), /仅允许 off/);
  assert.equal(thinkingUnavailableReason({ ...state.model!, reasoning: true }, ["off", "low"]), "");
});

test("effect cleanup cannot let a retired socket disconnect the replacement", t => {
  class FakeSocket {
    static readonly OPEN = 1;
    static readonly instances: FakeSocket[] = [];
    readyState = 0;
    onclose: (() => void) | null = null;

    constructor() { FakeSocket.instances.push(this); }
    close() { this.readyState = 2; }
    send() {}
  }

  const globals = {
    WebSocket: FakeSocket,
    localStorage: { getItem: () => null },
    window: { location: { protocol: "http:", host: "localhost:5173" }, setTimeout, clearTimeout },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  const bridge = new AgentBridge();
  try {
    bridge.connect();
    const retiredSocket = FakeSocket.instances[0];
    bridge.dispose();
    bridge.connect();
    const replacement = FakeSocket.instances[1];
    assert.ok(replacement);
    replacement.readyState = FakeSocket.OPEN;

    retiredSocket.onclose?.();
    assert.doesNotThrow(() => bridge.send({ type: "get_state" }));
    assert.equal(FakeSocket.instances.length, 2);
  } finally {
    bridge.dispose();
  }
});

test("desktop bridge uses the bundled origin and stores only its resume id for a reload", t => {
  const payloads: unknown[] = [];
  const session = new Map<string, string>();
  const writes: Array<[string, string]> = [];
  let storageUnavailable = false;
  let opened: DesktopSocket | undefined;
  class DesktopSocket {
    readonly readyState = 1;
    onopen?: () => void;
    constructor(readonly url: string) { opened = this; }
    send(value: string) { payloads.push(JSON.parse(value)); }
    close() {}
  }
  for (const [name, value] of Object.entries({
    WebSocket: DesktopSocket,
    sessionStorage: {
      getItem(key: string) {
        if (storageUnavailable) throw new Error("Session storage unavailable");
        return session.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        writes.push([key, value]);
        session.set(key, value);
      },
    },
    localStorage: {
      getItem() { assert.fail("desktop must not read website storage"); },
      setItem() { assert.fail("desktop must not write a token to website storage"); },
    },
    window: { location: { protocol: "http:", host: "127.0.0.1:49201" }, labpilotDesktop: { token: "local-test-token" } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const bridge = new AgentBridge();
  try {
    bridge.connect();
    assert.equal(opened?.url, "ws://127.0.0.1:49201/ws");
    opened?.onopen?.();
    const key = "labpilot.workspaceConnection";
    const resume = session.get(key);
    assert.ok(resume && /^[a-f0-9-]{36}$/.test(resume));
    const auth = { type: "auth", token: "local-test-token", resume };
    assert.deepEqual(payloads, [auth]);
    assert.deepEqual(writes, [[key, resume]]);
    assert.throws(() => bridge.reconnect("wss://example.invalid", ""), /桌面版/);
    bridge.dispose();

    const reloaded = new AgentBridge();
    try {
      reloaded.connect();
      opened?.onopen?.();
      assert.deepEqual(payloads, [auth, auth]);
      assert.deepEqual(writes, [[key, resume], [key, resume]]);
    } finally { reloaded.dispose(); }

    storageUnavailable = true;
    const isolated = new AgentBridge();
    try {
      isolated.connect();
      opened?.onopen?.();
      const fallback = (payloads[2] as { resume: string }).resume;
      assert.match(fallback, /^[a-f0-9-]{36}$/);
      assert.notEqual(fallback, resume);
      assert.deepEqual(payloads[2], { ...auth, resume: fallback });
      assert.equal(writes.length, 2);
    } finally { isolated.dispose(); }
  } finally {
    bridge.dispose();
  }
});

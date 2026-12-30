import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { checkedProbeSelection, testConfiguredModel } from "./team-model-probe.mjs";
import { TeamService } from "./team-service.mjs";

const a = { provider: "local-a", id: "model-a", name: "same label" };
const b = { provider: "local-b", id: "model-b", name: "same label" };
const command = { type: "team_model_probe", id: "probe-1", scope: "/project", model: { provider: b.provider, id: b.id }, confirmed: true };

test("a probe uses the exact pair and sends one fixed prompt without app context", async () => {
  let sends = 0;
  const result = await testConfiguredModel(b, async () => ({
    getAvailable: async provider => { assert.equal(provider, b.provider); return [a, b]; },
    completeSimple: async (model, context, options) => {
      sends++;
      assert.equal(model, b);
      assert.deepEqual(Object.keys(context), ["messages"]);
      assert.equal(context.messages.length, 1);
      assert.equal(context.messages[0].role, "user");
      assert.equal(context.messages[0].content, "Reply OK.");
      assert.equal(options.maxTokens, 8);
      assert.equal(options.maxRetries, 0);
      return { stopReason: "stop" };
    },
  }));
  assert.equal(result.status, "passed");
  assert.equal(sends, 1);
});

test("a probe does not substitute a model or return vendor errors and observes its deadline", async () => {
  let sends = 0;
  const runtime = async () => ({
    getAvailable: async () => [a],
    completeSimple: async () => { sends++; throw new Error("private vendor details"); },
  });
  assert.equal((await testConfiguredModel(b, runtime)).status, "missing");
  assert.equal(sends, 0);
  const failure = await testConfiguredModel(a, runtime);
  assert.equal(failure.status, "failed");
  assert.deepEqual(Object.keys(failure).sort(), ["elapsedMs", "status"]);
  const timeout = await testConfiguredModel(a, async () => ({
    getAvailable: async () => [a],
    completeSimple: (_, __, { signal }) => delay(500, undefined, { signal }),
  }), 15);
  assert.equal(timeout.status, "timeout");
});

test("the Bridge service requires the active project and consent, and accepts no extra probe inputs", async () => {
  assert.deepEqual(checkedProbeSelection(command), command.model);
  const dir = await mkdtemp(join(tmpdir(), "labpilot-probe-test-"));
  let finish;
  let calls = 0;
  const service = new TeamService({ storage: dir, probeModel: () => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  } });
  try {
    await assert.rejects(service.command("/other", command), /项目已切换/);
    await assert.rejects(service.command("/project", { ...command, confirmed: false }), /请确认/);
    await assert.rejects(service.command("/project", { ...command, prompt: "private" }), /请确认/);
    await assert.rejects(service.command("/project", { ...command, model: { ...command.model, baseUrl: "http://unconfigured.invalid" } }), /请确认/);
    assert.equal(calls, 0);
    const pending = service.command("/project", command);
    await assert.rejects(service.command("/project", command), /已有连接测试/);
    finish({ status: "passed", elapsedMs: 1 });
    assert.deepEqual(await pending, { status: "passed", elapsedMs: 1 });
    assert.deepEqual(service.store.list("/project"), []);
    assert.equal(calls, 1);
  } finally {
    service.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

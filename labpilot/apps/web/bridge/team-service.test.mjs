import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { ModelSettingsStore } from "./model-settings.mjs";
import { readOnlyAgentArgs, runPinnedAgent } from "./pinned-agent.mjs";
import { TeamService } from "./team-service.mjs";

const draft = libraryId => ({
  name: "Research",
  libraryId,
  main: { name: "Coordinator", model: { provider: "a", id: "a-model" } },
  roles: [
    { id: "r1", name: "Reviewer", profile: "reviewer", model: { provider: "b", id: "b-model" } },
    { id: "r2", name: "Scout", profile: "scout", model: { provider: "a", id: "a-model" } },
  ],
});

async function waitIdle(command, scope) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const history = await command({ ...scope, type: "team_history" });
    if (!history.active) return history;
    await delay(10);
  }
  assert.fail("Team task did not finish");
}

async function fixture(t, run) {
  const storage = await realpath(await mkdtemp(join(tmpdir(), "labpilot-team-")));
  const knowledge = new KnowledgeStore(storage);
  const service = new TeamService({ storage, knowledge, run });
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  return { storage, knowledge, service };
}

test("team history searches 101 and 1,000 messages with scoped cursors and live replies", async t => {
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const { service } = await fixture(t, async ({ onText }) => {
    onText("并行更新首段");
    await waiting;
    onText("，并行更新定稿");
    return "并行更新首段，并行更新定稿";
  });
  t.after(() => finish());
  const project = "/project";
  const send = (args, scope = project) => service.command(scope, { scope, ...args });
  const team = await send({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await send({ type: "team_new_chat", teamId: team.id, role: "main" });
  const otherChat = await send({ type: "team_new_chat", teamId: team.id, role: "main" });
  const key = { teamId: team.id, chatId: chat.id };
  const command = args => send({ ...key, ...args });
  const search = (query, position = 0) => command({ type: "team_search_history", query, position });
  const page = (direction, cursor) => command({ type: "team_history_page", direction, cursor });
  const text = "工作记录\n固定随机种子\n核对基线\n比较证据\n中文目标.[1] 中文目标.[1]";
  const seed = (index, chatId = chat.id) => service.store.add(chatId, "fixture", { kind: "answer", name: "Reviewer", text: index === 1 || index === 2 ? text : "记录 " + index });
  const first = seed(1);
  const second = seed(2);
  for (let index = 3; index <= 101; index++) seed(index);
  const other = seed(1, otherChat.id);
  assert.equal((await command({ type: "team_history" })).messages[0].id, second.id);
  assert.deepEqual(await search("中文目标.[1]"), { id: first.id, position: 0, occurrence: 0, total: 4 });
  assert.deepEqual(await search("中文目标.[1]", 1), { id: first.id, position: 1, occurrence: 1, total: 4 });
  assert.deepEqual(await search("中文目标.[1]", 2), { id: second.id, position: 2, occurrence: 0, total: 4 });
  assert.deepEqual(await search("中文目标X1"), { total: 0 });
  for (let index = 102; index <= 1000; index++) seed(index);
  const latest = await command({ type: "team_history" });
  const ids = latest.messages.map(message => message.id);
  let cursor = latest.older;
  while (cursor) {
    const older = await page("before", cursor);
    assert.ok(older.messages.length <= 100);
    assert.equal((await page("after", older.newer)).messages[0].id, cursor);
    ids.unshift(...older.messages.map(message => message.id));
    cursor = older.older;
  }
  assert.equal(new Set(ids).size, 1000);
  assert.equal(ids.length, 1000);
  assert.equal(ids[0], first.id);
  assert.equal((await page("around", first.id)).messages[0].text, text);
  assert.equal((await search("记录 1000")).total, 1);
  await assert.rejects(page("around", other.id), /没有此消息/);
  await assert.rejects(send({ ...key, type: "team_history_page", direction: "before", cursor: first.id }, "/other"), /没有此团队/);
  await assert.rejects(command({ chatId: otherChat.id, type: "team_history_page", direction: "around", cursor: first.id }), /没有此消息/);
  assert.equal((await command({ chatId: otherChat.id, type: "team_search_history", query: "中文目标.[1]", position: 0 })).total, 2);
  await assert.rejects(search("词".repeat(121)), /有效/);
  await command({ type: "team_follow_up", recipientId: "r1", text: "继续验证流式输出" });
  try {
    let current;
    for (let attempt = 0; attempt < 100 && !current?.draft?.text; attempt++) {
      current = await command({ type: "team_dialogue_stream" });
      if (!current?.draft?.text) await delay(10);
    }
    assert.equal(current?.draft?.text, "并行更新首段");
    assert.equal((await search("中文目标.[1]")).total, 4);
    assert.equal((await page("around", first.id)).messages[0].id, first.id);
    assert.equal((await search("并行更新首段")).total, 0);
    finish();
    await waitIdle(command, key);
    assert.equal((await search("并行更新定稿")).id, current.draft.id);
  } finally { finish(); }
});

test("team dispatch uses pinned role models, with backend history and scope checks", async t => {
  const calls = [];
  const { service, knowledge } = await fixture(t, async request => {
    const [prompt] = request.agentArgs.slice(-3);
    const phase = prompt.match(/Phase: (\w+)/)[1];
    calls.push({ phase, provider: request.modelProvider, context: JSON.parse(request.message) });
    assert.ok(request.agentArgs.includes("--no-tools"));
    if (phase === "TEAM_PLAN") return JSON.stringify({ delegates: [{ id: "r1", task: "Review the evidence." }, { id: "r2", task: "Check the source." }] });
    if (phase === "TEAM_DELEGATE") return "Role " + request.modelProvider + " found [1], invalid [99].";
    return "Combined answer [1].";
  });
  const project = "/project";
  const library = knowledge.create(project, "Evidence");
  const other = knowledge.create("/other", "Evidence");
  knowledge.import(project, library.id, "report.txt", "beacon uses batteries.");
  knowledge.import("/other", other.id, "hidden.txt", "beacon classified.");
  const command = (input, root = project) => service.command(root, { scope: root, ...input });
  await assert.rejects(command({ type: "team_save", teamId: null, config: draft(other.id) }), /未找到/);
  const team = await command({ type: "team_save", teamId: null, config: draft(library.id) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  const scope = { teamId: team.id, chatId: chat.id };
  await command({ type: "team_prompt", ...scope, text: "beacon uses what?", delegate: true });
  const history = await waitIdle(command, scope);
  assert.deepEqual(calls.filter(call => call.phase === "TEAM_DELEGATE").map(call => call.provider).sort(), ["a", "b"]);
  assert.ok(calls.filter(call => call.phase !== "TEAM_PLAN").every(call => call.context.sources[0].name === "report.txt"));
  assert.equal(history.messages.filter(item => item.kind === "delegate").length, 2);
  assert.ok(history.messages.every(item => !item.text.includes("[99]")));
  await assert.rejects(command({ type: "team_history", ...scope }, "/other"), /没有此团队/);
  const secondTeam = await command({ type: "team_save", teamId: null, config: draft(library.id) });
  await assert.rejects(command({ type: "team_history", teamId: secondTeam.id, chatId: chat.id }), /没有此会话/);
  const updated = draft(null);
  updated.main.model = { provider: "b", id: "b-model" };
  await command({ type: "team_save", teamId: team.id, config: updated });
  assert.equal((await command({ type: "team_history", ...scope })).chat.snapshot.main.model.provider, "a");
  assert.equal((await command({ type: "team_new_chat", teamId: team.id, role: "main" })).snapshot.main.model.provider, "b");
});

test("direct role operations require file consent and cancellation settles the task", async t => {
  const began = Promise.withResolvers();
  const { service } = await fixture(t, request => new Promise((_, reject) => {
    assert.equal(request.modelProvider, "b");
    began.resolve();
    request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
  }));
  const command = input => service.command("/project", { scope: "/project", ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "r1" });
  const scope = { teamId: team.id, chatId: chat.id };
  await assert.rejects(command({ type: "team_prompt", ...scope, text: "task", path: "module.py" }), /允许模型/);
  await assert.rejects(command({ type: "team_prompt", ...scope, text: "task", path: "../module.py", shareFile: true }), /普通 Python/);
  await assert.rejects(command({ type: "team_prompt", ...scope, text: "task", delegate: true }), /只有主/);
  await command({ type: "team_prompt", ...scope, text: "task" });
  await began.promise;
  await assert.rejects(command({ type: "team_prompt", ...scope, text: "busy" }), /正在运行/);
  await command({ type: "team_cancel", ...scope });
  assert.match((await waitIdle(command, scope)).messages.at(-1).text, /取消/);
});

test("pinned RPC rejects an unavailable model before calling the configured fallback", { timeout: 15000 }, async t => {
  const { storage } = await fixture(t, async () => {});
  const project = join(storage, "project");
  const pi = join(storage, "pi");
  await mkdir(project);
  let calls = 0;
  const provider = createServer((_req, res) => { calls++; res.writeHead(500).end(); });
  provider.listen(0, "127.0.0.1"); await once(provider, "listening");
  try {
    await new ModelSettingsStore(pi).upsert({
      id: "fallback", name: "Fallback", api: "openai-completions", apiKey: "mock", authHeader: true,
      baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
      models: [{ id: "fallback-model", name: "Fallback", contextWindow: 16000, maxTokens: 1024 }],
    });
    await assert.rejects(runPinnedAgent({
      project, message: "unsafe fallback request", agentArgs: readOnlyAgentArgs("Read-only"),
      rpcEntry: fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url)),
      modelProvider: "missing", modelId: "missing-model", timeoutMs: 5000,
      env: { PATH: process.env.PATH, HOME: storage, TMPDIR: storage, PI_CODING_AGENT_DIR: pi },
    }), /模型不可用/);
    assert.equal(calls, 0);
  } finally {
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
  }
});

test("patch decisions stay tied to the originating turn and history shows the latest state", async t => {
  const { service } = await fixture(t, async () => JSON.stringify({
    answer: "Change one value.", patch: { content: "value = 2\n", reason: "Matches user request" },
  }));
  let applied = false;
  service.patches = {
    source: async (_project, path) => ({ path, content: "value = 1\n", sha256: "a".repeat(64) }),
    propose: async (source, _draft, provenance) => {
      assert.match(provenance, /user message [a-f0-9-]+/);
      return { id: "patch-one", status: "VALIDATED", path: source.path };
    },
    checks: async () => ({ status: "SMOKE_PASSED" }),
    prepare: async id => ({ approval: { id: "approval-one", target_id: id }, status: "PENDING_APPLY_APPROVAL" }),
    decide: async (_id, _approvalId, approved) => { applied = approved; return { status: "APPLIED" }; },
  };
  const command = input => service.command("/project", { scope: "/project", ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "r1" });
  const scope = { teamId: team.id, chatId: chat.id };
  await command({ type: "team_prompt", ...scope, text: "change the value", path: "module.py", shareFile: true });
  const history = await waitIdle(command, scope);
  const answer = history.messages.find(item => item.kind === "answer");
  assert.equal(answer.patch.userMessageId, history.messages[0].id);
  const patch = { ...scope, patchId: answer.patch.id };
  await assert.rejects(command({ type: "team_patch_decide", ...patch, approvalId: "approval-one", approved: true }), /先打开/);
  await command({ ...patch, type: "team_patch_checks" });
  await command({ ...patch, type: "team_patch_prepare" });
  assert.equal(applied, false);
  assert.equal((await command({ type: "team_history", ...scope })).messages.at(-1).patch.status, "PENDING_APPLY_APPROVAL");
  await command({ ...patch, type: "team_patch_decide", approvalId: "approval-one", approved: true });
  assert.equal(applied, true);
  assert.equal((await command({ type: "team_history", ...scope })).messages.at(-1).patch.status, "APPLIED");
});


test("team history reconciles interrupted approvals from the scoped patch API", async t => {
  const { service } = await fixture(t);
  const project = "/project";
  const command = input => service.command(project, { scope: project, ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "r1" });
  const history = () => command({ type: "team_history", teamId: team.id, chatId: chat.id });
  const answer = service.store.add(chat.id, "turn", { kind: "answer", name: "Reviewer", text: "Draft" });
  service.store.linkPatch(chat.id, answer.id, { id: "batch", version: 1, status: "PENDING_APPLY_APPROVAL", approvalId: "old" });
  let available = false;
  let calls = 0;
  const recovery = { restored: ["labels.py"], conflicts: [{ path: "settings.json", reason: "external_change" }] };
  service.patches = {
    async batchStatuses(scope, ids) {
      calls++;
      assert.equal(scope, chat.id);
      assert.deepEqual(ids, ["batch"]);
      if (!available) throw new Error("API restarting");
      return [{ id: "batch", status: "RECOVERY_REQUIRED", approvalId: undefined, recovery }];
    },
  };
  const disconnected = await history();
  assert.equal(disconnected.patchStatusUnavailable, true);
  assert.equal(disconnected.messages[0].patch.status, "PENDING_APPLY_APPROVAL");

  available = true;
  const reconnected = await history();
  assert.equal(reconnected.patchStatusUnavailable, false);
  assert.deepEqual(reconnected.messages[0].patch, { id: "batch", version: 1, status: "RECOVERY_REQUIRED", recovery });
  assert.deepEqual(await history(), reconnected);
  assert.equal(calls, 2);
});


test("discussion uses two local providers in order and saves replies for a fresh reader", { timeout: 20000 }, async t => {
  const { storage, service, knowledge } = await fixture(t);
  const project = join(storage, "project");
  const pi = join(storage, "pi");
  await mkdir(project);
  const calls = [];
  const marker = "列名检查-42";
  const localProvider = async name => {
    const server = createServer(async (req, res) => {
      try {
        let body = "";
        for await (const chunk of req) body += chunk;
        const request = JSON.parse(body);
        assert.equal(req.url, "/v1/chat/completions");
        assert.equal(request.model, name + "-model");
        assert.equal(request.tools?.length ?? 0, 0);
        const input = request.messages.findLast(message => message.role === "user").content;
        const context = JSON.parse(typeof input === "string" ? input : input.map(part => part.text).join(""));
        const phase = JSON.stringify(request.messages).match(/Phase: (TEAM_[A-Z_]+)/)[1];
        calls.push({ name, context, phase });
        let reply;
        if (phase === "TEAM_DISCUSSION_SUMMARY") {
          assert.match(context.discussion.at(-1).text, /采纳边界反馈/);
          reply = "已汇总角色反馈和两项检查。 [1]";
        } else if (phase === "TEAM_DISCUSSION_RESPONSE") {
          const feedback = context.discussion.find(message => message.role === "Scout").text;
          assert.match(feedback, /列名检查-42/);
          reply = "我采纳边界反馈：" + feedback;
        } else if (phase === "TEAM_FOLLOW_UP") {
          assert.match(context.history.findLast(message => message.name === "Reviewer").text, /采纳边界反馈/);
          assert.ok(context.history.some(message => message.name === "Scout" && message.model === "a/a-model"));
          reply = "追问答复：把边界测试纳入列名检查。 [1]";
        } else if (name === "b") {
          reply = "审核建议：" + marker + "。 [1]";
        } else {
          const received = context.discussion[0].text.match(/列名检查-\d+/u)[0];
          reply = "针对 " + received + " 建议增加边界测试。 [1] [99]";
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const [delta, finish_reason] of [[{ role: "assistant", content: reply }, null], [{}, "stop"]]) {
          res.write("data: " + JSON.stringify({ id: "local-discussion", object: "chat.completion.chunk", created: 1,
            model: request.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
        }
        res.end("data: [DONE]\n\n");
      } catch (error) { res.writeHead(500).end(String(error)); }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    return "http://127.0.0.1:" + server.address().port + "/v1";
  };
  const settings = new ModelSettingsStore(pi);
  for (const name of ["a", "b"]) {
    await settings.upsert({ id: name, name, api: "openai-completions", apiKey: "mock-only-key", authHeader: true,
      baseUrl: await localProvider(name), models: [{ id: name + "-model", name, contextWindow: 16000, maxTokens: 1024 }] });
  }
  service.runtime = {
    rpcEntry: fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url)),
    env: { PATH: process.env.PATH, HOME: storage, TMPDIR: storage, PI_CODING_AGENT_DIR: pi },
  };

  const library = knowledge.create(project, "Authorized");
  knowledge.import(project, library.id, "report.txt", "battery uses a charge limit.");
  const unbound = knowledge.create(project, "Unbound");
  knowledge.import(project, unbound.id, "other.txt", "battery unbound marker.");
  const command = input => service.command(project, { scope: project, ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(library.id) });
  const { id: chatId } = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  const scope = { teamId: team.id, chatId };
  const { id: roleChatId } = await command({ type: "team_new_chat", teamId: team.id, role: "r1" });
  await assert.rejects(command({ ...scope, chatId: roleChatId, type: "team_discuss", text: "battery" }), /只有主/);
  await assert.rejects(command({ ...scope, type: "team_discuss", text: "battery", paths: ["settings.json"] }), /仅接收消息/);
  await command({ ...scope, type: "team_discuss", text: "Discuss battery validation." });
  const firstTurn = await waitIdle(command, scope);
  assert.deepEqual(calls.map(({ name, phase }) => [name, phase]), [
    ["b", "TEAM_DISCUSSION"], ["a", "TEAM_DISCUSSION"], ["b", "TEAM_DISCUSSION_RESPONSE"], ["a", "TEAM_DISCUSSION_SUMMARY"],
  ]);
  assert.deepEqual(calls[0].context.discussion, []);
  assert.match(calls[1].context.discussion[0].text, /列名检查-42/);
  assert.equal(calls[1].context.discussion[0].model, "b/b-model");
  assert.deepEqual(calls[3].context.discussion.map(message => message.role), ["Reviewer", "Scout", "Reviewer"]);
  assert.match(firstTurn.messages.find(message => message.name === "Scout" && message.kind === "discussion").text, /列名检查-42/);
  assert.match(firstTurn.messages.find(message => message.kind === "discussion" && message.stage === "response").text, /采纳边界反馈/);
  const followUp = { ...scope, type: "team_follow_up", recipientId: "r1", text: "还有呢？" };
  await assert.rejects(command({ ...followUp, recipientId: "unknown" }), /没有该角色/);
  await assert.rejects(command({ ...followUp, chatId: roleChatId }), /只有主/);
  await assert.rejects(command({ ...followUp, paths: ["settings.json"] }), /仅接收消息/);
  await command(followUp);
  const history = await waitIdle(command, scope);
  assert.equal(calls.length, 5);
  assert.equal(calls[4].phase, "TEAM_FOLLOW_UP");
  assert.equal(calls[4].name, "b");
  assert.equal(calls[4].context.sources[0].name, "report.txt");
  assert.equal(history.messages.findLast(message => message.kind === "user").recipient, "Reviewer");
  assert.ok(calls.every(({ context }) => context.sources.every(source => source.name === "report.txt")));
  assert.ok(!JSON.stringify(calls).includes("unbound marker"));
  const published = history.messages.filter(message => ["discussion", "answer"].includes(message.kind));
  assert.deepEqual(published.map(({ name, model }) => [name, model]), [
    ["Reviewer", "b/b-model"], ["Scout", "a/a-model"], ["Reviewer", "b/b-model"], ["Coordinator", "a/a-model"], ["Reviewer", "b/b-model"],
  ]);
  assert.ok(published.every(message => !message.text.includes("[99]")));

  const reader = new TeamService({ storage, knowledge });
  t.after(() => reader.store.close());
  const restored = await reader.command(project, { scope: project, ...scope, type: "team_history" });
  assert.deepEqual(restored.messages, history.messages);
  assert.deepEqual((await command({ ...scope, chatId: roleChatId, type: "team_history" })).messages, []);
  await assert.rejects(reader.command("/other", { scope: "/other", ...scope, type: "team_history" }), /没有此团队/);
});

test("discussion cancellation prevents later roles from being called", async t => {
  const first = Promise.withResolvers();
  let calls = 0;
  const { service } = await fixture(t, ({ signal }) => new Promise((_, reject) => {
    calls++;
    first.resolve();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const command = input => service.command("/project", { scope: "/project", ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  const scope = { teamId: team.id, chatId: chat.id };
  await command({ ...scope, type: "team_discuss", text: "Start a discussion." });
  await first.promise;
  await command({ ...scope, type: "team_cancel" });
  assert.match((await waitIdle(command, scope)).messages.at(-1).text, /取消/);
  assert.equal(calls, 1);
});

test("team does not schedule deadlines and preserves partial replies after a provider timeout", async t => {
  const timeouts = [];
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", milliseconds => {
    timeouts.push(milliseconds);
    return originalTimeout(milliseconds);
  });
  const calls = [];
  const { service } = await fixture(t, async ({ message, agentArgs, modelProvider, timeoutMs }) => {
    const phase = agentArgs.join(" ").match(/Phase: (TEAM_[A-Z_]+)/)[1];
    calls.push({ phase, modelProvider, timeoutMs });
    if (modelProvider === "b") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (phase === "TEAM_DISCUSSION_SUMMARY") {
      assert.match(JSON.parse(message).discussion[0].error, /开场发言超时/);
      assert.match(JSON.parse(message).discussion[1].text, /保留下来的建议/);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    return "保留下来的建议。";
  });
  const command = input => service.command("/project", { scope: "/project", ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const chat = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  const scope = { teamId: team.id, chatId: chat.id };
  await command({ ...scope, type: "team_discuss", text: "Test the discussion deadlines." });
  const { messages } = await waitIdle(command, scope);
  assert.deepEqual(timeouts, []);
  assert.deepEqual(calls, [
    { phase: "TEAM_DISCUSSION", modelProvider: "b", timeoutMs: null },
    { phase: "TEAM_DISCUSSION", modelProvider: "a", timeoutMs: null },
    { phase: "TEAM_DISCUSSION_SUMMARY", modelProvider: "a", timeoutMs: null },
  ]);
  assert.ok(messages.some(message => message.kind === "discussion" && message.text === "保留下来的建议。"));
  assert.deepEqual(messages.filter(message => message.kind === "error").map(({ stage, text }) => [stage, text]), [
    ["opening", "开场发言超时（模型或连接报告超时）。"],
    ["summary", "汇总超时（模型或连接报告超时）。"],
  ]);
});

test("existing team snapshots get public search, no implicit queries and cancellation stops an in-flight search", async t => {
  const searched = Promise.withResolvers();
  const seen = [];
  const { service, storage, knowledge } = await fixture(t, async request => {
    seen.push(JSON.parse(request.message));
    return "Only a fresh source can support [W1].";
  });
  const input = { scope: "/project" };
  const oldTeam = await service.command(input.scope, { ...input, type: "team_save", teamId: null, config: draft(null) });
  const oldChat = await service.command(input.scope, { ...input, type: "team_new_chat", teamId: oldTeam.id, role: "main" });
  const scope = { ...input, teamId: oldTeam.id, chatId: oldChat.id };
  await assert.rejects(service.command(input.scope, { ...scope, type: "team_prompt", text: "ordinary text", webQuery: "Python docs" }), /尚未配置/);
  const search = async (query, signal) => {
    assert.equal(query, "Python docs");
    searched.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  const reopened = new TeamService({ storage, knowledge, run: service.runAgent, search });
  t.after(() => reopened.store.close());
  const send = command => reopened.command(input.scope, { ...scope, ...command });
  assert.equal((await send({ type: "team_list" })).webSearchAvailable, true);
  await send({ type: "team_prompt", text: "ordinary text" });
  const plain = await waitIdle(send, scope);
  assert.equal(seen[0].webSources, undefined);
  assert.doesNotMatch(plain.messages.at(-1).text, /\[W1\]/);
  await assert.rejects(send({ type: "team_prompt", text: "hello", webQuery: "authorization bearer actual-value" }), /公开关键词/);
  await assert.rejects(send({ type: "team_prompt", text: "hello", webQuery: "Python docs", paths: ["file.py"], shareFile: true }), /分开提交/);
  await assert.rejects(send({ type: "team_terminal_execute", command: ["pytest"] }), /不支持/);
  await send({ type: "team_prompt", text: "private message does not go to the broker", webQuery: "Python docs" });
  const searchSignal = await searched.promise;
  await send({ type: "team_cancel" });
  assert.ok(searchSignal.aborted);
  const stopped = await waitIdle(send, scope);
  assert.equal(seen.length, 1);
  assert.match(stopped.messages.at(-1).text, /取消/);
});

test("conversation labels persist and role overrides bind only the new chat", async t => {
  const { service, storage, knowledge } = await fixture(t, async () => "An answer");
  const available = [{ provider: "a", id: "a-model" }, { provider: "b", id: "b-model" }];
  service.availableModels = async () => available;
  const project = "/labels";
  const command = input => service.command(project, { scope: project, ...input });
  const team = await command({ type: "team_save", teamId: null, config: draft(null) });
  const old = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  const key = { teamId: team.id, chatId: old.id };
  await command({ ...key, type: "team_prompt", text: "Original history" });
  await assert.rejects(command({ ...key, type: "team_chat_label", operation: "archive", value: true }), /仍在执行/);
  const settled = await waitIdle(command, key);
  for (const [operation, value] of [["rename", "Saved title"], ["pin", true], ["archive", true]]) {
    await command({ ...key, type: "team_chat_label", operation, value });
  }
  await assert.rejects(command({ ...key, type: "team_prompt", text: "Blocked" }), /先恢复/);
  const override = ["main", "r1", "r2"].map((role, index) => ({ role, model: available[index === 1 ? 0 : 1] }));
  const next = await command({ type: "team_new_chat", teamId: team.id, role: "main", models: override });
  assert.equal(next.snapshot.main.model.provider, "b");
  assert.equal(next.snapshot.roles[0].model.provider, "a");
  assert.equal(service.store.team(project, team.id).main.model.provider, "a");
  await assert.rejects(command({ type: "team_new_chat", teamId: team.id, role: "main", models: override.map(
    entry => ({ ...entry, model: { provider: "impostor", id: "unknown" } })) }), /不可用/);
  const restarted = new TeamService({ storage, knowledge });
  t.after(() => restarted.store.close());
  const history = await restarted.command(project, { scope: project, ...key, type: "team_history" });
  assert.equal(history.chat.title, "Saved title");
  assert.equal(history.chat.pinned, 1);
  assert.equal(history.chat.archived, 1);
  assert.equal(history.chat.snapshot.main.model.provider, "a");
  assert.deepEqual(history.messages, settled.messages);
  const restored = await restarted.command(project, { scope: project, ...key, type: "team_chat_label", operation: "archive", value: false });
  assert.equal(restored.archived, 0);
  await assert.rejects(restarted.command("/other", { scope: "/other", ...key, type: "team_chat_label", operation: "pin", value: false }), /没有此团队/);
});

test("research template resumes a partial import and sends only the selected role guides", async t => {
  const calls = [];
  const { service, knowledge } = await fixture(t, async request => {
    const instructions = request.agentArgs.join(" ");
    const input = JSON.parse(request.message);
    calls.push({ instructions, input, provider: request.modelProvider, timeoutMs: request.timeoutMs });
    assert.ok(request.agentArgs.includes("--no-tools"));
    assert.ok(request.agentArgs.includes("--no-skills"));
    assert.equal(input.file, undefined);
    assert.equal(input.files, undefined);
    return "证据 [1]";
  });
  const available = [{ provider: "a", id: "a-model" }, { provider: "b", id: "b-model" }];
  service.availableModels = async () => available;
  const project = "/research";
  const request = input => service.command(project, { scope: project, ...input });
  const { researchPack } = await request({ type: "team_list" });
  const models = researchPack.roles.filter(role => !role.workflowRole).map((role, index) => ({ role: role.id, model: available[index % 2] }));
  const install = { type: "team_install_template", templateId: researchPack.libraryKey, models };
  const original = knowledge.import.bind(knowledge);
  let imports = 0;
  knowledge.import = (...args) => {
    if (++imports === 2) throw new Error("fixture interruption");
    return original(...args);
  };
  await assert.rejects(request(install), /fixture interruption/);
  assert.equal(service.store.list(project).length, 0);
  const installed = await request(install);
  assert.equal(knowledge.documents(project, installed.team.library.id).length, 4);
  const retry = await request({ ...install, models: [] });
  assert.equal(retry.team.id, installed.team.id);
  assert.equal(retry.chat.id, installed.chat.id);
  assert.equal(service.store.chats(project, installed.team.id).length, 1);
  assert.equal(knowledge.documents(project, installed.team.library.id).length, 4);
  assert.throws(() => knowledge.requireLibrary("/outside", installed.team.library.id), /未找到/);
  const key = { teamId: installed.team.id, chatId: installed.chat.id };
  await assert.rejects(request({ ...key, type: "team_discuss", text: "NaN 训练损失", skills: ["papers/training-diagnostics"] }), /不属于/);
  await request({ ...key, type: "team_discuss", text: "NaN 训练损失",
    skills: ["main/research-coordination", "papers/paper-evidence", "diagnostics/training-diagnostics"] });
  const history = await waitIdle(request, key);
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.map(call => call.input.skillGuides?.map(skill => skill.id) ?? []),
    [["paper-evidence"], ["training-diagnostics"], [], [], ["paper-evidence"], ["research-coordination"]]);
  assert.deepEqual(new Set(calls.map(call => call.provider)), new Set(["a", "b"]));
  assert.equal(calls[1].input.discussion[0].text, "证据 [1]");
  assert.match(calls[4].instructions, /TEAM_DISCUSSION_RESPONSE/);
  assert.match(calls[5].instructions, /TEAM_DISCUSSION_SUMMARY/);
  assert.ok(calls.every(call => call.timeoutMs === null));
  assert.ok(history.messages.findLast(message => message.kind === "answer").sources.some(source => source.name === "training-diagnostics.md" && source.from <= source.to));
  assert.deepEqual(history.chat.snapshot.roles[2].skillGuides.map(skill => skill.id), ["split-leakage"]);
  await request({ type: "team_save", teamId: installed.team.id, config: { ...installed.team,
    libraryId: installed.team.library.id, main: { ...installed.team.main, skillIds: [] } } });
  assert.deepEqual(service.store.team(project, installed.team.id).main.skillGuides, []);
  assert.equal((await request({ ...key, type: "team_history" })).chat.snapshot.main.skillGuides[0].id, "research-coordination");
});

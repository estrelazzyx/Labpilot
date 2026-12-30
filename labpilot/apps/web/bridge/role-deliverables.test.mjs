import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { leakageCase } from "../src/agent/leakage-case.ts";
import { KnowledgeStore } from "./knowledge.mjs";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { roleDeliverable, roleSources } from "./role-deliverables.mjs";
import { TeamService } from "./team-service.mjs";

test("role delivery rejects missing, extra, ill-typed, oversized or unscoped fields", async () => {
  const good = caseDeliverables.splits;
  for (const input of [[], { exposure: good.exposure }, { ...good, extra: "拒绝" }, { ...good, gate: ["拒绝"] },
    { ...good, gate: "字".repeat(501) }, { ...good, gate: "[2]" }, { ...good, gate: "[W1]" }, { ...good, gate: "\0" }]) {
    await assert.rejects(roleDeliverable({ id: "splits" }, "TEST", {}, () => JSON.stringify(input)), /校验/);
  }
  await assert.rejects(roleDeliverable({ id: "splits" }, "TEST", {}, () => "plain text"), /JSON/);
  const result = await roleDeliverable({ id: "splits" }, "TEST", {}, () => JSON.stringify(good));
  assert.deepEqual(result.deliverable.fields, good);
  assert.match(result.text, /阻断条件/);
});

test("preset deliveries and confirmed handoffs remain scoped to the current turn", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-role-preset-"));
  const knowledge = new KnowledgeStore(storage);
  const modelA = { provider: "local-a", id: "fixture-a" };
  const modelB = { provider: "local-b", id: "fixture-b" };
  let available = [modelA, modelB];
  const calls = [];
  const service = new TeamService({ storage, knowledge, availableModels: async () => available,
    search: () => assert.fail("Preset must not run web search"), patches: { source: () => assert.fail("Preset must not read project files") },
    run: async request => {
      const input = JSON.parse(request.message);
      const role = request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1].match(/Role: (.+)/)[1];
      calls.push({ request, input, role });
      if (input.question === "旧对话") return "旧快照继续用普通文本。";
      const id = pack.roles.find(item => item.name === role).id;
      return JSON.stringify(caseDeliverables[id]);
    } });
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const scope = "/preset-project";
  const request = args => service.command(scope, { scope, ...args });
  const { researchPack: pack } = await request({ type: "team_list" });
  const models = pack.roles.map((role, index) => ({ role: role.id, model: index % 2 === 0 ? modelA : modelB }));
  const legacy = await request({ type: "team_install_template", templateId: "deep-learning-lab-v2", models });
  const installed = await request({ type: "team_install_template", templateId: pack.id, models });
  assert.notEqual(legacy.team.id, installed.team.id);
  assert.equal(legacy.chat.snapshot.rolePreset, undefined);
  assert.equal(installed.chat.snapshot.rolePreset, pack.id);
  assert.equal((await request({ type: "team_install_template", templateId: pack.id, models })).chat.id, installed.chat.id);

  const { team, chat } = installed;
  const send = args => request({ teamId: team.id, chatId: chat.id, ...args });
  const waitFor = async (turn, execute = send) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const state = await execute({ type: "team_history" });
      if (!state.active) return state.messages.filter(row => row.turn === turn);
      await delay(15);
    }
    assert.fail("Role turn did not finish");
  };
  knowledge.import(scope, team.library.id, "split-leakage.md", "非授权项目文档专用标记。");
  const crossLibrary = knowledge.create("/other-project", "另一项目");
  knowledge.import("/other-project", crossLibrary.id, "split-leakage.md", "跨项目标记。");
  const legacySend = args => request({ teamId: legacy.team.id, chatId: legacy.chat.id, ...args });
  const legacyChat = await request({ type: "team_new_chat", teamId: legacy.team.id, role: "papers" });
  const legacyDirect = args => legacySend({ ...args, chatId: legacyChat.id });
  knowledge.import(scope, legacy.team.library.id, "legacy-test.md", "旧对话有可引用证据。");
  const result = await legacyDirect({ type: "team_prompt", text: "旧对话", paths: [], delegate: false });
  const legacyAnswer = (await waitFor(result.turn, legacyDirect)).find(row => row.kind === "answer");
  assert.equal(legacyAnswer?.text, "旧快照继续用普通文本。");
  assert.equal(legacyAnswer?.deliverable, undefined);
  calls.length = 0;

  await assert.rejects(send({ type: "team_discuss", text: leakageCase, webQuery: "leakage" }), /只读资料/);
  await assert.rejects(send({ type: "team_prompt", text: leakageCase, paths: ["notes.md"], shareFile: true }), /只读资料/);
  await assert.rejects(send({ type: "team_discuss", text: leakageCase, skills: ["papers/training-diagnostics"] }), /不属于/);
  assert.equal(calls.length, 0);
  const { turn } = await send({ type: "team_discuss", text: leakageCase, skills: ["papers/paper-evidence"] });
  const replies = (await waitFor(turn)).filter(row => row.deliverable);
  assert.equal(replies.length, 7);
  assert.equal(new Set(replies.map(row => row.deliverable.title)).size, 7);
  assert.deepEqual(new Set(calls.map(({ request }) => request.modelId)), new Set([modelA.id, modelB.id]));
  for (const reply of replies) {
    assert.deepEqual(reply.deliverable.fields, caseDeliverables[reply.roleId]);
    assert.deepEqual(reply.sources, roleSources(reply.roleId));
    const { request: call, input } = calls.find(({ role }) => role === reply.name);
    assert.equal(reply.model, call.modelProvider + "/" + call.modelId);
    assert.ok(call.agentArgs.includes("--no-tools") && call.agentArgs.includes("--no-context-files") && call.agentArgs.includes("--no-skills"));
    assert.doesNotMatch(call.message, /非授权项目文档专用标记|跨项目标记/);
    assert.deepEqual(input.sources, roleSources(reply.roleId));
    assert.equal(input.skillGuides?.length, reply.roleId === "papers" ? 1 : undefined);
    assert.equal(input.findings?.length, reply.roleId === "main" ? 6 : undefined);
  }

  const source = replies.find(row => row.roleId === "splits");
  const other = await request({ type: "team_new_chat", teamId: team.id, role: "main" });
  const foreign = service.store.add(other.id, "fixture", { kind: "answer", name: "隔离", text: "其他会话私有正文" });
  await assert.rejects(send({ type: "team_handoff_preview", messageId: foreign.id }), /本会话/);
  await assert.rejects(send({ type: "team_handoff_preview", messageId: "not-a-message" }), /本会话/);
  await assert.rejects(send({ type: "team_follow_up", recipientId: "evaluation", text: "直接传入", replyTo: source.id }), /预览和确认/);
  available = [modelA];
  const reduced = await send({ type: "team_handoff_preview", messageId: source.id });
  assert.ok(reduced.recipients.every(role => role.model.id === modelA.id));
  available = [modelA, modelB];
  const before = calls.length;
  const preview = await send({ type: "team_handoff_preview", messageId: source.id });
  assert.equal(preview.payload.title, source.deliverable.title);
  assert.doesNotMatch(preview.payload.text, /\[1\]/);
  assert.ok(!preview.recipients.some(role => role.id === source.roleId));
  const confirmation = { type: "team_handoff", ticket: preview.ticket, recipientId: "evaluation", text: "核对验收清单", confirmed: true };
  await assert.rejects(send({ ...confirmation, confirmed: false }), /确认无效/);
  await assert.rejects(send({ ...confirmation, recipientId: "other-member" }), /确认无效/);
  await assert.rejects(send({ ...confirmation, chatId: other.id }), /确认无效/);
  await assert.rejects(send({ ...confirmation, webQuery: "anything" }), /确认无效/);
  assert.equal(calls.length, before);
  const handed = await send(confirmation);
  const handedMessages = await waitFor(handed.turn);
  await assert.rejects(send(confirmation), /确认无效/);
  const received = handedMessages.find(row => row.kind === "answer");
  assert.equal(received?.deliverable.title, "评估复现协议");
  assert.equal(received?.replyTo.id, source.id);
  assert.equal(calls.length, before + 1);
  assert.deepEqual(calls.at(-1).input, { question: confirmation.text,
    handoff: { kind: preview.payload.kind, title: preview.payload.title, text: preview.payload.text },
    library: pack.library, sources: roleSources("evaluation") });
  const next = await send({ type: "team_follow_up", text: "另一轮只问指标", recipientId: "evaluation" });
  await waitFor(next.turn);
  assert.doesNotMatch(calls.at(-1).request.message, /核对验收清单|184\/200/);
  assert.equal(calls.at(-1).input.handoff, undefined);
  const search = await send({ type: "team_search_history", query: "泄漏路径与证据", position: 0 });
  assert.equal(search.id, source.id);

  const updated = await request({ type: "team_save", teamId: team.id, config: { ...team, libraryId: team.library.id,
    main: { ...team.main, model: modelB } } });
  assert.equal(updated.main.model.id, modelB.id);
  assert.equal((await send({ type: "team_history" })).chat.snapshot.main.model.id, modelA.id);
  await assert.rejects(request({ type: "team_save", teamId: team.id, config: { ...team, libraryId: null } }), /资料范围固定/);
  const direct = await request({ type: "team_new_chat", teamId: team.id, role: "papers" });
  const directSend = args => send({ ...args, chatId: direct.id });
  const directTurn = await directSend({ type: "team_prompt", text: "论文证据独立直聊", paths: [] });
  assert.equal((await waitFor(directTurn.turn, directSend)).find(row => row.kind === "answer")?.deliverable.title, "论文证据卡");
  assert.deepEqual(calls.at(-1).input.history, []);
});

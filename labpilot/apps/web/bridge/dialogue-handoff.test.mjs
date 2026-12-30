import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { markHandoffSources, prepareDialogueHandoff, sendDialogueHandoff } from "./dialogue-handoff.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { TeamService } from "./team-service.mjs";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";

const part = text => ({ type: "text", text });
const source = text => [{ role: "user", content: [part("ordinary prompt")] }, {
  role: "assistant", stopReason: "stop", timestamp: 3, content: [part(text)],
}];

test("ordinary source eligibility excludes incomplete replies, secret-shaped text, attached and tool-backed turns", () => {
  const path = "/fixture/A.jsonl";
  const messages = source("这是选中的结论。");
  messages[1].content.unshift({ type: "thinking", thinking: "THINK-NOT-SHARED" });
  const valid = markHandoffSources("/a", path, messages);
  assert.deepEqual([...valid.values()], ["这是选中的结论。"]);
  assert.equal(valid.has(messages[1].dialogueHandoffRef), true);
  assert.equal(markHandoffSources("/a", path, source("项目配置支持 refresh_token 和 Authorization 字段。")).size, 1);
  for (const invalid of [
    source("password: synthetic-secret"),
    ...["token", "refresh_token", "secret_key", "Authorization", "LAB_API_TOKEN", "Cookie", "令牌"].flatMap(label => [
      source(label + ": labpilot-fake-value"),
      source('{"' + label + '": "labpilot-fake-value"}'),
    ]),
    source("ＲＥＦＲＥＳＨ＿ＴＯＫＥＮ： labpilot-fake-value"),
    source("Bearer labpilot-fake-value"),
    source("**Refresh_Token**: labpilot-fake-value"),
    source("会话令牌：labpilot-fake-value"),
    source("开头" + String.fromCharCode(96).repeat(3) + "工具正文"),
    source("达到长度限制").map(message => message.role === "assistant" ? { ...message, stopReason: "length" } : message),
    [{ role: "user", content: [part("图像"), { type: "image" }] }, ...source("描述图像").slice(1)],
    [...source("已有文本"), { role: "toolResult", content: [part("工具原文")] }, ...source("工具调用后结论").slice(1)],
  ]) assert.equal(markHandoffSources("/a", path, invalid).size, 0);
});

test("explicit handoff is source and project scoped, and a durable receipt deduplicates reconnect", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-handoff-"));
  const knowledge = new KnowledgeStore(storage);
  const model = { provider: "local-a", id: "fixture-a" };
  const calls = [];
  const options = { storage, knowledge, availableModels: async () => [model], run: async request => {
    const instructions = request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1];
    const name = /Role: ([^\n]+)/.exec(instructions)[1];
    const role = researchPack.roles.find(item => item.name === name);
    calls.push(JSON.parse(request.message));
    return JSON.stringify(Object.fromEntries(Object.entries(caseDeliverables[role.id]).map(([key, value]) => [
      key, value.replace(/\[\d+\]/g, ""),
    ])));
  } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/a";
  const outside = "/b";
  const { researchPack: pack } = await service.command(project, { type: "team_list", scope: project });
  const install = scope => service.command(scope, { type: "team_install_template", scope, templateId: pack.id, models: pack.roles.map(role => ({ role: role.id, model })) });
  const { team, chat } = await install(project);
  const external = await install(outside);
  const privateChat = await service.command(project, { scope: project, type: "team_new_chat", teamId: team.id, role: "main", private: true });
  const journal = new Map();
  const excerpt = "只发送这一段有界结论。";
  const messages = source(excerpt + "尾部不共享。");
  const a = markHandoffSources(project, "/a/A.jsonl", messages);
  const b = markHandoffSources(project, "/a/B.jsonl", source("会话 B 的内容"));
  const [ref] = a.keys();
  assert.throws(() => prepareDialogueHandoff(service.store, project, "B.jsonl", ref, b, journal), /可验证/);
  const fakeCredential = "refresh_token: labpilot-fake-value";
  const oldIndex = new Map([["legacy-ref", excerpt + "\n" + fakeCredential]]);
  assert.throws(() => prepareDialogueHandoff(service.store, project, "A.jsonl", "legacy-ref", oldIndex, journal), /疑似含有凭据/);
  const prepared = prepareDialogueHandoff(service.store, project, "A.jsonl", ref, a, journal);
  assert.deepEqual(prepared.targets.flatMap(item => item.chats.map(room => room.id)), [chat.id]);
  assert.deepEqual(service.store.messages(chat.id), []);
  assert.equal(calls.length, 0);
  const command = { type: "desktop_handoff_send", ticket: prepared.ticket, teamId: team.id, chatId: chat.id, excerpt };
  assert.throws(() => sendDialogueHandoff(service, project, "B.jsonl", command, b, journal), /已失效/);
  assert.throws(() => sendDialogueHandoff(service, outside, "A.jsonl", command, a, journal), /已失效/);
  assert.throws(() => sendDialogueHandoff(service, project, "A.jsonl", { ...command, excerpt: "从另一条会话取字" }, a, journal), /连续纯文本/);
  assert.throws(() => sendDialogueHandoff(service, project, "A.jsonl", { ...command, teamId: external.team.id, chatId: external.chat.id }, a, journal));
  assert.throws(() => sendDialogueHandoff(service, project, "A.jsonl", { ...command, chatId: privateChat.id }, a, journal), /群聊/);
  assert.equal(calls.length, 0);
  assert.throws(() => sendDialogueHandoff(service, project, "A.jsonl", { ...command, excerpt: fakeCredential }, a, journal), /疑似含有凭据/);
  assert.throws(() => sendDialogueHandoff(service, project, "A.jsonl", command,
    new Map([[ref, excerpt + "\n" + fakeCredential]]), journal), /疑似含有凭据/);
  assert.deepEqual(service.store.messages(chat.id), []);
  assert.equal(calls.length, 0);
  const received = sendDialogueHandoff(service, project, "A.jsonl", command, a, journal);
  assert.deepEqual(sendDialogueHandoff(service, project, "A.jsonl", command, a, journal), received);
  assert.throws(() => sendDialogueHandoff(service, project, "B.jsonl", command, b, journal), /已经发送/);
  for (let i = 0; i < 100 && service.jobs.size; i++) await delay(10);
  assert.equal(service.jobs.size, 0);
  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(sendDialogueHandoff(service, project, "A.jsonl", command, new Map(), new Map()), received);
  const history = service.store.messages(chat.id);
  assert.equal(history.filter(row => row.dialogueHandoff).length, 1);
  assert.equal(history.find(row => row.dialogueHandoff).text, excerpt);
  assert.equal(calls.length, 7);
  assert.ok(calls.every(call => call.dialogueExcerpt === excerpt && !call.history && !call.privateEvidence && call.sources.length === 0));
  assert.deepEqual(service.store.messages(external.chat.id), []);
});

test("ordinary workflow handoff is text-only, rejects invalid targets, and persists one receipt", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-handoff-workflow-"));
  const knowledge = new KnowledgeStore(storage);
  const calls = [];
  const model = { provider: "local-a", id: "fixture-a" };
  const models = [model];
  let service;
  const options = { storage, knowledge, availableModels: async () => models, run: async request => {
    assert.ok(request.agentArgs.includes("--no-tools") && request.agentArgs.includes("--no-context-files"));
    const phase = /Phase: (\w+)/.exec(request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1])[1];
    calls.push({ phase, data: JSON.parse(request.message) });
    if (phase === "TEAM_WORKFLOW_PLAN") return JSON.stringify({ tasks: [
      { id: "split", roleId: "splits", title: "复核分组", brief: "核对当前摘录", dependsOn: [] },
    ] });
    if (phase === "TEAM_WORKFLOW_TASK") return "已整理切分建议，缺少原始实验结果。";
    if (phase === "TEAM_WORKFLOW_REVIEW") return JSON.stringify({ decision: "accept", taskId: null, notes: ["边界明确"] });
    if (phase === "TEAM_WORKFLOW_REPORT") return JSON.stringify({ summary: "建议核对参与者分组。", openIssues: ["需要合成验证记录"] });
    assert.fail("Unexpected phase " + phase);
  } };
  service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/a";
  const other = "/b";
  const { researchPack: pack } = await service.command(project, { type: "team_list", scope: project });
  const install = scope => service.command(scope, { type: "team_install_template", scope, templateId: pack.id,
    models: pack.roles.map(role => ({ role: role.id, model })) });
  const { team, chat } = await install(project);
  const foreign = await install(other);
  const privateChat = await service.command(project, { scope: project, type: "team_new_chat", teamId: team.id, role: "splits", private: true });
  const { id: originalTeamId, ...teamConfig } = team;
  assert.equal(originalTeamId, chat.teamId);
  const unready = service.store.save(project, null, { ...teamConfig, roles: team.roles.map(role =>
    role.profile === "independent-reviewer" ? { ...role, model: { provider: "old", id: "removed" } } : role) });
  const unavailable = service.store.newChat(project, unready.id, "main");
  service.store.add(chat.id, "old", { kind: "user", name: "你", text: "ORIGINAL-GROUP-NOT-IN-SCOPE" });
  service.store.add(privateChat.id, "private", { kind: "user", name: "你", text: "PRIVATE-NOT-IN-SCOPE" });
  const excerpt = "验证集应按参与者分组。";
  const requirements = "整理两项可以核查的工作。";
  const sources = markHandoffSources(project, "/a/A.jsonl", source(excerpt + "ORDINARY-TAIL-NOT-IN-SCOPE"));
  const previews = new Map();
  const session = "A.jsonl";
  const receipt = prepareDialogueHandoff(service.store, project, session, [...sources.keys()][0], sources, previews, models);
  assert.deepEqual(receipt.targets.flatMap(row => row.chats.filter(room => room.workflow).map(({ id }) => id)), [chat.id]);

  const command = { type: "desktop_handoff_send", mode: "workflow", ticket: receipt.ticket, teamId: team.id, chatId: chat.id, excerpt, requirements };
  const send = change => sendDialogueHandoff(service, project, session, { ...command, ...change }, sources, previews, models);
  assert.throws(() => send({ teamId: foreign.team.id, chatId: foreign.chat.id }));
  assert.throws(() => send({ chatId: privateChat.id }), /群聊/);
  assert.throws(() => send({ teamId: unready.id, chatId: unavailable.id }), /缺少可用/);
  assert.throws(() => send({ requirements: "refresh_token: synthetic-not-a-secret" }), /疑似含有凭据/);
  assert.throws(() => send({ files: ["ignored.txt"] }), /纯文本/);
  assert.equal(calls.length, 0);
  assert.equal(service.store.workflow(chat.id), null);
  assert.equal(service.store.messages(chat.id).length, 1);

  const result = send({});
  assert.equal(result.mode, "workflow");
  assert.deepEqual(send({}), result);
  assert.throws(() => send({ requirements: "修改后的目标。" }), /已经发送/);
  for (let i = 0; i < 100 && service.jobs.size; i++) await delay(10);
  assert.equal(service.jobs.size, 0);
  assert.equal(service.store.workflow(chat.id, result.turn).status, "completed");
  assert.deepEqual(calls.map(({ phase }) => phase), ["TEAM_WORKFLOW_PLAN", "TEAM_WORKFLOW_TASK", "TEAM_WORKFLOW_REVIEW", "TEAM_WORKFLOW_REPORT"]);
  assert.ok(calls.every(({ data }) => data.dialogueExcerpt === excerpt && data.requirements === requirements && data.sources.length === 0));
  assert.doesNotMatch(JSON.stringify(calls), /NOT-IN-SCOPE|skillGuides|webSources|privateEvidence/);
  assert.equal(service.store.messages(chat.id).filter(message => message.dialogueHandoff).length, 1);
  assert.equal(service.store.reports.list(project).entries.length, 1);
  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(sendDialogueHandoff(service, project, session, command, new Map(), new Map()), result);
  assert.equal(calls.length, 4);
});

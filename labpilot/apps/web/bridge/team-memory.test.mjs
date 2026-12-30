import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { desktopIndex } from "./desktop-navigation.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { researchPack } from "./research-pack.mjs";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { TeamService } from "./team-service.mjs";

const approved = "APPROVED-A-59 使用参与者级切分。";
const hidden = "UNSELECTED-A-73 仅留在私聊。";
const aText = approved + "\n" + hidden;
const bText = "PRIVATE-B-83 仅留在训练诊断私聊。";
const echo = "MEMORY-REPLY-97";
const modelA = { provider: "local-memory-a", id: "memory-a" };
const modelB = { provider: "local-memory-b", id: "memory-b" };

test("role chats and explicitly confirmed excerpts are persistent and scoped to one selected group request", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-team-memory-"));
  const knowledge = new KnowledgeStore(storage);
  const calls = [];
  const options = { storage, knowledge, availableModels: async () => [modelA, modelB], run: async request => {
    const input = JSON.parse(request.message);
    const system = request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1];
    const member = researchPack.roles.find(role => system.includes("Role: " + role.name + "\n"));
    calls.push({ input, model: request.modelId, role: member?.id, system });
    if (!system.includes("TEAM_ROLE_")) return input.roleMemory ? echo : "普通团队回复";
    const records = caseDeliverables[member.id];
    return JSON.stringify(input.roleMemory ? { ...records, gate: echo } : records);
  } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });

  const project = "/fixture-memory";
  const otherProject = "/fixture-other-memory";
  const command = (payload, scope = project) => service.command(scope, { scope, ...payload });
  const { researchPack: template } = await command({ type: "team_list" });
  const models = template.roles.map(role => ({ role: role.id, model: role.id === "diagnostics" ? modelB : modelA }));
  const install = (templateId = template.id, scope = project) => command({ type: "team_install_template", templateId, models }, scope);
  const { team, chat: group } = await install();
  const { team: legacy, chat: legacyGroup } = await install("deep-learning-lab-v2");
  const { team: outsideTeam } = await install(template.id, otherProject);
  const newChat = (role, teamId = team.id, scope = project) => command({ type: "team_new_chat", teamId, role, private: true }, scope);
  const send = (chat, args, teamId = team.id, scope = project) => command({ teamId, chatId: chat.id, ...args }, scope);
  const a = await newChat("splits");
  const aSecond = await newChat("splits");
  const b = await newChat("diagnostics");
  const primary = await newChat("main");
  const outside = await newChat("splits", outsideTeam.id, otherProject);
  const oldPrivate = await command({ type: "team_new_chat", teamId: legacy.id, role: "splits" });
  assert.equal(group.private, false);
  assert.equal(primary.private, true);
  assert.equal(oldPrivate.private, true);
  assert.equal(a.private, true);
  assert.notEqual(primary.id, group.id);
  assert.notEqual(a.id, aSecond.id);
  await assert.rejects(send(primary, { type: "team_discuss", text: "私聊不能群发" }), /只有主 Agent/);
  await assert.rejects(send(primary, { type: "team_handoff_preview", messageId: "x" }), /团队会话/);

  const finish = async (chat, payload, teamId = team.id, scope = project) => {
    const { turn } = await send(chat, payload, teamId, scope);
    for (let i = 0; i < 300; i++) {
      const history = await send(chat, { type: "team_history" }, teamId, scope);
      if (!history.active) return history.messages.filter(row => row.turn === turn);
      await delay(10);
    }
    assert.fail("dialogue did not finish");
  };
  const dm = (chat, text, teamId, scope) => finish(chat, { type: "team_prompt", text }, teamId, scope);
  const mention = (id, use = false, chat = group, teamId = team.id) => finish(chat, {
    type: "team_follow_up", recipientId: id, text: "请检查我的群聊计划。", ...(use ? { useRoleMemory: true } : {}),
  }, teamId);
  const preview = (chat, messageId, text, teamId, scope) => send(chat, { type: "team_memory_preview", messageId, text }, teamId, scope);
  const save = (chat, ticket, extra, teamId, scope) => send(chat, { type: "team_memory_save", ticket, confirmed: true, ...extra }, teamId, scope);
  const checkNoPrivate = (call, extra = []) => {
    const text = JSON.stringify(call.input);
    for (const secret of [approved, hidden, bText, echo, ...extra]) assert.ok(!text.includes(secret), text);
  };

  const first = (await dm(a, aText)).find(row => row.kind === "user");
  await dm(a, "请延续上一轮讨论。");
  assert.equal(calls.at(-1).model, modelA.id);
  assert.match(calls.at(-1).input.history.find(row => row.kind === "user").text, /APPROVED-A-59.*\nUNSELECTED-A-73/);
  const second = (await dm(b, bText)).find(row => row.kind === "user");
  assert.equal(calls.at(-1).model, modelB.id);
  assert.deepEqual(calls.at(-1).input.history, []);
  await dm(aSecond, "同成员的新私聊独立开始。");
  assert.deepEqual(calls.at(-1).input.history, []);
  await dm(primary, "私聊研究统筹。");
  assert.equal(calls.at(-1).role, "main");
  assert.deepEqual(calls.at(-1).input.history, []);
  await dm(outside, "边界验证用私聊。", outsideTeam.id, otherProject);
  assert.doesNotMatch(JSON.stringify(await desktopIndex(storage, new Set([project]), service.store)), /APPROVED-A-59|PRIVATE-B-83/);
  assert.doesNotMatch(JSON.stringify(service.runIndex([project], "finished")), /APPROVED-A-59|PRIVATE-B-83/);
  await mention("splits", true);
  checkNoPrivate(calls.at(-1));
  await mention("diagnostics", true);
  checkNoPrivate(calls.at(-1));
  assert.equal(calls.at(-1).model, modelB.id);

  await assert.rejects(preview(b, first.id, approved), /本私聊/);
  await assert.rejects(preview(aSecond, first.id, approved), /本私聊/);
  await assert.rejects(preview(group, first.id, approved), /私聊管理/);
  await assert.rejects(preview(oldPrivate, first.id, approved, legacy.id), /本私聊/);
  await assert.rejects(preview(outside, first.id, approved, outsideTeam.id, otherProject), /本私聊/);
  await assert.rejects(preview(a, second.id, bText), /本私聊/);
  await assert.rejects(preview(a, first.id, approved + " 改造的字"), /连续/);
  const fileScoped = service.store.add(a.id, "files-fixture", { kind: "user", name: "你", paths: ["selected.md"], text: "仅用于所选文件" });
  await assert.rejects(preview(a, fileScoped.id, fileScoped.text), /本私聊/);
  const credentials = (await dm(a, "密码：fixture-secret-only")).find(row => row.kind === "user");
  await assert.rejects(preview(a, credentials.id, credentials.text), /凭据|密码/);
  const pending = await preview(a, first.id, approved);
  assert.equal(pending.text, approved);
  assert.equal(pending.team, team.name);
  assert.equal(pending.role, "数据审查");
  assert.equal(pending.project, project);
  await assert.rejects(save(a, pending.ticket, { confirmed: false }), /确认无效/);
  await assert.rejects(save(a, pending.ticket, { text: hidden }), /确认无效/);
  await assert.rejects(save(b, pending.ticket), /确认无效/);
  await assert.rejects(save(oldPrivate, pending.ticket, {}, legacy.id), /确认无效/);
  await assert.rejects(save(outside, pending.ticket, {}, outsideTeam.id, otherProject), /确认无效/);
  assert.deepEqual(await send(a, { type: "team_memory_list" }), []);
  const [memory] = await save(a, pending.ticket);
  assert.equal(memory.text, approved);
  assert.equal(memory.sourceMessageId, first.id);
  await assert.rejects(save(a, pending.ticket), /确认无效/);
  await assert.rejects(send(b, { type: "team_memory_change", memoryId: memory.id, action: "delete" }), /没有该条/);

  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(await send(aSecond, { type: "team_memory_list" }), [memory]);
  assert.deepEqual(await send(b, { type: "team_memory_list" }), []);
  assert.deepEqual(await send(oldPrivate, { type: "team_memory_list" }, legacy.id), []);
  assert.equal((await send(primary, { type: "team_history" })).chat.private, true);
  assert.match((await send(a, { type: "team_history" })).messages.map(row => row.text).join("\n"), /UNSELECTED-A-73/);

  await mention("splits");
  checkNoPrivate(calls.at(-1));
  const used = await mention("splits", true);
  assert.deepEqual(calls.at(-1).input.roleMemory, [approved]);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).input), /UNSELECTED-A-73|PRIVATE-B-83/);
  const badge = used.find(row => row.kind === "user");
  assert.deepEqual(badge.memorySources, [{ id: memory.id, sourceChatId: a.id, sourceMessageId: first.id }]);
  assert.doesNotMatch(JSON.stringify(badge), /APPROVED-A-59|UNSELECTED-A-73/);
  const reply = used.find(row => row.kind === "answer");
  assert.equal(reply.memoryContext, true);
  await assert.rejects(send(group, { type: "team_handoff_preview", messageId: reply.id }), /本会话/);
  await assert.rejects(send(group, { type: "team_discuss", text: "全队", useRoleMemory: true }), /单独点名/);
  await mention("diagnostics", true);
  checkNoPrivate(calls.at(-1));
  await mention("splits", true, legacyGroup, legacy.id);
  checkNoPrivate(calls.at(-1));
  await finish(group, { type: "team_discuss", text: "全队请复核。" });
  for (const call of calls.slice(-7)) checkNoPrivate(call);

  const change = action => send(aSecond, { type: "team_memory_change", memoryId: memory.id, action });
  assert.equal((await change("disable"))[0].enabled, 0);
  await mention("splits", true);
  checkNoPrivate(calls.at(-1));
  await change("enable");
  await mention("splits", true);
  assert.deepEqual(calls.at(-1).input.roleMemory, [approved]);
  assert.deepEqual(await change("delete"), []);
  await mention("splits", true);
  checkNoPrivate(calls.at(-1));
  assert.deepEqual((await send(group, { type: "team_history" })).messages.find(row => row.id === badge.id).memorySources, badge.memorySources);

  const oldMsg = (await dm(oldPrivate, "数据切分的私聊策略", legacy.id)).find(row => row.kind === "user");
  const oldNote = await preview(oldPrivate, oldMsg.id, oldMsg.text, legacy.id);
  await save(oldPrivate, oldNote.ticket, {}, legacy.id);
  const oldUses = await mention("splits", true, legacyGroup, legacy.id);
  assert.deepEqual(calls.at(-1).input.roleMemory, [oldMsg.text]);
  const oldEcho = oldUses.find(row => row.kind === "answer");
  await assert.rejects(send(legacyGroup, { type: "team_follow_up", text: "转发", recipientId: "diagnostics", replyTo: oldEcho.id }, legacy.id), /本会话/);
  await assert.rejects(send(legacyGroup, { type: "team_follow_up", text: "转发", recipientId: "splits", peerId: "diagnostics", useRoleMemory: true }, legacy.id), /单独点名/);
  await mention("diagnostics", true, legacyGroup, legacy.id);
  checkNoPrivate(calls.at(-1), [oldMsg.text]);
});

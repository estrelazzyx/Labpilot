import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { TeamService } from "./team-service.mjs";
import { markHandoffSources, prepareDialogueHandoff, searchDialogueHandoffEvidence, sendDialogueHandoff } from "./dialogue-handoff.mjs";

test("explicit workflow evidence resolves only the approved current line and does not persist its body", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-evidence-workflow-"));
  const knowledge = new KnowledgeStore(storage);
  const project = "/p";
  const outside = "/outside";
  const model = { provider: "local", id: "fixture" };
  const models = [model];
  const calls = [];
  let hold;
  let phaseGate;
  const plan = JSON.stringify({ tasks: [{ id: "split", roleId: "splits", title: "复核分组", brief: "核对当前资料", dependsOn: [] }] });
  const service = new TeamService({ storage, knowledge, availableModels: async () => models, run: async request => {
    assert.ok(request.agentArgs.includes("--no-tools"));
    const phase = /Phase: (\w+)/.exec(request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1])[1];
    const input = JSON.parse(request.message);
    calls.push({ phase, input });
    if (phase === "TEAM_WORKFLOW_PLAN") {
      if (phaseGate) await phaseGate;
      return plan;
    }
    if (phase === "TEAM_WORKFLOW_TASK") return "建议按组复核 [1] [2]，不要转录 " + input.sources[0].excerpt;
    if (phase === "TEAM_WORKFLOW_REVIEW") return JSON.stringify({ decision: "accept", taskId: null, notes: ["核对了证据边界。"] });
    if (phase === "TEAM_WORKFLOW_REPORT") return JSON.stringify({ summary: "合成验证结论 [1]", openIssues: [] });
    assert.fail(phase);
  } });
  t.after(async () => { hold?.(); service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const { researchPack } = await service.command(project, { type: "team_list", scope: project });
  const install = scope => service.command(scope, { type: "team_install_template", scope, templateId: researchPack.id,
    models: researchPack.roles.map(role => ({ role: role.id, model })) });
  const { team, chat } = await install(project);
  const foreign = await install(outside);
  const second = await service.command(project, { type: "team_new_chat", scope: project, teamId: team.id, role: "main" });
  const otherLibrary = knowledge.create(project, "替代资料库");
  const document = "synthetic-groups.md";
  const line = version => "syntheticgroup 参与者应按组划分。版本标记 " + version + "。";
  const save = version => knowledge.import(project, team.library.id, document, "未选资料 OUTSIDE-APPROVED-LINE\n" + line(version));
  save("SYNTH-V1");
  knowledge.import(project, team.library.id, "unsafe.md", "credentialanchor refresh_token: synthetic-fake-value\n合成测试对照");
  knowledge.import(project, team.library.id, "single.md", "singledoc 这是一段无法和全文区分的短资料。");
  const session = "fixture.jsonl";
  const excerpt = "请核对合成验证分组。";
  const sources = markHandoffSources(project, "/p/" + session, [
    { role: "user", content: [{ type: "text", text: "合成提问" }] },
    { role: "assistant", stopReason: "stop", timestamp: 3, content: [{ type: "text", text: excerpt }] },
  ]);
  const previews = new Map();
  const prepare = () => prepareDialogueHandoff(service.store, project, session, [...sources.keys()][0], sources, previews, models, knowledge);
  const preview = prepare();
  const search = (ticket, query, chatId = chat.id, teamId = team.id, scope = project) =>
    searchDialogueHandoffEvidence(service, scope, session, { type: "desktop_handoff_evidence", ticket, teamId, chatId, query }, sources, previews);
  const send = (ticket, evidenceIds, extra = {}) => sendDialogueHandoff(service, project, session, {
    type: "desktop_handoff_send", mode: "workflow", ticket, teamId: team.id, chatId: chat.id, excerpt, evidenceIds, ...extra,
  }, sources, previews, models);
  assert.deepEqual(search(preview.ticket, "credentialanchor"), []);
  assert.deepEqual(search(preview.ticket, "singledoc"), []);
  assert.throws(() => search(preview.ticket, "syntheticgroup", foreign.chat.id, foreign.team.id, outside), /重新预览/);
  const [v1] = search(preview.ticket, "syntheticgroup");
  assert.equal(v1.from, 2);
  assert.equal(v1.excerpt, line("SYNTH-V1"));
  assert.throws(() => send(preview.ticket, [randomUUID()]), /不可用|失去/);
  assert.throws(() => send(preview.ticket, [v1.id], { chatId: second.id }), /失去/);
  assert.throws(() => send(preview.ticket, [v1.id], { evidence: [{ excerpt: "客户端伪造" }] }), /纯文本/);
  const { id, ...priorTeam } = team;
  service.store.save(project, id, { ...priorTeam, library: otherLibrary });
  assert.throws(() => send(preview.ticket, [v1.id]), /失去/);
  service.store.save(project, id, priorTeam);
  save("SYNTH-V2");
  assert.throws(() => send(preview.ticket, [v1.id]), /已更新/);
  assert.equal(calls.length, 0);
  assert.equal(service.store.messages(chat.id).length, 0);

  const [v2] = search(preview.ticket, "syntheticgroup");
  assert.notEqual(v2.version, v1.version);
  const accepted = send(preview.ticket, [v2.id]);
  assert.deepEqual(send(preview.ticket, [v2.id]), accepted);
  const settle = async () => {
    for (let i = 0; i < 120 && service.jobs.size; i++) await delay(10);
    assert.equal(service.jobs.size, 0);
  };
  await settle();
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.input.sources.length === 1 && call.input.sources[0].excerpt === line("SYNTH-V2")));
  assert.doesNotMatch(JSON.stringify(calls), /OUTSIDE-APPROVED-LINE|SYNTH-V1/);
  const run = service.store.workflow(chat.id, accepted.turn);
  assert.equal(run.status, "completed");
  assert.equal(run.sources.length, 0);
  assert.equal(run.handoff.evidence[0].version, v2.version);
  assert.match(run.tasks[0].attempts[0].result, /\[1\]/);
  assert.doesNotMatch(run.tasks[0].attempts[0].result, /\[2\]/);
  assert.doesNotMatch(JSON.stringify(run), /SYNTH-V2/);
  assert.doesNotMatch(JSON.stringify(service.store.messages(chat.id)), /SYNTH-V2/);
  const read = (turn = accepted.turn) => service.command(project, { type: "team_workflow_evidence", scope: project, teamId: team.id, chatId: chat.id, turn, index: 0 });
  assert.equal((await read()).excerpt, v2.excerpt);
  const report = service.store.reports.list(project).entries[0];
  const open = () => service.command(project, { type: "team_report_open", scope: project, messageId: report.id, withReview: true });
  assert.equal((await open()).review.evidence.links[0].version, v2.version);
  save("SYNTH-V3");
  await assert.rejects(read(), /已更新/);
  const stale = (await open()).review.evidence.links[0];
  assert.equal(stale.available, false);
  assert.equal(stale.version, v2.version);
  assert.doesNotMatch(JSON.stringify(stale), /SYNTH-V[23]/);
  await assert.rejects(service.command(project, {
    scope: project, teamId: team.id, chatId: chat.id, type: "team_report_action", action: "ask",
    reportId: report.id, text: "请复核。", sourceIds: [],
  }), /已更新/);
  assert.equal(calls.length, 4);

  phaseGate = new Promise(resolve => { hold = resolve; });
  const fresh = prepare();
  const [v3] = search(fresh.ticket, "syntheticgroup");
  const active = send(fresh.ticket, [v3.id]);
  for (let i = 0; i < 100 && calls.length < 5; i++) await delay(10);
  assert.equal(calls.length, 5);
  const current = knowledge.db.prepare("SELECT document FROM workflow_current_documents WHERE library=? AND name=?").get(team.library.id, document);
  knowledge.db.prepare("DELETE FROM excerpt_tokens WHERE rowid IN (SELECT id FROM excerpts WHERE document=?)").run(current.document);
  knowledge.db.prepare("DELETE FROM excerpts WHERE document=?").run(current.document);
  knowledge.db.prepare("DELETE FROM documents WHERE id=?").run(current.document);
  assert.deepEqual(search(prepare().ticket, "syntheticgroup"), []);
  hold();
  await settle();
  assert.equal(calls.length, 5);
  const interrupted = service.workflow(chat.id, active.turn);
  assert.equal(interrupted.status, "failed");
  await assert.rejects(service.command(project, {
    scope: project, teamId: team.id, chatId: chat.id, type: "team_workflow_control", turn: active.turn,
    epoch: interrupted.epoch, action: "retry",
  }), /已更新/);
  assert.equal(calls.length, 5);
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { openDialogue } from "./team-dialogue.mjs";
import { TeamService } from "./team-service.mjs";

test("run center keeps active dialogue and workflow visible behind 100 newer failed turns", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-run-index-"));
  const service = new TeamService({ storage, run: () => assert.fail("unexpected model request") });
  const { store } = service;
  t.after(async () => { store.close(); await rm(storage, { recursive: true, force: true }); });
  let now = Date.now();
  t.mock.method(Date, "now", () => ++now);
  const project = "/run-index";
  const team = store.save(project, null, { name: "Team", main: { id: "main", name: "Coordinator" }, roles: [] });
  const newChat = () => store.newChat(project, team.id, "main").id;
  const user = { kind: "user", text: "Fixture" };
  const open = (chat, turn, owner = "other-worker") =>
    openDialogue(store, chat, turn, owner, 1, user, new AbortController().signal);
  const active = open(newChat(), "active");
  store.createExecution(newChat(), { turn: "workflow", status: "queued", tasks: [] }, {}, "other-worker", user);
  const failures = newChat();
  for (let i = 0; i < 100; i++) open(failures, "failed-" + i).end(true);

  const index = filter => service.runIndex([project], filter);
  assert.deepEqual(index("running").map(row => row.turn), ["workflow", "active"]);
  assert.deepEqual(index("attention").map(row => row.turn), Array.from({ length: 60 }, (_, i) => "failed-" + (99 - i)));
  assert.deepEqual(index("finished"), []);
  active.end(false);
  assert.deepEqual(index("running").map(row => row.turn), ["workflow"]);
  assert.deepEqual(index("finished").map(row => row.turn), ["active"]);
  assert.deepEqual(service.runIndex(["/separate-project"], "running"), []);

  open(newChat(), "lost", service.workflowOwner + "lost");
  const [interrupted] = index("attention");
  assert.equal(interrupted.turn, "lost");
  assert.equal(interrupted.status, "interrupted");
});

test("workflow progress reads only the selected public run from persisted state", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-run-progress-"));
  const knowledge = new KnowledgeStore(storage);
  let calls = 0;
  const model = { provider: "local-a", id: "fixture-a" };
  const options = { storage, knowledge, availableModels: async () => [model], run: async () => { calls++; throw new Error("unexpected"); } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/progress";
  const otherProject = "/separate-project";
  const command = (scope, input) => service.command(scope, { scope, ...input });
  const { researchPack } = await command(project, { type: "team_list" });
  const install = scope => command(scope, { type: "team_install_template", templateId: researchPack.id, models: researchPack.roles.map(role => ({ role: role.id, model })) });
  const { chat, team } = await install(project);
  const { chat: elsewhere, team: otherTeam } = await install(otherProject);
  const privateChat = await command(project, { type: "team_new_chat", teamId: team.id, role: "splits" });
  const secondChat = await command(project, { type: "team_new_chat", teamId: team.id, role: "main" });
  const turn = "9cf2a392-1a07-49d5-9d93-ca729139ed75";
  const common = { turn, question: "question-sentinel", status: "failed", phase: "tasks", resumable: true,
    issues: ["hidden-issue"], report: "hidden-report", sources: [{ excerpt: "hidden-source" }], reviews: [],
    stopReason: "private-provider-diagnostic", reviewer: { id: "review", name: "审查", model: "placeholder" } };
  service.store.saveWorkflow(chat.id, { ...common, tasks: [
    { id: "papers", name: "论文", roleId: "papers", title: "写交付", status: "done", dependsOn: [],
      brief: "hidden-brief", attempts: [{ handoffs: [], result: "一份可读交付" }, { handoffs: [], issue: "hidden-attempt" }] },
    { id: "splits", name: "数据", roleId: "splits", title: "检查分组", status: "failed", dependsOn: ["papers"],
      attempts: [{ handoffs: [], result: "password = TEST-FIXTURE" }, { handoffs: [], issue: "任务产物为空或超过 6000 字符。" }] },
    { id: "evaluation", name: "评估", roleId: "evaluation", title: "校对指标", status: "blocked", dependsOn: ["splits"],
      attempts: [], issue: "internal-dependency-message" },
  ] });
  const preview = (scope, teamId, chatId, selectedTurn = turn) => command(scope, {
    type: "team_workflow_progress", teamId, chatId, turn: selectedTurn,
  });

  await assert.rejects(preview(otherProject, team.id, chat.id));
  await assert.rejects(preview(otherProject, otherTeam.id, elsewhere.id), /当前会话没有/);
  await assert.rejects(preview(project, team.id, secondChat.id), /当前会话没有/);
  await assert.rejects(preview(project, team.id, privateChat.id), /仅团队群聊/);
  await assert.rejects(preview(project, team.id, chat.id, "invalid"), /无效/);
  const before = await preview(project, team.id, chat.id);
  assert.equal(before.status, "failed");
  assert.match(before.note, /模型调用或结果校验失败/);
  assert.deepEqual(before.tasks[0].delivery, { version: 1, text: "一份可读交付" });
  assert.deepEqual(before.tasks[1].delivery, { version: 1 });
  assert.equal(before.tasks[1].failure, "任务产物为空或超过 6000 字符。");
  assert.deepEqual(before.tasks[2].dependsOn, ["splits"]);
  assert.doesNotMatch(JSON.stringify(before), /sentinel|hidden-|private-provider|TEST-FIXTURE|internal-dependency/);

  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(await preview(project, team.id, chat.id), before);
  assert.equal(calls, 0);
});

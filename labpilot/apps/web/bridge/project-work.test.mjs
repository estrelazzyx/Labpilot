import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TeamStore } from "./team-store.mjs";
import { TeamService } from "./team-service.mjs";

const task = (id, result) => ({
  id, name: "数据审查", title: "核对数据边界", status: "done",
  attempts: [{ result: "第一版合成交付" }, { result }],
});
const saveCommand = (templateId, revision, title, requirements) => ({
  type: "desktop_task_template_save", templateId, revision, title, requirements,
});

test("project templates only store explicit fields and repeat saves idempotently", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-task-templates-"));
  let store = new TeamStore(storage);
  t.after(async () => { store.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/project";
  const id = randomUUID();
  const create = saveCommand(id, 0, "核对参与者分组", "列出三项交付与缺少的证据。");
  assert.throws(() => store.projectWork.saveTemplate(project, { ...create, excerpt: "禁止保存" }), /两个|只接收/);
  assert.throws(() => store.projectWork.saveTemplate(project, { ...create, requirements: "secret_key: synthetic-value" }), /疑似含有凭据/);
  assert.equal(store.projectWork.templates(project).length, 0);
  const one = store.projectWork.saveTemplate(project, create);
  assert.deepEqual(store.projectWork.saveTemplate(project, create), one);
  const edit = saveCommand(id, one.revision, "更新后的项目任务", create.requirements);
  assert.throws(() => store.projectWork.saveTemplate("/other", edit), /模板已更新/);
  const two = store.projectWork.saveTemplate(project, edit);
  assert.deepEqual(store.projectWork.saveTemplate(project, edit), two);
  assert.throws(() => store.projectWork.saveTemplate(project, create), /模板已更新/);
  store.close();
  store = new TeamStore(storage);
  assert.deepEqual(store.projectWork.templates(project), [two]);
  assert.deepEqual(store.projectWork.templates("/other"), []);
});

test("delivery lookup excludes private and foreign work, and report continuation keeps one receipt", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-work-items-"));
  let modelCalls = 0;
  const options = { storage, run: async () => { modelCalls++; return "合成回答，建议补充实验对照。"; } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/a";
  const other = "/b";
  const config = { name: "合成团队", main: { id: "main", name: "主 Agent", model: { provider: "local", id: "mock" } }, roles: [] };
  const team = service.store.save(project, null, config);
  const otherTeam = service.store.save(other, null, config);
  const chat = service.store.newChat(project, team.id, "main");
  const privateChat = service.store.newChat(project, team.id, "main", undefined, true);
  const foreignChat = service.store.newChat(other, otherTeam.id, "main");
  const publicTurn = randomUUID();
  const privateTurn = randomUUID();
  const foreignTurn = randomUUID();
  service.store.saveWorkflow(chat.id, { turn: publicTurn, status: "completed", report: "合成报告", handoff: { title: "合成课题" }, tasks: [task("public", "第二版合成公开交付"),
    task("secret", "refresh_token: SYNTHETIC-NOT-SECRET")] });
  service.store.saveWorkflow(privateChat.id, { turn: privateTurn, tasks: [task("private", "PRIVATE_FIXTURE_ONLY")] });
  service.store.saveWorkflow(foreignChat.id, { turn: foreignTurn, tasks: [task("foreign", "FOREIGN_FIXTURE_ONLY")] });
  assert.equal(service.store.projectWork.index(project)[0].canContinue, false);
  service.store.reports.insert(chat.id, publicTurn, "workflow", "completed", "公开分组结论", "需补证据", "可继续", []);
  const publicIndex = service.store.projectWork.index(project);
  assert.equal(publicIndex.length, 2);
  const delivery = publicIndex.find(row => row.key.kind === "task");
  const report = publicIndex.find(row => row.key.kind === "report");
  assert.equal(delivery.version, 2);
  assert.equal(delivery.continuationReportId, report.key.item);
  assert.equal(delivery.taskTitle, "合成课题");
  assert.equal(Object.hasOwn(delivery, "text"), false);
  assert.equal(service.store.projectWork.detail(project, delivery.key).text, "第二版合成公开交付");
  assert.throws(() => service.store.projectWork.detail(other, delivery.key), /当前项目没有/);
  assert.throws(() => service.store.projectWork.detail(project, { kind: "task", chatId: privateChat.id, turn: privateTurn, item: "private" }), /当前项目没有/);
  assert.throws(() => service.store.projectWork.detail(project, { kind: "task", chatId: chat.id, turn: publicTurn, item: "secret" }), /当前项目没有/);
  assert.equal(modelCalls, 0);
  service.store.label(chat.id, "archive", true);
  assert.equal(service.store.projectWork.detail(project, report.key).canContinue, false);
  assert.equal(service.store.projectWork.detail(project, delivery.key).canContinue, false);
  service.store.label(chat.id, "archive", false);
  const command = { type: "team_report_action", scope: project, teamId: team.id, chatId: chat.id, reportId: report.key.item,
    action: "ask", text: "请核对下一步。", sourceIds: [], ticket: randomUUID() };
  const send = change => service.command(project, { ...command, ...change });
  await assert.rejects(send({ text: "refresh_token: synthetic" }), /疑似含有凭据/);
  await assert.rejects(send({ chatId: privateChat.id }), /汇报/);
  assert.equal(modelCalls, 0);
  const received = await send({});
  assert.deepEqual(await send({}), received);
  for (let i = 0; service.jobs.size && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(modelCalls, 1);
  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(await send({}), received);
  assert.equal(modelCalls, 1);
});

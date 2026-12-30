import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { TeamService } from "./team-service.mjs";
import { validatePlan } from "./team-workflow.mjs";

const design = { id: "design", roleId: "model-design", title: "设计基线", brief: "依据诊断设计最小对照", dependsOn: ["diagnose"] };
const diagnosis = { id: "diagnose", roleId: "diagnostics", title: "诊断", brief: "列出观测和异常", dependsOn: [] };
const papers = { id: "paper", roleId: "papers", title: "论文证据", brief: "区分证据与推测", dependsOn: [] };
const plan = { tasks: [design, diagnosis, papers] };
const accepted = JSON.stringify({ decision: "accept", taskId: null, notes: ["可用。"] });
const returned = JSON.stringify({ decision: "return", taskId: "diagnose", notes: ["缺少假设范围。"] });
const report = JSON.stringify({ summary: "保留证据 [1] 与无效标号 [99] [W1]", openIssues: ["缺少训练日志。"] });

test("workflow plans reject cyclic, missing, duplicate, unapproved, and tool-like fields before dispatch", () => {
  const eligible = new Set(["model-design", "diagnostics", "papers"]);
  assert.deepEqual(validatePlan(plan, eligible).map(task => task.id), ["diagnose", "design", "paper"]);
  for (const [tasks, reason] of [
    [[{ ...diagnosis, dependsOn: ["design"] }, design], /成环/],
    [[design], /不存在/],
    [[diagnosis, diagnosis], /重复/],
    [[diagnosis, { ...design, roleId: "diagnostics" }], /重复/],
    [[{ ...diagnosis, roleId: "elsewhere" }], /未授权/],
    [[{ ...diagnosis, command: "any tool" }], /不支持/],
    [[{ ...diagnosis, dependsOn: ["design", "design"] }, design], /重复/],
  ]) assert.throws(() => validatePlan({ tasks }, eligible), reason);
});

async function fixture(t, reply) {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-workflow-"));
  const knowledge = new KnowledgeStore(storage);
  const calls = [];
  const available = [{ provider: "fixture-a", id: "a" }, { provider: "fixture-b", id: "b" }];
  const options = { storage, knowledge, simulated: true, search: () => assert.fail("workflow attempted web search"),
    availableModels: async () => available, run: async input => {
      const prompt = input.agentArgs.join(" ");
      const phase = prompt.match(/Phase: TEAM_WORKFLOW_([A-Z]+)/)[1];
      const context = JSON.parse(input.message);
      calls.push({ phase, context, model: input.modelProvider });
      for (const flag of ["--no-tools", "--no-skills", "--no-extensions", "--no-context-files"]) assert.ok(input.agentArgs.includes(flag));
      assert.equal(input.timeoutMs, null);
      for (const key of ["file", "files", "webSources", "history"]) assert.equal(context[key], undefined);
      return reply(phase, context, input.signal);
    },
  };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/project";
  const request = command => service.command(project, { scope: project, ...command });
  const { researchPack } = await request({ type: "team_list" });
  async function install(legacy = false) {
    const roles = legacy ? researchPack.roles.filter(role => !role.workflowRole) : researchPack.roles;
    return request({ type: "team_install_template", templateId: legacy ? researchPack.libraryKey : researchPack.id,
      models: roles.map((role, index) => ({ role: role.id, model: available[index % 2] })) });
  }
  const old = await install(true);
  const { team, chat } = await install();
  assert.equal(team.roles.length, 6);
  assert.equal(old.chat.snapshot.roles.length, 4);
  assert.equal(old.team.library.id, team.library.id);
  assert.equal(knowledge.documents(project, team.library.id).length, 4);
  const key = { teamId: team.id, chatId: chat.id };
  const history = () => request({ ...key, type: "team_history" });
  const control = async action => {
    const { workflow: current } = await history();
    return request({ ...key, type: "team_workflow_control", turn: current.turn, epoch: current.epoch, action });
  };
  const workflow = changes => request({ ...key, type: "team_workflow", text: "NaN 训练损失", reviewerId: "independent-review",
    workerIds: ["diagnostics", "model-design", "papers"], skills: ["diagnostics/training-diagnostics", "model-design/model-design"], ...changes });
  return { calls, request, key, history, workflow, control, restart: () => { service.store.close(); service = new TeamService(options); }, rawStore: () => service.store };
}

async function settle(history) {
  for (let i = 0; i < 100; i++) {
    const entry = await history();
    if (!entry.active) return entry.workflow;
    await delay(10);
  }
  assert.fail("workflow never settled");
}

test("workflow dispatches only approved roles, refreshes descendants once, preserves versions and report", async t => {
  const f = await fixture(t, (phase, context) => {
    if (phase === "PLAN") {
      assert.deepEqual(context.eligible.map(role => role.id), ["diagnostics", "model-design", "papers"]);
      return JSON.stringify(plan);
    }
    if (phase === "REPORT") return report;
    if (phase === "REVIEW") return returned;
    if (context.task.id === "diagnose") {
      assert.deepEqual(context.skillGuides.map(skill => skill.id), ["training-diagnostics"]);
      if (!context.rework) return "诊断 A [1]";
      assert.equal(context.rework.previous, "诊断 A [1]");
      return "诊断 B [1]";
    }
    if (context.task.id === "design") {
      assert.deepEqual(context.skillGuides.map(skill => skill.id), ["model-design"]);
      assert.equal(context.handoffs[0].result, context.rework ? "诊断 B [1]" : "诊断 A [1]");
      return "派生设计";
    }
    assert.equal(context.skillGuides, undefined);
    return "独立论文产物";
  });
  const { turn } = await f.workflow();
  const run = await settle(f.history);
  assert.equal(run.status, "partial");
  assert.deepEqual(run.reviews.map(review => review.status), ["return", "return"]);
  assert.deepEqual(run.tasks.map(task => task.attempts.length), [2, 2, 1]);
  assert.deepEqual(run.tasks[1].attempts.map(attempt => attempt.handoffs), [[{ id: "diagnose", attempt: 1 }], [{ id: "diagnose", attempt: 2 }]]);
  assert.match(run.report, /第 \d+–\d+ 行/);
  assert.match(run.report, /本轮返工已用完/);
  assert.match(run.report, /缺少训练日志/);
  assert.doesNotMatch(run.report, /\[99\]|\[W1\]/);
  assert.notEqual(f.calls.find(call => call.context.task?.id === "diagnose").model, f.calls.find(call => call.context.task?.id === "design").model);
  f.restart();
  assert.deepEqual(await f.request({ ...f.key, type: "team_workflow_detail", turn }), run);
});

test("workflow rejects paths, web search, unknown workers, and mismatched skills; failures block dependencies", async t => {
  let failing = true;
  const f = await fixture(t, (phase, context) => {
    if (phase === "PLAN") return JSON.stringify(plan);
    if (phase === "REPORT") return report;
    if (phase === "REVIEW") return accepted;
    if (context.task.id === "diagnose" && failing) throw Error("simulated failure");
    return "局部结果";
  });
  await assert.rejects(f.workflow({ paths: ["private.txt"] }), /只接收/);
  await assert.rejects(f.workflow({ webQuery: "search" }), /只接收/);
  await assert.rejects(f.workflow({ workerIds: ["main"] }), /不同的任务角色/);
  await assert.rejects(f.workflow({ reviewerId: "papers" }), /独立审查员/);
  await assert.rejects(f.workflow({ workerIds: ["papers"] }), /本轮角色/);
  await assert.rejects(f.request({ ...f.key, scope: "/elsewhere", type: "team_workflow_detail", turn: "a".repeat(36) }), /项目已切换/);
  assert.equal(f.calls.length, 0);
  await f.workflow();
  const run = await settle(f.history);
  assert.equal(run.status, "failed");
  assert.deepEqual(run.tasks.map(task => task.status), ["failed", "blocked", "waiting"]);
  assert.match(run.report, /缺少前序产物：diagnose/);
  failing = false;
  await f.control("retry");
  const resumed = await settle(f.history);
  assert.equal(resumed.status, "completed");
  assert.equal(f.calls.filter(call => call.phase === "PLAN").length, 1);
  assert.match(resumed.report, /局部结果/);
});

test("cancelling a dependency preserves upstream work and never calls review or summary", async t => {
  let announce;
  const running = new Promise(resolve => { announce = resolve; });
  const f = await fixture(t, async (phase, context, signal) => {
    if (phase === "PLAN") return JSON.stringify(plan);
    assert.equal(phase, "TASK");
    if (context.task.id === "diagnose") return "先完成的诊断";
    assert.equal(context.task.id, "design");
    announce();
    return delay(60000, "unreachable", { signal });
  });
  await f.workflow();
  await running;
  await f.control("cancel");
  const run = await settle(f.history);
  assert.equal(run.status, "cancelled");
  assert.deepEqual(run.tasks.map(task => task.status), ["done", "cancelled", "cancelled"]);
  assert.match(run.report, /先完成的诊断/);
  assert.deepEqual(f.calls.map(call => call.phase), ["PLAN", "TASK", "TASK"]);
});

test("interrupted workflow history is durable and exits without a new inference", async t => {
  const f = await fixture(t, () => assert.fail("recovery must not call a model"));
  const turn = "a".repeat(36);
  const saved = { turn, question: "已保存需求", status: "running", simulated: true, sources: [], issues: [], reviews: [],
    tasks: [{ ...diagnosis, name: "训练诊断", model: "fixture-b/b", status: "done", attempts: [{ result: "已保存产物", handoffs: [] }] }] };
  f.rawStore().saveWorkflow(f.key.chatId, saved);
  f.restart();
  const first = (await f.history()).workflow;
  assert.equal(first.status, "interrupted");
  assert.match(first.report, /已保存产物/);
  assert.deepEqual((await f.history()).workflow, first);
});

test("pause and resume preserves completed child output, and stale ownership cannot commit", async t => {
  let announce;
  let blocked = true;
  const running = new Promise(resolve => { announce = resolve; });
  const f = await fixture(t, async (phase, context, signal) => {
    if (phase === "PLAN") return JSON.stringify({ tasks: [diagnosis, design] });
    if (phase === "REVIEW") return accepted;
    if (phase === "REPORT") return report;
    if (context.task.id === "diagnose") return "先完成的诊断";
    assert.equal(context.handoffs[0].result, "先完成的诊断");
    if (!blocked) return "完成设计";
    announce();
    return delay(60000, "unreachable", { signal });
  });
  const { turn } = await f.workflow();
  await running;
  const oldOwner = f.rawStore().execution(f.key.chatId, turn).owner;
  await f.control("pause");
  const paused = await settle(f.history);
  assert.equal(paused.status, "paused");
  assert.deepEqual(paused.tasks.map(task => task.status), ["done", "waiting"]);
  blocked = false;
  await f.control("resume");
  const done = await settle(f.history);
  assert.equal(done.status, "completed");
  assert.equal(f.calls.filter(call => call.phase === "PLAN").length, 1);
  assert.equal(f.calls.filter(call => call.context.task?.id === "diagnose").length, 1);
  assert.equal(f.rawStore().checkpoint(f.key.chatId, { ...done, status: "failed" }, oldOwner, { kind: "bad" }), false);
  assert.equal((await f.history()).workflow.status, "completed");
  const events = await f.request({ ...f.key, type: "team_workflow_events", turn, after: 0 });
  assert.ok(events.some(event => event.kind === "paused"));
  const cursor = events.at(-2).seq;
  assert.deepEqual(await f.request({ ...f.key, type: "team_workflow_events", turn, after: cursor }), events.slice(-1));
});

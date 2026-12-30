import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { TeamService } from "./team-service.mjs";
import { researchOverview } from "./team-reports.mjs";

const models = [{ provider: "local-a", id: "fixture-a" }, { provider: "local-b", id: "fixture-b" }];
const quote = "分词词表、标准化参数和缺失值填充统计只能从训练集估计，并将同一变换作用于其他切分。";

test("terminal reports persist once, recover interrupted discussions, and preserve project and role scopes", async t => {
  const root = await mkdtemp(join(tmpdir(), "labpilot-reports-"));
  const knowledge = new KnowledgeStore(root);
  const calls = [];
  let hold;
  const options = { storage: root, knowledge, availableModels: async () => models, run: async request => {
    const system = request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1];
    const phase = /Phase: (\w+)/.exec(system)[1];
    const name = /Role: (.+)/.exec(system)[1];
    const role = researchPack.roles.find(item => item.name === name).id;
    const input = JSON.parse(request.message);
    calls.push({ phase, role, input, model: request.modelId });
    if (input.question.includes("挂起")) { hold(); await delay(1000, undefined, { signal: request.signal }); }
    if (phase === "TEAM_PRIVATE_EVIDENCE") {
      return JSON.stringify({ citationId: input.candidates.find(source => source.excerpt.includes(quote)).citationId, excerpt: quote });
    }
    if (phase === "TEAM_REPORT_FOLLOW_UP") return "只回应这一条汇报。";
    if (phase === "TEAM_ROLE_DELIVERABLE") {
      if (input.reportContext) return JSON.stringify(Object.fromEntries(Object.entries(caseDeliverables[role])
        .map(([key, text]) => [key, text.replace(/\[(?:W)?\d+\]/g, "").trim()])));
      if (input.question === "全部失败" || (input.question === "部分失败" && role === "diagnostics")) throw new Error("合成失败 RAW-ERROR-38");
      if (input.privateEvidence) return JSON.stringify({ ...caseDeliverables[role], gate: "公开回复来自证据 PUBLIC-EVIDENCE-REPLY-8" });
      if (input.question === "部分失败" && role === "papers") {
        return JSON.stringify({ ...caseDeliverables[role], gap: "合成测试字段 api_key: EXAMPLE-NON-SECRET" });
      }
      return JSON.stringify(caseDeliverables[role]);
    }
    if (phase === "TEAM_WORKFLOW_PLAN") {
      if (input.question === "流程可重试失败") throw new Error("合成规划失败");
      return JSON.stringify({ tasks: [{ id: "data", roleId: "splits", title: "检查切分", brief: "检查已有资料", dependsOn: [] }] });
    }
    if (phase === "TEAM_WORKFLOW_TASK") return "已核对分组 [1]";
    if (phase === "TEAM_WORKFLOW_REVIEW") return JSON.stringify(input.question === "流程部分"
      ? { decision: "return", taskId: "data", notes: ["分组记录不完整"] }
      : { decision: "accept", taskId: null, notes: ["核对通过"] });
    if (phase === "TEAM_WORKFLOW_REPORT") return JSON.stringify({ summary: "分组核对已经保存。[1]", openIssues: ["还缺独立复核记录。"] });
    assert.fail("Unexpected model call " + phase);
  } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(root, { recursive: true, force: true }); });
  const project = "/local-reports";
  const otherProject = "/elsewhere";
  const command = (input, scope = project) => service.command(scope, { scope, ...input });
  const { researchPack: pack } = await command({ type: "team_list" });
  const selection = pack.roles.map(role => ({ role: role.id, model: role.id === "diagnostics" ? models[1] : models[0] }));
  const install = scope => command({ type: "team_install_template", templateId: pack.id, models: selection }, scope);
  const { team, chat } = await install(project);
  const { chat: outside } = await install(otherProject);
  const dm = await command({ type: "team_new_chat", teamId: team.id, role: "splits" });
  const send = (box, args) => command({ teamId: box.teamId, chatId: box.id, ...args });
  const inbox = scope => command({ type: "team_reports_list" }, scope);
  const idle = async box => {
    for (let i = 0; i < 250; i++) {
      const result = await send(box, { type: "team_history" });
      if (!result.active) return result;
      await delay(10);
    }
    assert.fail("still running");
  };
  const run = async (box, args) => {
    const { turn } = await send(box, args);
    const history = await idle(box);
    return { turn, history, report: history.messages.find(row => row.turn === turn && row.kind === "report") };
  };
  const discuss = text => run(chat, { type: "team_discuss", text });
  await run(dm, { type: "team_prompt", text: "帮我找标准化参数的证据 PRIVATE-REQUEST-1" });
  await run(chat, { type: "team_follow_up", text: "标准化参数", recipientId: "splits" });
  assert.equal((await inbox()).unread, 0);
  const before = calls.length;
  const completed = await discuss("请全队核对标准化参数");
  assert.equal(calls.length - before, 7);
  assert.equal(completed.report.report.status, "completed");
  assert.equal(completed.report.name, "研究统筹");
  assert.doesNotMatch(JSON.stringify(completed.report), /PRIVATE-REQUEST-1|PUBLIC-EVIDENCE-REPLY-8|分词词表/);
  assert.match(completed.report.text, /结论.*冻结当前性能主张|结论.*证据不足/);
  assert.ok(completed.report.report.refs.length);
  for (const ref of completed.report.report.refs) {
    const original = completed.history.messages.find(row => row.id === ref.id);
    assert.equal(original.turn, completed.turn);
    assert.equal(original.evidenceContext, undefined);
  }
  assert.deepEqual(await inbox(otherProject), { unread: 0, entries: [] });
  assert.equal(service.store.historyPage(outside.id).messages.length, 0);
  await assert.rejects(command({ type: "team_report_open", messageId: completed.report.id }, otherProject), /当前项目/);

  service.store.close();
  service = new TeamService(options);
  assert.equal((await inbox()).unread, 1);
  const opened = await command({ type: "team_report_open", messageId: completed.report.id, withReview: true });
  assert.equal(opened.review.kind, "discussion");
  assert.match(opened.review.conclusion, /冻结当前性能主张/);
  assert.match(opened.review.nextStep, /优先|数据审查/);
  assert.equal(opened.review.team, team.name);
  assert.equal(opened.chat.id, chat.id);
  assert.equal(opened.messageId, completed.report.id);
  assert.equal((await inbox()).unread, 0);
  await command({ type: "team_report_open", messageId: completed.report.id });
  assert.equal((await inbox()).entries.length, 1);
  assert.match((await inbox()).entries[0].title, /冻结当前性能主张/);
  await assert.rejects(command({ type: "team_report_open", messageId: completed.report.id, withReview: true }, otherProject), /当前项目/);

  const partial = await discuss("部分失败");
  assert.equal(partial.report.report.status, "partial");
  assert.doesNotMatch(partial.report.text, /RAW-ERROR-38/);
  const failed = await discuss("全部失败");
  assert.equal(failed.report.report.status, "failed");
  assert.match(failed.report.text, /事实汇总/);

  const preview = (box, reportId) => send(box, { type: "team_report_action_preview", reportId });
  const reportAction = {
    type: "team_report_action", reportId: completed.report.id, action: "ask",
    text: "哪些核对步骤仍待补充？", sourceIds: [],
  };
  const beforePreview = calls.length;
  const prepared = await preview(chat, completed.report.id);
  assert.equal(prepared.status, "completed");
  assert.match(prepared.openIssue, /待验证|复现|测试集/);
  assert.equal((await preview(chat, failed.report.id)).status, "failed");
  const partialPreview = await preview(chat, partial.report.id);
  assert.doesNotMatch(JSON.stringify(partialPreview), /EXAMPLE-NON-SECRET/);
  await assert.rejects(preview(dm, completed.report.id), /当前群聊/);
  const otherGroup = await command({ type: "team_new_chat", teamId: team.id, role: "main" });
  await assert.rejects(preview(otherGroup, completed.report.id), /当前群聊/);
  const otherTeamGroup = await command({ type: "team_new_chat",
    teamId: (await command({ type: "team_save", teamId: null, config: { ...team, name: "合成另一队", libraryId: null } })).id, role: "main" });
  await assert.rejects(preview(otherTeamGroup, completed.report.id), /当前群聊/);
  await assert.rejects(command({ ...reportAction, teamId: outside.teamId, chatId: outside.id }, otherProject), /当前群聊/);
  await assert.rejects(send(chat, { ...reportAction, sourceIds: [partial.report.report.refs[0].id] }), /所选交付/);
  const unsafe = completed.history.messages.find(row => row.turn === completed.turn && row.evidenceContext);
  await assert.rejects(send(chat, { ...reportAction, sourceIds: [unsafe.id] }), /所选交付/);
  await assert.rejects(send(chat, { ...reportAction, webQuery: "合成网页" }), /只接收/);
  assert.equal(calls.length, beforePreview);

  const first = prepared.sources[0];
  const inquiry = await run(chat, { ...reportAction, sourceIds: [first.id] });
  const inquiryCalls = calls.slice(beforePreview);
  assert.deepEqual(inquiryCalls.map(({ phase, role }) => [phase, role]), [["TEAM_REPORT_FOLLOW_UP", "main"]]);
  assert.deepEqual(inquiryCalls[0].input, { question: reportAction.text,
    reportContext: { status: prepared.status, text: prepared.text, publicDeliverables: [first] } });
  assert.doesNotMatch(JSON.stringify(inquiryCalls), /PRIVATE-REQUEST-1|PUBLIC-EVIDENCE-REPLY-8|分词词表/);
  assert.equal(inquiry.report, undefined);

  const continuation = await run(chat, { ...reportAction, action: "continue", text: "请复核独立验证所需记录。" });
  const continuationCalls = calls.slice(beforePreview + 1);
  assert.equal(continuationCalls.length, 7);
  assert.equal(continuationCalls.at(-1).role, "main");
  for (const { phase, input } of continuationCalls) {
    assert.equal(phase, "TEAM_ROLE_DELIVERABLE");
    assert.deepEqual(input.reportContext, { status: prepared.status, text: prepared.text, publicDeliverables: [] });
    assert.deepEqual(input.sources, []);
    assert.doesNotMatch(JSON.stringify(input), /PRIVATE-REQUEST-1|PUBLIC-EVIDENCE-REPLY-8|分词词表|"history"|"privateEvidence"|"skillGuides"/);
  }
  assert.equal(continuation.report, undefined);
  service.store.close();
  service = new TeamService(options);
  assert.deepEqual(service.store.userMessage(chat.id, inquiry.turn).reportAction,
    { reportId: completed.report.id, action: "ask", sourceIds: [first.id] });
  assert.deepEqual(service.store.userMessage(chat.id, continuation.turn).reportAction,
    { reportId: completed.report.id, action: "continue", sourceIds: [] });
  const wait = new Promise(resolve => { hold = resolve; });
  const cancelling = await send(chat, { type: "team_discuss", text: "挂起待取消" });
  await wait;
  assert.ok(!(await inbox()).entries.some(row => row.turn === cancelling.turn));
  await send(chat, { type: "team_cancel" });
  const cancelled = (await idle(chat)).messages.find(row => row.turn === cancelling.turn && row.kind === "report");
  assert.equal(cancelled.report.status, "cancelled");
  const cancelledPreview = await preview(chat, cancelled.id);
  assert.equal(cancelledPreview.status, "cancelled");
  assert.match(cancelledPreview.openIssue, /已取消/);

  const lost = "39cf799d-58c5-4cea-9eff-40094122cd18";
  service.store.createDialogue(chat.id, { turn: lost, reportEligible: true, status: "running", expected: 7, completed: 0, version: 1 },
    "old-owner", { kind: "user", name: "你", text: "旧进程正在处理", mode: "discussion" });
  service.store.db.prepare("UPDATE team_dialogues SET pid=? WHERE turn=?").run(2147483647, lost);
  assert.equal((await inbox()).entries.filter(row => row.status === "interrupted").length, 1);
  assert.equal((await inbox()).entries.filter(row => row.status === "interrupted").length, 1);

  const workflow = text => run(chat, { type: "team_workflow", text, workerIds: ["splits"], reviewerId: "independent-review" });
  const work = await workflow("流程成功");
  assert.equal(work.report.report.kind, "workflow");
  assert.equal(work.report.report.status, "completed");
  assert.match(work.report.text, /分组核对已经保存/);
  assert.match(work.report.text, /最近一轮独立审查已通过/);
  assert.equal(work.history.workflow.reviews.at(-1)?.status, "accept");
  const summaryRef = work.report.report.refs[0];
  assert.equal(work.history.messages.find(row => row.id === summaryRef.id)?.turn, work.turn);
  assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REPORT").length, 1);
  const partialWorkflow = await workflow("流程部分");
  assert.equal(partialWorkflow.report.report.status, "partial");
  assert.equal(partialWorkflow.history.workflow.reviews.at(-1)?.status, "return");
  assert.match(partialWorkflow.report.text, /最近一轮独立审查已退回/);
  const pausing = new Promise(resolve => { hold = resolve; });
  const { turn: pausedTurn } = await send(chat, { type: "team_workflow", text: "流程挂起待暂停", workerIds: ["splits"], reviewerId: "independent-review" });
  await pausing;
  const running = (await send(chat, { type: "team_history" })).workflow;
  await send(chat, { type: "team_workflow_control", turn: pausedTurn, epoch: running.epoch, action: "pause" });
  const paused = await idle(chat);
  assert.equal(paused.workflow.status, "paused");
  assert.ok(!(await inbox()).entries.some(row => row.turn === pausedTurn));
  await assert.rejects(send(chat, reportAction), /现有任务/);
  assert.equal((await idle(chat)).workflow.status, "paused");
  await send(chat, { type: "team_workflow_control", turn: pausedTurn, epoch: paused.workflow.epoch, action: "cancel" });
  assert.equal((await inbox()).entries.find(row => row.turn === pausedTurn).status, "cancelled");

  const retryable = await workflow("流程可重试失败");
  assert.equal(retryable.history.workflow.resumable, true);
  assert.equal(retryable.report, undefined);
  await send(chat, { type: "team_workflow_control", turn: retryable.turn, epoch: retryable.history.workflow.epoch, action: "cancel" });
  const stopped = (await idle(chat)).messages.find(row => row.turn === retryable.turn && row.kind === "report");
  assert.equal(stopped.report.status, "cancelled");
  assert.match(stopped.text, /暂无已保存的独立审查结论/);
  assert.doesNotMatch(stopped.text, /独立审查已通过/);
  assert.deepEqual(new Set(calls.map(call => call.model)), new Set(["fixture-a", "fixture-b"]));
});

test("summaries keep complete short claims and never call conflicts verified", () => {
  const links = [{index: 0, available: true}, {index: 1, available: false}, {index: 2, available: true}];
  const outline = claims => researchOverview({handoff:{material:true},materialClaims:claims,issues:[]}, links);
  const row = {claim:"批次口径存在冲突。",assessment:"conflict",refs:[2,3]};
  const result = outline([row,{claim:"原文没有分组记录。",assessment:"insufficient",refs:[]}]);
  assert.deepEqual(result.lead,{text:row.claim,label:"来源冲突 · 待核对",sourceIndex:2});
  assert.equal(result.conflicts,1);
  assert.equal(result.conflictUnavailable,1);
  const counted = outline([row,{...row,assessment:"traceable",refs:[1],inspection:{check:{state:"fields_match",refs:[1]}}}]);
  assert.equal(counted.conflicts + counted.insufficient + counted.needsCheck,counted.total);
  assert.equal(result.insufficient,1);
  assert.equal(outline([{...row,claim:"很长的合成说明。".repeat(24)}]).lead,undefined);
  assert.match(outline([{...row,assessment:"traceable",refs:[2]}]).lead.label,/原文缺失或不可用/);
  assert.equal(researchOverview({issues:[]},[]),undefined);
});

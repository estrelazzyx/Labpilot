import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const scenario = process.env.LABPILOT_PEER_CASE ?? "resolved";
const unknown = scenario === "unknown";
const positive = scenario !== "invalid";
const citedWrong = scenario === "wrong-source";
const accepted = scenario === "resolved";
const question = "caseanchor 请核对 A 组一季度的准确率。";
const correct = { metric: "caseanchor", unit: "rate", scope: "A", window: "Q1", numerator: 72, denominator: 90, causal: false };
const wrong = { ...correct, numerator: 81 };
const record = ({ causal, ...fields }) => "@labpilot-metric " + JSON.stringify(fields);
const q2 = { ...wrong, window: "Q2" };
const q2Draft = { ...q2, numerator: 60 };
const lines = [record(correct), record({ ...wrong, scope: "B" }), record(q2)];
const calls = [];
let roles;
let replaceSource;
await runTeamBrowser({
  fixtureName: "material-peer-051", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    const role = /Role: ([^\n]+)/.exec(system)?.[1];
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.deepEqual(data.sources.map(source => source.excerpt), lines);
    assert.equal(data.question, question);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(body), /LOCAL-ONLY-051/);
    calls.push({ phase, role, ...(data.task && { task: data.task.id }) });
    if (phase === "TEAM_WORKFLOW_REPORT") return { claims: [{ claim: "A 组一季度为 90%。", assessment: "traceable",
      reason: "未核对的首稿。", refs: [1], inspection: { quotes: [], cautions: [], observation: wrong } }], openIssues: [] };
    if (phase === "TEAM_WORKFLOW_PLAN") {
      roles = data.eligible.slice(0, 3);
      assert.equal(roles.length, 3);
      const [b, c, a] = roles;
      return { tasks: [
        { id: "draft", roleId: b.id, title: "起草批次结果", brief: "计算 A 组一季度。", dependsOn: [] },
        { id: "scope", roleId: c.id, title: "核对范围", brief: "区分 A、B 两组。", dependsOn: [] },
        { id: "check", roleId: a.id, title: "复核交付", brief: "按原文核对草稿。", dependsOn: ["draft"] },
      ] };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "draft") {
      assert.equal(role, roles[0].name);
      return { result: "A 组一季度是 90%。", refs: [1, 3], observation: wrong, observations: [q2Draft], blocker: null };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "scope") {
      assert.equal(role, roles[1].name);
      return { result: "两个分组的统计应分开。", refs: [1, 2], observation: null, blocker: null };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "check") {
      assert.equal(role, roles[2].name);
      const [origin] = data.handoffs;
      assert.equal(origin.version, 1);
      assert.equal(origin.targetRoleId, roles[0].id);
      assert.equal(origin.observation.numerator, 81);
      const proposal = { targetRoleId: origin.targetRoleId, taskId: origin.taskId, dispatchId: origin.dispatchId, version: origin.version,
        question: "请核对 A 组一季度的分子。", requestedChange: "用第一条原文的分子和分母更新准确率。",
        ref: 1, quote: '"numerator":72', observation: correct };
      const second = { ...proposal, question: "请核对 A 组二季度的分子。", requestedChange: "依据二季度记录更正。",
        ref: 3, quote: '"numerator":81', observation: q2 };
      return { result: "核对了原始记录。@ 任意文字", refs: [1, 3], observation: null, blocker: null,
        mentions: positive ? [proposal, proposal, second]
          : scenario === "invalid" ? [{ ...proposal, version: 2 }, { ...proposal, targetRoleId: "unknown" }]
            : [] };
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") {
      assert.deepEqual(Object.keys(data).sort(), ["question", "sources"]);
      return { notes: [], observations: positive ? [{ ref: 1, quote: '"numerator":72', observation: correct }] : [] };
    }
    if (phase === "TEAM_WORKFLOW_COORDINATE") {
      assert.equal(calls.find(call => call.phase === "TEAM_WORKFLOW_PLAN").role, role);
      assert.equal(data.candidates.length, 2);
      assert.equal(data.candidates[0].sourceRoleId, roles[2].id);
      assert.equal(data.candidates[0].targetRoleId, roles[0].id);
      assert.equal(data.candidates[0].original.version, 1);
      return { pick: 1 };
    }
    if (phase === "TEAM_WORKFLOW_REVISE") {
      assert.equal(role, roles[0].name);
      assert.equal(data.draft.id, data.objection.replyTo);
      assert.equal(data.draft.observation.numerator, 81);
      assert.equal(data.objection.question, "请核对 A 组一季度的分子。");
      assert.match(data.objection.requestedChange, /第一条原文/);
      assert.equal(data.objection.ref, 1);
      assert.equal(data.findings, undefined);
      return data.lock ? { replyTo: data.objection.id,
        edits: [{ conclusionId: data.lock.conclusionId, observation: correct, refs: [citedWrong ? 2 : 1] }] }
        : { replyTo: data.objection.id, observation: correct, refs: [citedWrong ? 2 : 1], unresolved: [] };
    }
    if (phase === "TEAM_WORKFLOW_VERIFY_PEER") {
      assert.equal(role, roles[2].name);
      assert.equal(data.binding.reviewerId, roles[2].id);
      assert.equal(data.binding.issueId, data.issue.id);
      assert.equal(data.binding.v1Id, data.issue.replyTo);
      assert.equal(data.binding.v1Id, data.v1.id);
      assert.equal(data.binding.v2Id, data.v2.id);
      assert.notEqual(data.binding.v1Id, data.binding.v2Id);
      assert.deepEqual([data.v1.version, data.v2.version], [1, 2]);
      assert.equal(data.v1.observation.numerator, 81);
      assert.equal(data.v2.observation.numerator, 72);
      assert.deepEqual(data.v2.refs, [1]);
      if (unknown) return { fixtureDisconnect: true };
      if (scenario === "stale") replaceSource();
      return { binding: scenario === "wrong-role" ? { ...data.binding, reviewerId: roles[1].id } : data.binding,
        verdict: scenario === "unresolved" ? "unresolved" : "resolved",
        reason: scenario === "unresolved" ? "仍需确认统计口径。" : "已核对 A 组一季度原文。", refs: [1] };
    }
    if (phase === "TEAM_WORKFLOW_ADJUDICATE") {
      assert.equal(calls.find(call => call.phase === "TEAM_WORKFLOW_PLAN").role, role);
      assert.equal(data.exchange.original.version, 1);
      assert.equal(data.exchange.sourceRoleId, roles[2].id);
      assert.equal(data.exchange.revision.verified, !citedWrong);
      assert.deepEqual(data.peerIssues.map(issue => issue.status),
        [accepted ? "resolved" : scenario === "unresolved" ? "unresolved" : "unconfirmed", "pending"]);
      if (!citedWrong) assert.equal(data.exchange.revision.observation.numerator, 72);
      assert.equal(data.exchange.revision.replyTo, data.exchange.objection.id);
      return { corrections: [1], summary: "错误的 90%" };
    }
    assert.fail("Unexpected phase " + phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge, restartBridge }) {
    const ready = selector => () => has(selector);
    const dialog = ".material-research[open]";
    const board = ".team-workflow-board";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Group missing");
    const doc = seedKnowledge("点名核对样本.txt", ["LOCAL-ONLY-051", ...lines].join("\n"));
    replaceSource = () => seedKnowledge("点名核对样本.txt", ["LOCAL-ONLY-051", lines[1], lines[2]].join("\n"));
    await click(".team-material-start");
    const field = dialog + ' select[aria-label="项目资料"]';
    await until(ready(field), "No scoped documents");
    await select(field, doc.id);
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview missing");
    assert.equal(calls.length, 0);
    await click(dialog + " .handoff-primary");
    await until(async () => !await has(dialog), "Submission did not complete");
    if (!positive) {
      const paused = board + '[data-workflow-status="paused"]';
      await until(ready(paused), "Expected publication checkpoint");
      assert.equal(await has(".workflow-exchange"), false);
      assert.match(await read(".workflow-stage-summary"), /没有需要定向修订/);
      await click(paused + " .team-workflow-controls button.primary");
    }
    if (unknown || scenario === "stale") {
      const failed = board + '[data-workflow-status="failed"]';
      await until(ready(failed), "Unknown revision did not stop");
      if (unknown) assert.match(await read(failed), /结果未知/);
      await restartBridge();
      await cdp("Page.reload");
      await until(ready(".team-case, .team-conversation"), "Group did not restore");
      if (!await has(failed) && await has(".team-inspector-toggle")) await click(".team-inspector-toggle");
      await until(ready(failed), "Unknown revision did not survive restart");
      if (unknown) assert.match(await read(failed), /结果未知/);
      if (unknown) assert.equal(await has(failed + " .team-workflow-controls button.primary"), false);
      await click(".workflow-exchange summary");
      assert.match(await read(".workflow-exchange"), /第 2 版.*80%/);
      assert.equal(await has(".workflow-exchange [data-peer-status=unconfirmed]"), true);
      assert.equal(await has(".workflow-exchange [data-peer-status=pending]"), true);
      assert.equal(await evaluate("document.querySelectorAll('.team-message.team-report').length"), 0);
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REVISE").length, 1);
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_VERIFY_PEER").length, 1);
      console.log(JSON.stringify({ scenario, calls, reports: 0, recipientCalls: 2 }));
      return;
    }
    const result = board + '[data-workflow-status="partial"]';
    await until(ready(result + " .research-brief"), "Final result missing");
    const reportCount = () => evaluate("document.querySelectorAll('.team-message.team-report').length");
    await until(async () => await reportCount() === 1, "Expected one final report");
    if (positive) {
      const exchange = ".workflow-exchange";
      if (!citedWrong) {
        assert.match(await read(result + " .research-brief"), /80%.*72\/90/);
        assert.doesNotMatch(await read(result + " .research-brief"), /90%/);
      }
      assert.match(await read(".workflow-stage-summary"), /阶段总结.*已交付 3 项/);
      await click(exchange + " summary");
      assert.match(await read(exchange), /v1.*90%.*@.*第 2 版/);
      if (citedWrong) assert.doesNotMatch(await read(exchange), /请回验|已解决/);
      else assert.match(await read(exchange), /第 2 版.*80%.*请回验/);
      const expected = accepted ? "resolved" : scenario === "unresolved" ? "unresolved" : "unconfirmed";
      assert.equal(await has(exchange + " [data-peer-status=" + expected + "]"), true);
      assert.equal(await has(exchange + " [data-peer-status=pending]"), true);
      assert.match(await read(".team-report"), /问题 2.*待核实/);
      await click(result + " .compact-workflow-evidence button");
      await until(async () => await read(result + " .compact-workflow-evidence pre") === lines[0], "Incorrect source");
      if (accepted) await capture("01-回点名验收与总结");
      await restartBridge();
      await cdp("Page.reload");
      await until(async () => await reportCount() === 1, "Final report not unique after restart");
      assert.equal(await evaluate("document.querySelectorAll('.team-message.workflow-stage-summary').length"), 1);
    }
    assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REVISE").length, positive ? 1 : 0);
    for (const [role, count] of [[roles[0], positive ? 2 : 1], [roles[1], 1], [roles[2], positive && !citedWrong ? 2 : 1]]) {
      assert.equal(calls.filter(call => call.role === role.name).length, count);
    }
    assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_VERIFY_PEER").length, positive && !citedWrong ? 1 : 0);
    console.log(JSON.stringify({ scenario, calls, reports: 1, recipientCalls: positive ? 2 : 1 }));
  },
});

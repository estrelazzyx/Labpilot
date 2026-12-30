import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const scenario = process.env.LABPILOT_LOCK_CASE ?? "repair";
const rejects = scenario === "reject";
const conflict = scenario === "conflict";
const changedScope = scenario === "scope";
const control = scenario === "control";
const verdict = scenario === "verdict";
const custom = scenario === "custom";
const aggregate = scenario === "aggregate" || custom;
const beforeFix = process.env.LABPILOT_EXPECT_052 === "1";
const repair = !rejects && !conflict && !control && !verdict;
const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const question = "caseanchor 核对 A 组与 B 组一季度准确率。";
const correct = { metric: "caseanchor", unit: "rate", scope: "A", window: "Q1", numerator: 72, denominator: 90, causal: false };
const wrong = { ...correct, numerator: aggregate ? 63 : 81 };
const b = { ...correct, scope: "B", numerator: 81 };
const total = { ...correct, scope: custom ? "pilot_rollup" : "total", numerator: 144, denominator: 180 };
const draftA = repair ? wrong : correct;
const record = ({ causal, ...fields }) => "@labpilot-metric " + JSON.stringify(fields);
const limit = "来源只记录观察值，无法判断原因";
const limitationSource = "caseanchor 研究限制：这些表格只记录观测结果，未分析原因。";
const explanation = "缺乏因果证据。";
const falseCause = "模型声称因果已证实。";
const falseConflict = "模型声称冲突已排除。";
const disagreement = "caseanchor 第二份观察记录的定性描述与第一份不同。";
const declared = "@labpilot-dep " + JSON.stringify({ metric:total.metric, unit:total.unit, scope:total.scope, window:total.window, components:["A","B"] });
const lines = [record(correct), record(b), custom ? declared : limitationSource,
  ...(aggregate ? [record(total)] : verdict ? [disagreement] : conflict ? [record(wrong)] : [])];
let limitRef, extraRef;
const requests = [];
let roles;
let originalB;
let aRef, bRef;
const baseline = (row, ref) => ({ claim: row.scope + " 组一季度。", assessment: "traceable", reason: "待独立核对。", refs: [ref],
  inspection: { quotes: [], cautions: [], observation: row } });
await runTeamBrowser({
  fixtureName: "locked-repair-052", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    const role = /Role: ([^\n]+)/.exec(system)?.[1];
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    const actual = data.sources.map(source => source.excerpt);
    assert.deepEqual([...actual].sort(), [...lines].sort());
    aRef = actual.indexOf(lines[0]) + 1;
    bRef = actual.indexOf(lines[1]) + 1;
    limitRef = actual.indexOf(limitationSource) + 1;
    extraRef = lines[3] ? actual.indexOf(lines[3]) + 1 : 0;
    assert.equal(data.question, question);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(body), /LOCAL-ONLY-052/);
    requests.push({ phase, role });
    if (phase === "TEAM_WORKFLOW_REPORT") return { claims: [baseline(draftA, aRef), baseline(b, bRef),
      ...(custom ? [] : [{ claim: limit, assessment: "insufficient", reason: verdict ? falseCause : explanation, refs: [limitRef] }]),
      ...(aggregate ? [baseline(total, extraRef)] : verdict ? [{ claim: "两份定性记录的来源分歧。", assessment: "conflict",
        reason: falseConflict, refs: [limitRef, extraRef] }] : [])], openIssues: [] };
    if (phase === "TEAM_WORKFLOW_PLAN") {
      roles = data.eligible.slice(0, 3);
      assert.equal(roles.length, 3);
      return { tasks: [
        { id: "draft", roleId: roles[0].id, title: "交付两组准确率", brief: "分别核对两组。", dependsOn: [] },
        { id: "scope", roleId: roles[1].id, title: "核对范围", brief: "区分 A、B 两组。", dependsOn: [] },
        { id: "check", roleId: roles[2].id, title: "质疑 A 的数字", brief: "只复核 A。", dependsOn: ["draft"] },
      ] };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "draft") {
      return { result: aggregate ? "A 组 63/90，B 组 81/90，旧合计 144/180。" : "A 组 " + (repair ? "90%" : "80%") + "，B 组 90%。", refs: [aRef, bRef], observation: draftA, observations: aggregate ? [b, total] : [b], blocker: null };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "scope") {
      return { result: "A 和 B 需要分别核对。", refs: [aRef, bRef], observation: null, blocker: null };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "check") {
      const [origin] = data.handoffs;
      assert.equal(origin.conclusions.length, aggregate ? 3 : 2);
      originalB = origin.conclusions[1];
      assert.deepEqual(originalB.observation, b);
      return { result: "A 组数字存在异议。", refs: [aRef], observation: null, blocker: null, mentions: control || verdict ? [] : [{
        targetRoleId: origin.targetRoleId, taskId: origin.taskId, dispatchId: origin.dispatchId, version: origin.version,
        question: "请核对 A 组一季度。", requestedChange: repair ? "建议改为 80%。" : "我认为应该改为 90%。",
        ref: aRef, quote: '"numerator":72', observation: repair ? correct : wrong,
      }] };
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") {
      return { notes: [], observations: conflict ? [] : [{ ref: aRef, quote: '"numerator":72', observation: correct }] };
    }
    if (phase === "TEAM_WORKFLOW_COORDINATE") {
      assert.equal(data.candidates.length, 1);
      assert.equal(data.candidates[0].scope.window, "Q1");
      return { pick: 1 };
    }
    if (phase === "TEAM_WORKFLOW_REVISE") {
      assert.deepEqual(data.conclusions[1], originalB);
      assert.equal(data.lock.conclusionId, data.conclusions[0].id);
      return { replyTo: data.objection.id, edits: [
        { conclusionId: data.lock.conclusionId, observation: changedScope ? { ...correct, window: "Q2" } : correct, refs: [aRef] },
        { conclusionId: originalB.id, observation: { ...b, numerator: 27 }, refs: [aRef] },
      ], wholeReport: "覆盖 B 组为 30%" };
    }
    if (phase === "TEAM_WORKFLOW_VERIFY_PEER") {
      assert.equal(role, roles[2].name);
      assert.ok(data.binding.evidenceDigest);
      assert.equal(data.binding.conclusionId.length, 64);
      assert.equal(data.v2.observation.numerator, 72);
      return { binding: data.binding, verdict: "resolved", reason: "同口径原文支持这次修订。", refs: [aRef] };
    }
    if (phase === "TEAM_WORKFLOW_ADJUDICATE") {
      if (!changedScope) {
        const draft = data.findings.find(row => row.id === "draft");
        assert.ok(draft.result.includes("B · Q1 · 81/90 · [" + bRef + "]"));
        assert.equal(data.exchange.revision.ignoredEdits, 1);
        assert.equal(data.exchange.revision.observation.scope, "A");
        if (aggregate) {
          assert.equal(draft.result.includes("合计待核对"), !beforeFix);
          assert.equal(draft.result.includes("144/180"), beforeFix);
        }
      }
      return { corrections: [1, 2], summary: "试图改写 B 为 30%" };
    }
    assert.fail("Unexpected model phase " + phase);
  },
  async exercise({ cdp, evaluate, has, click, input, select, capture, until, seedKnowledge, restartBridge }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const dialog = ".material-research[open]";
    const board = ".team-workflow-board";
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Template entry missing");
    await click(".team-empty .team-template-open");
    await until(ready(".team-research-template button[type=submit]"), "Team template missing");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Group missing");
    const doc = seedKnowledge("固定口径核证.txt", ["LOCAL-ONLY-052", ...lines].join("\n"));
    await click(".team-material-start");
    const field = dialog + ' select[aria-label="项目资料"]';
    await until(ready(field), "No scoped documents");
    await select(field, doc.id);
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview missing");
    assert.equal(requests.length, 0);
    await click(dialog + " .handoff-primary");
    await until(async () => !await has(dialog), "Submission missing");
    if (!repair) {
      const paused = board + '[data-workflow-status="paused"]';
      await until(ready(paused), "Publication checkpoint missing");
      await click(paused + " .team-workflow-controls button.primary");
    }
    await until(ready(board + " .research-brief"), "Final result missing");
    const countReport = () => evaluate("document.querySelectorAll('.team-message.team-report').length");
    await until(async () => await countReport() === 1, "Expected one final report");
    const status = control || verdict ? "control" : rejects ? "rejected" : changedScope || conflict ? "unconfirmed" : "resolved";
    if (!control && !verdict) {
      await click(".workflow-exchange summary");
      assert.equal(await has(".workflow-exchange [data-peer-status=" + status + "]"), true);
      assert.match(await read(".team-message.team-report"), new RegExp(rejects ? "不采纳" : status === "unconfirmed" ? "无法确认" : "已解决"));
    }
    if (rejects) {
      assert.match(await read(".workflow-exchange"), /保留 72\/90/);
      await click(".workflow-exchange [data-peer-status=rejected] .workflow-evidence button");
      await until(async () => await read(".workflow-exchange .workflow-evidence pre") === lines[0], "Rejected issue's source was not the A record");
    }
    if (scenario === "repair" || aggregate) {
      assert.match(await read(board + " .research-brief"), /80%.*72\/90/);
      await click(board + " .workflow-full-analysis summary");
      assert.match(await read(board + " .workflow-full-analysis"), /B · Q1 · caseanchor · 90%（81\/90）/);
      assert.doesNotMatch(await read(board + " .workflow-full-analysis"), /30%|27\/90/);
      const retained = board + " .workflow-full-analysis .material-claims li:nth-child(2) .workflow-evidence";
      await click(retained + " button");
      await until(async () => await read(retained + " pre") === lines[1], "B's original reference changed");
    }
    const verify = async doCapture => {
      const analysis = board + " .workflow-full-analysis";
      if (!await has(analysis + "[open]")) await click(analysis + " summary");
      const details = await evaluate(`[...document.querySelectorAll(".workflow-full-analysis .material-claims li")].map(row => [row.querySelector("strong").textContent, row.dataset.assessment])`);
      const kept = !custom;
      const index = details.findIndex(row => row[0] === limit);
      assert.equal(index >= 0, kept);
      let sourceOpened = false;
      if (kept) {
        assert.equal(details[index][1], "insufficient");
        const ref = analysis + " .material-claims li:nth-child(" + (index + 1) + ") .workflow-evidence button";
        assert.equal(await has(ref), kept);
        if (kept) {
          await click(ref);
          await until(async () => await read(analysis + " .material-claims li:nth-child(" + (index + 1) + ") .workflow-evidence pre") === limitationSource, "Limitation should open the approved source");
          sourceOpened = true;
        }
      }
      if (doCapture) await capture("report-" + scenario);
      const field = board + ' textarea[aria-label="Markdown 报告正文"]';
      const markdown = await evaluate(`document.querySelector(${JSON.stringify(field)}).value`);
      const reportLine = "证据不足 · 模型判断，待核对 · " + limit + " [" + limitRef + "]";
      assert.equal(markdown.includes(reportLine), kept);
      const reasonPreserved = markdown.includes(explanation);
      assert.equal(reasonPreserved, beforeFix && kept && !verdict);
      if (verdict) {
        assert.equal(markdown.includes(falseCause), beforeFix);
        assert.equal(markdown.includes(falseConflict), beforeFix);
        if (!beforeFix) {
          assert.match(markdown, /缺少满足规则的审查反证/);
          assert.match(markdown, /定性来源分歧待人工核对/);
          await click(board + " .workflow-material-baseline summary");
          const original = await read(board + " .workflow-material-baseline");
          assert.match(original, /模型原判断，未核实/);
          assert.ok(original.includes(falseCause) && original.includes(falseConflict));
        }
      }
      if (aggregate) {
        const main = markdown.split("## 任务与交接")[0];
        assert.equal(main.includes("144/180"), beforeFix);
        assert.equal(main.includes("合计待核对"), !beforeFix);
        if (custom) assert.match(main, /合计待核对 · pilot_rollup/);
        assert.doesNotMatch(main, /153\/180|85%/);
        assert.match(markdown, /144\/180/);
      }
      assert.match(markdown, /81\/90/);
      assert.doesNotMatch(markdown, /27\/90|覆盖 B 组/);
      const download = await mkdtemp(join(tmpdir(), "labpilot-export-"));
      try {
        await cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: download });
        const exportCaption = board + ' textarea[aria-label="Markdown 报告正文"]';
        await evaluate(`document.querySelector(${JSON.stringify(exportCaption)}).closest("details").open = true`);
        await click(board + " details:has(textarea[aria-label='Markdown 报告正文']) .team-actions button:nth-child(2)");
        const exported = await until(() => readFile(join(download, "LabPilot-research-report.md"), "utf8").catch(() => ""), "Browser export missing");
        assert.equal(exported, markdown);
        if (captures && doCapture) await writeFile(join(captures, "export-" + scenario + ".md"), exported);
      } finally { await rm(download, { recursive: true, force: true }); }
      return { limitation: kept, reasonPreserved, sourceOpened, refs: limitRef, details };
    };
    const first = await verify(true);
    await restartBridge();
    await cdp("Page.reload");
    await until(async () => await countReport() === 1, "Report not unique after restart");
    await click(".team-message.team-report .team-report-links button");
    await until(ready(board + " .research-brief"), "Saved task board missing");
    const restored = await verify(false);
    assert.deepEqual(restored, first);
    assert.equal(requests.filter(row => row.phase === "TEAM_WORKFLOW_REVISE").length, repair ? 1 : 0);
    assert.equal(requests.filter(row => row.phase === "TEAM_WORKFLOW_VERIFY_PEER").length, scenario === "repair" || aggregate ? 1 : 0);
    console.log(JSON.stringify({ beforeFix, scenario, requests: requests.length, status, ...restored, persistedAfterRestart: true, markdownDownloadMatches: true }));
  },
});

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const question = "caseanchor 请核对通过数、延迟因果、冻结指标与部署费用。";
const sourceName = "混合事实核对.txt";
const sources = [
  "caseanchor 合成盲测：基础模型通过 12/20 项，改进模型通过 16/20 项。",
  "caseanchor 合成观察：启用设置的样本平均延迟更低，样本没有随机分配。",
  "caseanchor 合成汇编甲：同一编号批次的冻结指标为 86%。",
  "caseanchor 合成汇编乙：同一编号批次的冻结指标为 68%。",
];
const annotations = [
  { claim: "改进模型通过 16 项。", assessment: "traceable", lines: [0], reason: "盲测记录直接报告了通过数。" },
  { claim: "启用设置导致延迟降低。", assessment: "insufficient", lines: [1], reason: "观察记录仅表明关联，无法排除分组差异。" },
  { claim: "这一批次的冻结指标可确定为 86%。", assessment: "conflict", lines: [2, 3], reason: "同一批次的两个汇编给出不同的数值。" },
  { claim: "改进后部署费用降低一半。", assessment: "insufficient", lines: [], reason: "材料未给出任何部署成本数据。" },
];
const calls = [];
const report = data => ({ claims: annotations.map(({ lines, ...row }) => ({
  ...row, refs: lines.map(line => data.sources.findIndex(source => source.excerpt === sources[line]) + 1),
})), openIssues: [] });

await runTeamBrowser({
  fixtureName: "material-comparison", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    assert.ok(phase);
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.equal(data.question, question);
    assert.deepEqual([...data.sources.map(source => source.excerpt)].sort(), [...sources].sort());
    assert.doesNotMatch(JSON.stringify(body), /WITHHELD-038|OTHER-DOC-038|ORDINARY-DRAFT-038/);
    assert.equal(body.tools?.length ?? 0, 0);
    let result;
    if (phase === "TEAM_WORKFLOW_PLAN") result = { tasks: [{ id: "splits", roleId: "splits",
      title: "核对来历", brief: "核对来源关系与限制。", dependsOn: [] }] };
    if (phase === "TEAM_WORKFLOW_TASK") result = "随机化缺失，记录可能冲突。";
    if (phase === "TEAM_WORKFLOW_REVIEW") result = { notes: ["存在冲突与缺测结论。"], observations: [] };
    if (phase === "TEAM_WORKFLOW_REPORT") {
      assert.match(system, /traceable\|insufficient\|conflict/);
      result = report(data);
    }
    assert.ok(result);
    calls.push({ phase, model: body.model, sentBytes: Buffer.byteLength(JSON.stringify(body)),
      replyBytes: Buffer.byteLength(typeof result === "string" ? result : JSON.stringify(result)) });
    return result;
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge }) {
    const dialog = ".material-research[open]";
    const entry = ".material-research-entry button";
    const group = ".team-workflow-board";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const ready = selector => () => has(selector);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    const doc = seedKnowledge(sourceName, ["WITHHELD-038", ...sources].join("\n"));
    seedKnowledge("其他资料.txt", "caseanchor OTHER-DOC-038 这份材料匹配相同关键词。\n未选此文。");

    const openPreview = async mode => {
      await click(".desktop-spaces button:first-child");
      await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
      await input(".composer textarea", "ORDINARY-DRAFT-038");
      await click(entry);
      const field = dialog + ' select[aria-label="项目资料"]';
      await until(ready(field), "Options missing");
      await select(field, doc.id);
      const modeSelector = dialog + ' select[aria-label="研究方式"]';
      assert.equal(await evaluate("document.querySelector(" + JSON.stringify(modeSelector) + ").value"), "single");
      if (mode === "team") await select(modeSelector, mode);
      await input(dialog + " textarea", question);
      await click(dialog + " .handoff-primary");
      await until(ready(dialog + " pre"), "Preview not returned");
      const shown = await evaluate("Array.from(document.querySelectorAll('.material-research pre'), item => item.textContent)");
      assert.deepEqual([...shown].sort(), [...sources].sort());
      return shown;
    };
    const metrics = [];
    for (const mode of ["single", "team"]) {
      const startCalls = calls.length;
      const reportCount = () => evaluate("document.querySelectorAll('.team-message.team-report').length");
      const beforeReports = await reportCount();
      const shown = await openPreview(mode);
      assert.equal(calls.length, startCalls);
      assert.match(await read(dialog), /研究统筹 · local-a \/ fixture-a/);
      if (mode === "single") assert.doesNotMatch(await read(dialog), /local-b|独立审查/);
      else assert.match(await read(dialog), /数据审查 · local-b \/ fixture-b/);
      await capture(mode === "single" ? "01-单模型发送确认" : "03-团队发送确认");
      const started = performance.now();
      await click(dialog + " .handoff-primary");
      const finished = group + '[data-workflow-status="completed"][data-material-mode="' + mode + '"]';
      const claims = finished + " .material-claims li";
      await until(ready(finished + " .workflow-full-analysis summary"), "Structured report did not complete");
      await click(finished + " .workflow-full-analysis summary");
      await until(ready(claims), "Full analysis did not open");
      assert.equal(await has(finished + " .workflow-execution-details[open]"), false);
      assert.equal(await has(finished + " .material-workflow-result"), true);
      const wallMs = Math.round(performance.now() - started);
      const observed = await evaluate("Array.from(document.querySelectorAll('.team-workflow-board .workflow-full-analysis .material-claims li'), item => [item.dataset.assessment, item.querySelector('strong').textContent, ([...item.querySelectorAll('.workflow-evidence-name')].map(link => link.textContent.split(' ')[0]).sort().join(' ') || item.lastElementChild.textContent)])");
      assert.equal(observed.length, 4);
      for (const [i, row] of observed.entries()) {
        const item = annotations[i];
        const refs = item.lines.map(line => "[" + (shown.indexOf(sources[line]) + 1) + "]").sort().join(" ");
        assert.deepEqual(row, [mode === "team" && item.assessment === "traceable" ? "insufficient" : item.assessment, item.claim, refs || "未引用原文"]);
      }
      // A newly persisted report must appear in addition to any earlier run's report.
      await until(async () => await reportCount() === beforeReports + 1, "Proactive workflow report did not appear");
      const reportId = await evaluate("[...document.querySelectorAll('.team-message.team-report')].at(-1).id");
      const report = "#" + reportId;
      assert.match(await read(report), mode === "single" ? /单模型路径未发起独立审查/ : /已完成独立原文核对/);
      if (mode === "single") assert.doesNotMatch(await read(report), /已完成规定步骤和独立审查|独立审查已通过/);
      assert.match(await read(report + " .team-report-links"), /原工作流总结/);
      const refs = finished + " .compact-workflow-evidence";
      await until(ready(refs + " button"), "Approved sources did not appear");
      await click(refs + " button");
      await until(async () => await read(refs + " pre") === sources[0], "Original reference did not open");
      await capture(mode === "single" ? "02-单模型逐条核对" : "04-团队逐条核对");
      await click(report + " .team-report-workbench-link");
      const reportDetail = ".report-workbench[open] .report-detail";
      await until(ready(reportDetail + " .report-result"), "Result-first report did not open");
      assert.equal(await evaluate(`(() => {
        const root = document.querySelector(${JSON.stringify(reportDetail)});
        const headings = [...root.querySelectorAll(".report-first-read > .report-result, .report-first-read > .workflow-evidence, .report-first-read > .research-checks")];
        return headings.map(item => item.className).join(" ");
      })()`), "report-result workflow-evidence compact-workflow-evidence research-checks");
      await click(reportDetail + " .workflow-evidence button");
      await until(async () => await read(reportDetail + " .workflow-evidence pre") === sources[0], "Report citation did not open its versioned original");
      await capture(mode === "single" ? "05-单模型主动汇报" : "06-团队主动汇报");
      await click('.report-workbench[open] [aria-label="关闭汇报工作台"]');
      const attempt = calls.slice(startCalls);
      assert.equal(attempt.length, mode === "single" ? 1 : 4);
      if (mode === "team") assert.equal(attempt.find(call => call.phase === "TEAM_WORKFLOW_TASK").model, "fixture-b");
      metrics.push({ mode, wallMs, passed: observed.length, requests: attempt.length,
        requestBytes: attempt.reduce((n, item) => n + item.sentBytes, 0),
        responseTextBytes: attempt.reduce((n, item) => n + item.replyBytes, 0), tokens: null, cost: null });
    }

    await openPreview("single");
    seedKnowledge(sourceName, ["WITHHELD-038", ...sources.map(line => line + " 新版本")].join("\n"));
    await click(dialog + " .handoff-primary");
    await until(async () => (await read(dialog))?.includes("失去访问权限"), "Stale confirmation was not rejected");
    assert.equal(calls.length, 5);
    await click(dialog + ' [aria-label="关闭资料研究"]');
    await click(".desktop-spaces button:nth-child(2)");
    await until(ready(group + " .material-claims li[data-assessment='unavailable']"), "Revoked original evidence still appeared available");
    assert.equal(await has(group + " .workflow-evidence pre"), false);
    console.log(JSON.stringify({ fixture: "mixed-evidence-v1", transport: "scripted loopback mock", metrics,
      noCallsBeforeConfirmation: true, staleConfirmationCalls: 0, originalVersionUnavailable: true }));
  },
});

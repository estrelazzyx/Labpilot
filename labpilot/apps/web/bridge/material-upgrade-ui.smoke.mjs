import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const baselineWeb = process.env.LABPILOT_BASELINE_WEB;
const baselineVersion = process.env.LABPILOT_BASELINE_VERSION ?? "0.38-rebuilt";
assert.ok(baselineWeb, "Set LABPILOT_BASELINE_WEB to the built baseline web directory");
const source = "cohortanchor 合成原文：按参与者分配独立验证集。LEGACY-SOURCE-V1";
const question = "cohortanchor 如何分配验证集？";
const calls = [];
let release;
const uncommitted = new Promise(resolve => { release = resolve; });

await runTeamBrowser({
  fixtureName: "material-upgrade", baselineWeb,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    assert.ok(phase);
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.equal(data.question, question);
    assert.deepEqual(data.sources.map(row => row.excerpt), [source]);
    const step = data.task?.id;
    calls.push([phase, step ?? "", body.model]);
    assert.equal(body.model, step === "splits" ? "fixture-b" : "fixture-a");
    if (phase === "TEAM_WORKFLOW_PLAN") return { tasks: [
      { id: "papers", roleId: "papers", title: "找出处", brief: "核对原文。", dependsOn: [] },
      { id: "splits", roleId: "splits", title: "核对分组", brief: "核对重叠。", dependsOn: ["papers"] },
    ] };
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (step === "splits" && calls.filter(call => call[1] === step).length === 1) await uncommitted;
      return "按参与者分配 [1]。";
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["按原文复核 [1]。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") {
      assert.doesNotMatch(system, /@labpilot-metric/, "Resume must keep the old report contract");
      if (baselineVersion === "0.38-rebuilt") return { claims: [
        { claim: "按参与者分配。", assessment: "traceable", refs: [1], reason: "资料记录了分配方式。" },
      ], openIssues: [] };
      return { summary: "按参与者分配 [1]。", openIssues: [] };
    }
    assert.fail(phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, until, seedKnowledge, restartBridge }) {
    const dialog = ".material-research[open]";
    const entry = ".material-research-entry button";
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const board = ".team-workflow-board";
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    const doc = seedKnowledge("冻结原文.txt", "本行与问题无关。\n" + source);
    await click(".desktop-spaces button:first-child");
    await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
    await click(entry);
    const field = dialog + ' select[aria-label="项目资料"]';
    await until(ready(field), "Options missing");
    const mode = dialog + ' [aria-label="研究方式"]';
    assert.equal(await has(mode), baselineVersion === "0.38-rebuilt", "Initial app did not match the requested baseline");
    await select(field, doc.id);
    if (baselineVersion === "0.38-rebuilt") await select(mode, "team");
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview missing");
    assert.equal(await read(dialog + " pre"), source);
    await click(dialog + " .handoff-primary");
    await until(() => calls.some(call => call[1] === "splits"), "Legacy working step never started");
    try { await restartBridge("upgrade"); } finally { release(); }
    const openAttention = async () => {
      await cdp("Page.reload");
      const runs = 'button[aria-label="运行中心"]';
      await until(ready(runs + ":not(:disabled)"), "Run Center missing");
      await click(runs);
      await until(async () => (await read(".desktop-run-list"))?.includes("暂无正在运行"), "Running index did not settle");
      await click('.desktop-runs nav[aria-label="筛选运行"] button:nth-child(2)');
      await until(ready(".desktop-run-list li button"), "Interrupted run missing");
      await click(".desktop-run-list li button");
      await until(ready('.run-progress-state[data-state="interrupted"]'), "Interrupted state missing");
      assert.match(await read(".run-progress-state"), /已交付 1\/2/);
      assert.match(await read(".run-progress"), /数据审查 · local-b \/ fixture-b · 手动/);
    };
    await openAttention();
    await click(".run-open-origin");
    const resume = board + '[data-workflow-status="interrupted"] .team-workflow-controls button.primary';
    await until(ready(resume), "Original resume control missing");
    const originalTurn = await evaluate("document.querySelector('.team-workflow-board').dataset.workflowTurn");
    assert.match(originalTurn, /^[0-9a-f-]+$/);
    await click(resume);
    await until(ready(board + '[data-workflow-status="completed"][data-workflow-turn="' + originalTurn + '"]'), "Upgrade run did not complete");
    assert.match(await read(board + " .material-workflow-result"), /待核对/);
    const refs = board + " .workflow-evidence";
    await click(refs + " button");
    await until(async () => await read(refs + " pre") === source, "Versioned original did not open");
    assert.deepEqual(calls, [
      ["TEAM_WORKFLOW_PLAN", "", "fixture-a"], ["TEAM_WORKFLOW_TASK", "papers", "fixture-a"],
      ["TEAM_WORKFLOW_TASK", "splits", "fixture-b"], ["TEAM_WORKFLOW_TASK", "splits", "fixture-b"],
      ["TEAM_WORKFLOW_REVIEW", "", "fixture-a"], ["TEAM_WORKFLOW_REPORT", "", "fixture-a"],
    ]);
    await restartBridge("restore");
    await openAttention();
    assert.equal(calls.length, 6, "Rollback read started a model request");
    console.log(JSON.stringify({ old: baselineVersion, candidate: "0.39-rebuilt", durableOldRunContinued: true,
      originalVersionRetained: true, restoredPreUpgradeCopy: true, oldSnapshotDone: 1, replayCallsAfterRollback: 0, calls }));
  },
});

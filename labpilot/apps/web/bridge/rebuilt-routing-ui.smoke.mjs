import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";
import { benchmarkCases } from "./material-benchmark/benchmark.mjs";
import { researchPack } from "./research-pack.mjs";

const excerpt = "cohortanchor 采用独立参与者分组，避免训练和验证集重叠。SOURCE-ONLY-037";
const question = "cohortanchor 如何避免验证集重叠？";
const quoteIdeal = [[2, null, 3], [null, 2, 3], [null, 2, 3], [1, 2, null]];
const auditIdeal = [["overlap"], ["missing_seed", "metric_mismatch"], [], ["overlap", "metric_mismatch"]];
const calls = [];
let invalid = false;
let releaseFirstSplit;
const firstSplit = new Promise(resolve => { releaseFirstSplit = resolve; });

await runTeamBrowser({
  fixtureName: "rebuilt-routing",
  captures: process.env.LABPILOT_REBUILT_CAPTURES,
  async onModel(body) {
    if (body.stream === false) {
      const suite = body.messages[0].content.includes("支持") ? "citations" : "audit";
      const index = benchmarkCases(suite).samples.findIndex(item => JSON.stringify(item.messages) === JSON.stringify(body.messages));
      assert.ok(index >= 0);
      calls.push({ phase: "benchmark", suite, model: body.model });
      return suite === "citations" ? { sources: body.model === "fixture-a" ? quoteIdeal[index] : [1, 1, 1] }
        : { issues: body.model === "fixture-b" ? auditIdeal[index] : [] };
    }
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_\w+)/.exec(system)?.[1];
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    const role = researchPack.roles.find(item => system.includes("Role: " + item.name + "\n"));
    calls.push({ phase, model: body.model, role: role?.id });
    if (phase === "TEAM_MATERIAL_REQUIREMENTS") {
      assert.equal(body.model, "fixture-a");
      assert.doesNotMatch(JSON.stringify(body.messages), /SOURCE-ONLY|cohortanchor|fixture-a|fixture-b|local-a|local-b|fixture-only/);
      assert.deepEqual(data.roles.map(row => row.capability), ["citations", "audit"]);
      return data.roles.map(row => ({ role: row.role, capability: row.capability, context: "standard", tools: [], ...(invalid ? { provider: "fake" } : {}) }));
    }
    assert.equal(body.model, ["splits", "independent-review"].includes(role?.id) ? "fixture-b" : "fixture-a");
    assert.equal(data.question, question);
    assert.deepEqual(data.sources.map(item => item.excerpt), [excerpt]);
    assert.doesNotMatch(JSON.stringify(body), /OTHER-LINE-037|OTHER-DOC-037|ORDINARY-DRAFT-037/);
    if (phase === "TEAM_WORKFLOW_PLAN") return { tasks: [
      { id: "papers", roleId: "papers", title: "找出处", brief: "核对原文。", dependsOn: [] },
      { id: "splits", roleId: "splits", title: "核对分组", brief: "核对重叠。", dependsOn: ["papers"] },
    ] };
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (role?.id === "splits" && calls.filter(row => row.role === "splits").length === 1) await firstSplit;
      return "独立参与者分组 [1]。";
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["原文支持 [1]。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") return { claims: [{ claim: "按参与者分组", assessment: "traceable", refs: [1], reason: "原文描述分组策略。" }], openIssues: [] };
    assert.fail(phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge, restartBridge }) {
    const dialog = ".material-research[open]";
    const entry = ".material-research-entry button";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const ready = selector => () => has(selector);
    const aria = name => "[aria-label=" + JSON.stringify(name) + "]";
    const desktop = ".desktop-spaces button:first-child";
    const openSettings = async () => {
      await until(() => evaluate(`(() => {
        const button = document.querySelector('[aria-label="查看本轮模型就绪"]:not(:disabled)');
        return Boolean(button?.getClientRects().length);
      })()`), "Visible team model check missing");
      await click(aria("查看本轮模型就绪"));
      await click(".team-model-dialog footer button:nth-child(2)");
      await until(ready(".material-benchmark-settings"), "Model settings missing");
      await click(".material-benchmark-settings > summary");
    };
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready(aria("独立审查模板模型")), "Template missing");
    await select(aria("独立审查模板模型"), JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    const doc = seedKnowledge("独立验证说明.txt", "OTHER-LINE-037\n" + excerpt);
    seedKnowledge("其他命中文档.txt", "cohortanchor OTHER-DOC-037");
    await openSettings();
    await click(aria("论文证据 按能力分配"));
    await click(aria("数据审查 按能力分配"));
    await click(aria("允许候选 local-a / fixture-a"));
    await click(aria("允许候选 local-b / fixture-b"));
    await click(".team-editor-grid ~ footer button.primary");
    await until(ready(".team-case"), "Saved team did not return to chat");
    const openPreview = async (switchSpace = true) => {
      if (switchSpace) await click(desktop);
      await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
      await click(entry);
      const selectMaterial = dialog + " select" + aria("项目资料");
      await until(ready(selectMaterial), "Options missing");
      await select(selectMaterial, doc.id);
      await select(dialog + ' select[aria-label="研究方式"]', "team");
      await input(dialog + " textarea", question);
      await click(dialog + " .handoff-primary");
      await until(ready(dialog + " pre"), "Preview missing");
      assert.equal(await read(dialog + " pre"), excerpt);
    };
    await openPreview();
    assert.equal(calls.length, 0);
    invalid = true;
    await click(dialog + " .handoff-primary");
    await until(async () => (await read(dialog))?.includes("未返回合法"), "Invalid planner response accepted");
    assert.equal(calls.length, 1);
    invalid = false;
    await click(dialog + " " + aria("关闭资料研究"));
    await openPreview(false);
    await click(dialog + " .handoff-primary");
    await until(async () => (await read(dialog))?.includes("没有符合硬门槛"), "Missing evidence did not block");
    assert.equal(calls.length, 2);
    assert.equal(await evaluate("document.querySelector('.material-research .handoff-primary').disabled"), true);
    await click(dialog + " " + aria("关闭资料研究"));
    await click(".desktop-spaces button:nth-child(2)");
    await openSettings();
    for (const key of ["local-a / fixture-a", "local-b / fixture-b"]) {
      const selector = aria("运行合成测评 " + key);
      await click(selector);
      await until(ready(selector + ":not(:disabled)"), "Benchmark did not finish");
    }
    await until(async () => (await read(".material-benchmark-settings"))?.includes("100 分 · 4/4 样本有效"), "Benchmark settings did not show scores");
    assert.equal(calls.filter(row => row.phase === "benchmark").length, 16);
    await capture("03-合成能力测评");
    await openPreview();
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " .material-routing details"), "Score explanation missing");
    await click(dialog + " .material-routing summary");
    const preview = await read(dialog);
    assert.match(preview, /论文证据 · local-a \/ fixture-a · 按能力评分/);
    assert.match(preview, /数据审查 · local-b \/ fixture-b · 按能力评分/);
    assert.match(preview, /独立审查 · local-b \/ fixture-b · 手动/);
    assert.equal(calls.filter(row => row.phase.startsWith("TEAM_WORKFLOW")).length, 0);
    await capture("04-能力评分与发送确认");
    await click(dialog + " .handoff-primary");
    await until(() => calls.some(row => row.role === "splits"), "Second task did not begin");
    try { await until(ready(".team-workflow-board"), "After submit, original task was not visible"); }
    catch (error) {
      console.log(await evaluate("document.body.innerText.slice(0, 2300)"));
      releaseFirstSplit();
      throw error;
    }
    const turn = await evaluate("document.querySelector('.team-workflow-board').dataset.workflowTurn");
    const origin = await evaluate("performance.timeOrigin");
    try { await restartBridge(); } finally { releaseFirstSplit(); }
    await cdp("Page.reload");
    await until(() => evaluate("performance.timeOrigin !== " + origin), "A fresh page did not load");
    const runs = aria("运行中心");
    await until(ready("button" + runs + ":not(:disabled)"), "Run Center missing after reconnect");
    await click("button" + runs);
    await until(async () => (await read(".desktop-run-list"))?.includes("暂无正在运行"), "Running index did not settle");
    await click('.desktop-runs nav[aria-label="筛选运行"] button:nth-child(2)');
    await until(ready(".desktop-run-list li button"), "Interrupted run missing in attention list");
    await click(".desktop-run-list li button");
    await until(ready('.run-progress-state[data-state="interrupted"]'), "Interrupted state missing");
    assert.match(await read(".run-progress-state"), /已交付 1\/2/);
    assert.match(await read(".run-progress .material-routing"), /数据审查 · local-b \/ fixture-b/);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 568, deviceScaleFactor: 1, mobile: false });
    await capture("05-窄窗中断与已提交交付");
    await click(".run-open-origin");
    const original = '.team-workflow-board[data-workflow-turn="' + turn + '"]';
    const interrupted = original + '[data-workflow-status="interrupted"]';
    await until(ready(interrupted + " .team-workflow-controls"), "The interrupted task did not reopen");
    // The second provider may have received the excerpt. It must not be sent again.
    assert.match(await read(interrupted), /请求可能已发送，结果未知/);
    assert.equal(await has(interrupted + " .team-workflow-controls button.primary"), false);
    await click(interrupted + " .workflow-evidence button");
    await until(async () => await read(interrupted + " .workflow-evidence pre") === excerpt, "Versioned reference did not open");
    await capture("06-中断任务与已授权原文");
    const cancel = interrupted + " .team-workflow-controls button";
    assert.equal(await read(cancel), "取消工作流");
    await click(cancel);
    await until(ready(original + '[data-workflow-status="cancelled"]'), "Interrupted run was not cancelled");
    assert.deepEqual(calls.filter(row => row.phase.startsWith("TEAM_WORKFLOW")).map(row => [row.phase, row.role, row.model]), [
      ["TEAM_WORKFLOW_REPORT", "main", "fixture-a"], ["TEAM_WORKFLOW_PLAN", "main", "fixture-a"],
      ["TEAM_WORKFLOW_TASK", "papers", "fixture-a"], ["TEAM_WORKFLOW_TASK", "splits", "fixture-b"],
    ]);
    assert.equal(calls.filter(row => row.phase === "TEAM_MATERIAL_REQUIREMENTS").length, 3);
    console.log(JSON.stringify({ calls, zeroExecutionCallsBeforeConfirm: true, originalCitation: true, committedTasks: 1, noReplay: true }));
  },
});

import assert from "node:assert/strict";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const baseline = process.env.LABPILOT_RUN_BASELINE === "1";
const calls = [];
let releaseHeld;
const held = new Promise(resolve => { releaseHeld = resolve; });

await runTeamBrowser({
  fixtureName: baseline ? "run-baseline" : "run-progress",
  captures: process.env.LABPILOT_RUN_CAPTURES,
  appDist: process.env.LABPILOT_RUN_BASELINE_DIST,
  observeSockets: !baseline,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system").content;
    const phase = /Phase: (\w+)/.exec(system)?.[1];
    const name = /Role: ([^\n]+)/.exec(system)?.[1];
    const role = researchPack.roles.find(member => member.name === name);
    const content = body.messages.find(item => item.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.equal(body.model, role?.id === "splits" ? "fixture-b" : "fixture-a");
    calls.push({ phase, role: role?.id, task: input.task?.id, handoffs: input.handoffs?.map(item => item.id) });
    if (phase === "TEAM_WORKFLOW_PLAN") return { tasks: [
      { id: "papers", roleId: "papers", title: "整理论文主张", brief: "列出可以复核的论文主张", dependsOn: [] },
      { id: "split", roleId: "splits", title: "复核参与者分组", brief: "根据论文主张核对各切分是否独立", dependsOn: ["papers"] },
      { id: "evaluation", roleId: "evaluation", title: "校对独立验证", brief: "以已经复核的分组为前提", dependsOn: ["split"] },
    ] };
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (input.task.id === "papers") return "论文交付：验证集需要按参与者分组。";
      if (input.task.id === "split") {
        if (calls.filter(call => call.task === "split").length === 1) {
          await held;
          return "无效输出".repeat(1501);
        }
        return "分组交付：复核了分组与留出集的边界。";
      }
      if (input.task.id === "evaluation") return "验证交付：独立留出和指标定义都已记录。";
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["分组与验证结论可复核。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") return { summary: "三个分析任务的交付已保存。", openIssues: [] };
    assert.fail("Unexpected model call " + phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const waitText = (selector, pattern, label) => until(async () => pattern.test(await read(selector)), label);
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const trigger = ".desktop-run-trigger";
    const groupDraft = ".team-draft textarea";
    const ordinaryDraft = '.composer textarea';
    const progress = ".run-progress";
    const openRun = ".desktop-run-list li button";
    const paper = progress + ' [data-task-id="papers"]';
    const split = progress + ' [data-task-id="split"]';
    const evaluation = progress + ' [data-task-id="evaluation"]';
    const openCenter = async () => {
      await until(ready(trigger + ":not(:disabled)"), "Run Center entry is unavailable");
      await click(trigger);
      await until(ready(openRun), "Run index did not show the workflow");
    };
    try {
      await size(1280, 820);
      await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
      await click(".team-empty .team-template-open");
      await until(ready('[aria-label="数据审查模板模型"]'), "Team template did not open");
      await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
      await click(".team-research-template button[type=submit]");
      await until(ready(".team-case"), "New group did not open");
      await select(".team-recipient select", "workflow");
      await input(groupDraft, "请让三位角色依次核对论文、分组和验证结果。");
      await click(".team-compose button.primary");
      await until(() => calls.some(call => call.task === "split"), "Second role did not start");
      await input(groupDraft, "群聊草稿保持不变");
      await openCenter();
      await waitText(".desktop-run-list", /1\/3/, "Running index did not record the saved deliverable");
      if (baseline) {
        assert.equal(await has(progress), false);
        assert.doesNotMatch(await read(".desktop-run-list"), /整理论文主张|校对独立验证/);
        await capture("00-baseline-024");
        await click(openRun);
        await until(ready(".team-conversation"), "Old Run Center did not return to the group");
        assert.equal(await has(".team-workflow-board"), false);
        console.log(JSON.stringify({ baseline: "0.24", aggregatesOnly: true, opensConversationWithoutTaskBoard: true, calls: calls.length }));
        return;
      }

      await until(() => evaluate(`(() => {
        const row = document.querySelector(".desktop-run-list li button");
        const time = row?.querySelector("time");
        const meter = row?.querySelector("progress");
        return Number.isFinite(Date.parse(time?.dateTime)) && time.offsetWidth > 0 &&
          meter?.value === 1 && meter.max === 3 && row.scrollWidth <= row.clientWidth + 1;
      })()`), "Running row did not show timestamp and saved progress");
      await capture("00-running-index");
      await click(openRun);
      await waitText(split, /数据审查.*执行中/, "Current role not shown");
      await waitText(evaluation, /等待交接.*等待复核参与者分组/, "Waiting dependency not shown");
      assert.equal(calls.length, 3);
      await click(paper + " summary");
      await waitText(paper, /论文交付：验证集需要按参与者分组/, "Completed deliverable was not available");
      await capture("01-running-dependency");

      const opens = await evaluate("window.__labpilotTestSockets.opens");
      await evaluate("window.__labpilotTestSockets.disconnect()");
      await until(async () => await evaluate("window.__labpilotTestSockets.opens") > opens, "Bridge socket did not reconnect");
      await waitText(split, /执行中/, "Running detail was lost after reconnection");
      assert.equal(calls.length, 3);

      const origin = await evaluate("performance.timeOrigin");
      await cdp("Page.reload");
      await until(() => evaluate("performance.timeOrigin !== " + origin +
        " && !!document.querySelector('.desktop-run-trigger:not(:disabled)')"), "Run Center entry did not restore after refresh");
      await openCenter();
      await click(openRun);
      await waitText(evaluation, /等待复核参与者分组/, "Dependency did not survive refresh");
      assert.equal(calls.length, 3);

      releaseHeld();
      await waitText(progress + " .run-progress-state", /失败/, "Failure did not appear while detail stayed open");
      await waitText(split, /失败.*任务产物为空或超过 6000 字符/, "Failed role and reason not shown");
      await waitText(evaluation, /依赖受阻.*缺少前序交付：复核参与者分组/, "Blocked downstream reason not shown");
      assert.equal(calls.length, 3);
      await capture("02-failed-blocked");
      await click(".desktop-runs > header button");
      assert.equal(await value(groupDraft), "群聊草稿保持不变");
      const triggerX = () => evaluate('document.querySelector(".desktop-run-trigger").getBoundingClientRect().right');
      await until(ready(".team-report-trigger"), "Team reports did not load");
      const teamPosition = await triggerX();

      await click('.desktop-spaces button:first-child');
      await until(ready(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary chat did not open");
      await input(ordinaryDraft, "普通对话草稿保持不变");
      assert.ok(Math.abs(await triggerX() - teamPosition) <= 1, "Team reports displaced the Run Center button");
      await size(760, 568);
      await click(trigger);
      await until(ready('.desktop-runs nav button:nth-child(2)'), "Run Center not accessible from ordinary chat");
      await click('.desktop-runs nav button:nth-child(2)');
      await until(ready(openRun), "Failed run not present in attention filter");
      await click(openRun);
      await waitText(progress + " .run-progress-state", /失败/, "Narrow detail unavailable");
      assert.equal(await evaluate("document.querySelector('.desktop-runs').scrollWidth <= document.querySelector('.desktop-runs').clientWidth"), true);
      assert.equal(calls.length, 3);
      await capture("03-narrow-progress");

      await click(progress + " .run-open-origin");
      await until(ready('.team-workflow-board[data-workflow-status="failed"]'), "Original workflow board did not open on the exact run");
      assert.equal(await value(groupDraft), "群聊草稿保持不变");
      assert.equal(calls.length, 3);
      await click(".team-workflow-controls button.primary");
      await until(ready('.team-workflow-board[data-workflow-status="completed"]'), "Explicit retry did not complete");
      assert.deepEqual(calls.map(call => call.task ?? call.phase),
        ["TEAM_WORKFLOW_PLAN", "papers", "split", "split", "evaluation", "TEAM_WORKFLOW_REVIEW", "TEAM_WORKFLOW_REPORT"]);
      assert.deepEqual(calls.find(call => call.task === "evaluation").handoffs, ["split"]);
      await size(1280, 820);
      await click(trigger);
      await click(".desktop-runs nav button:nth-child(3)");
      await until(ready(openRun), "Finished run not present");
      await click(openRun);
      await waitText(progress + " .run-progress-state", /已完成/, "Completed status not shown");
      await capture("04-recovered");
      await click(".desktop-runs > header button");
      await click('.desktop-spaces button:first-child');
      await until(ready(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary chat could not be reopened");
      assert.equal(await value(ordinaryDraft), "普通对话草稿保持不变");
      assert.equal(calls.length, 7);
      console.log(JSON.stringify({ mockModels: 2, calls: calls.length, waiting: true, blocked: true, recovered: true,
        reconnect: true, reload: true, groupAndOrdinaryDrafts: true, noRepeatedUpstreamCall: true, narrow: [760, 568] }));
    } finally { releaseHeld(); }
  },
});

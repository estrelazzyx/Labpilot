import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const calls = [];
let release;
let releaseCancelled;
const held = new Promise(resolve => { release = resolve; });
const heldCancelled = new Promise(resolve => { releaseCancelled = resolve; });

await runTeamBrowser({
  fixtureName: "report-workbench-ui", appearance: "system", captures: process.env.LABPILOT_REPORT_CAPTURES,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system").content;
    const phase = /Phase: (\w+)/.exec(system)[1];
    const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
    const content = body.messages.find(item => item.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.equal(body.model, role.id === "splits" ? "fixture-b" : "fixture-a");
    calls.push({ phase, role: role.id, input });
    if (phase === "TEAM_REPORT_FOLLOW_UP") return "仅依据选中的汇报，我建议补上独立验证结果。";
    if (phase === "TEAM_ROLE_DELIVERABLE") {
      if (input.reportContext) return Object.fromEntries(Object.entries(caseDeliverables[role.id])
        .map(([key, text]) => [key, text.replace(/\[(?:W)?\d+\]/g, "").trim()]));
      if (role.id === "papers") await held;
      if (input.question === "合成取消验证") await heldCancelled;
      return caseDeliverables[role.id];
    }
    if (phase === "TEAM_WORKFLOW_PLAN") {
      return { tasks: [{ id: "splits", roleId: "splits", title: "核对参与者分组", brief: "对照已有本地证据", dependsOn: [] }] };
    }
    if (phase === "TEAM_WORKFLOW_TASK") return "已核查分组、验证记录和指标。";
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["现有结论边界明确。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") {
      return { summary: "分组资料已核对，原验证结论仍需独立复现。[1]", openIssues: ["需要补交独立验证结果。"] };
    }
    assert.fail("Unexpected model call " + phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const count = selector => evaluate("document.querySelectorAll(" + JSON.stringify(selector) + ").length");
    const sized = async (width, height, dark = false) => {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
    };
    const key = async name => {
      const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9 }[name];
      const event = { key: name, code: name, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode };
      await cdp("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
      if (name === "Enter") await cdp("Input.dispatchKeyEvent", { ...event, type: "char", text: "\r" });
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    };
    const keyboardActivate = async selector => {
      assert.equal(await evaluate("document.querySelector(" + JSON.stringify(selector) + ").focus() === undefined"), true);
      await key("Enter");
    };
    const visible = selector => evaluate("Boolean(document.querySelector(" + JSON.stringify(selector) + ")?.getClientRects().length)");
    const draft = ".team-draft textarea";
    const trigger = ".team-report-trigger";
    const inbox = ".report-workbench[open]";
    const close = inbox + " .report-icon-button";
    const rows = inbox + " .report-list .report-row";
    const compose = ".team-compose button.primary";
    const reviewer = '.team-open-private[aria-label="私聊 数据审查"]';
    const editor = inbox + " .report-question textarea";
    const primary = inbox + " .report-footer .report-primary";
    const cancelAction = inbox + " .report-footer .report-button:first-child";
    const groupDraft = "群聊未发送草稿 KEEP-GROUP-DRAFT-23";
    try {
      await sized(1280, 820);
      await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
      await click(".team-empty .team-template-open");
      await until(ready('[aria-label="数据审查模板模型"]'), "Team template did not open");
      await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
      await click(".team-research-template button[type=submit]");
      await until(ready(".team-case"), "New group did not open");
      await input(draft, "请全队核对合成分组与验证口径。");
      await click(compose);
      await until(() => calls.length === 1 && has('[data-team-active="true"]'), "Discussion did not start");
      await input(draft, groupDraft);
      await click(".team-inspector-toggle");
      await click(".team-inspector-nav button:nth-child(2)");
      await until(ready(reviewer), "Members panel did not open");
      await click(reviewer);
      await until(ready(".team-private-heading"), "Private chat did not open");
      await input(draft, "这份私聊草稿保持在原处 PRIVATE-DRAFT-74");
      await click(draft);
      const scrollBefore = await evaluate("document.querySelector('.team-transcript').scrollTop");
      release();
      await until(ready(".team-report-unread"), "Background report did not arrive");
      assert.equal(await read(".team-report-unread"), "1");
      assert.equal(await has(inbox), false);
      assert.equal(await evaluate("document.activeElement === document.querySelector('.team-draft textarea')"), true);
      assert.equal(await evaluate("document.querySelector('.team-transcript').scrollTop"), scrollBefore);

      await keyboardActivate(trigger);
      await until(ready(inbox), "Keyboard did not open the workspace");
      await until(ready(rows + '[data-unread="true"]'), "Unread report did not appear");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('dialog[open]')).backgroundColor"), "rgb(255, 255, 255)");
      assert.equal(await read(".team-report-unread"), "1");
      assert.match(await read(inbox + " .report-project"), /当前项目.*project/);
      await click(inbox + " .report-segment button:last-child");
      await keyboardActivate(rows);
      await until(ready(inbox + " .report-result p"), "Report did not render in the detail column");
      assert.match(await read(inbox + " .report-result p"), /冻结当前性能主张/);
      assert.match(await read(inbox + " .report-summary"), /待解决.*下一步/);
      assert.equal(await has(".team-report-unread"), false);
      assert.equal(await count(rows), 0);
      await click(inbox + " .report-segment button:first-child");
      assert.equal(await has(".team-private-heading"), true);
      assert.equal(await visible(inbox + " .report-list"), true);
      assert.equal(await count("dialog[open]"), 1);
      assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [1280, 820]);
      await capture("01-wide-result");
      assert.equal(await has(inbox + " .report-full-analysis[open]"), false);
      await keyboardActivate(inbox + " .report-full-analysis summary");
      assert.equal(await has(inbox + " .report-full-analysis[open]"), true);
      await keyboardActivate(inbox + " .report-source summary");
      assert.equal(await has(inbox + " .report-source details[open]"), true);
      assert.equal(await has(inbox + " .report-source details[open] .report-link"), true);
      await capture("02-wide-evidence");
      assert.equal(calls.length, 7);
      await click(inbox + " .report-source details[open] .report-link");
      await until(ready('.team-answer .team-message-preview[data-expanded="true"]'), "Evidence link did not reveal the same-turn answer");
      assert.equal(await has(inbox), false);
      assert.equal(await value(draft), groupDraft);
      assert.equal(calls.length, 7);

      await select(".team-recipient select", "workflow");
      await input(draft, "请完成合成的分组审查工作流。");
      await until(ready(compose + ":not(:disabled)"), "Workflow composer was not ready");
      await click(compose);
      await until(async () => (await read(".team-report-unread")) === "1" && await count(".team-report") === 2,
        "Workflow completion report did not arrive");
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REPORT").length, 1);
      await input(draft, groupDraft);

      await keyboardActivate(trigger);
      await select(inbox + " .report-status-filter", "cancelled");
      assert.match(await read(inbox + " .report-list-empty"), /没有符合/);
      await select(inbox + " .report-status-filter", "completed");
      assert.equal(await count(rows), 2);
      await keyboardActivate(rows + '[data-unread="true"]');
      await until(ready(inbox + " .report-result p"), "Workflow report did not render");
      assert.match(await read(inbox + " .report-result p"), /分组资料已核对/);
      assert.equal(await has(".team-report-unread"), false);
      await click(close);
      assert.equal(await value(draft), groupDraft);

      await click(".team-report:has(.team-report-links button:nth-child(3)) .team-report-workbench-link");
      await until(async () => /冻结当前性能主张/.test(await read(inbox + " .report-result p")), "Group report did not open its own saved result in the workbench");
      assert.match(await read(inbox + " .report-result p"), /冻结当前性能主张/);
      await click(inbox + " .report-footer .report-button:first-child");
      await until(ready(editor), "Inline follow-up did not open");
      assert.equal(await count("dialog[open]"), 1);
      assert.equal(await has(inbox + " input:checked"), false);
      await input(editor, "具体还缺哪些分组验证结果？");
      await key("Escape");
      await until(ready(inbox + " .report-result p"), "Escape did not return from editing to the result");
      assert.equal(calls.length, 11);
      assert.equal(await value(draft), groupDraft);
      assert.match(await read(inbox + " .report-summary"), /论文完整协议/);

      await click(inbox + " .report-footer .report-button:first-child");
      await input(editor, "具体还缺哪些分组验证结果？");
      await click(inbox + " .report-source input");
      await click(inbox + " .report-context summary");
      assert.match(await read(inbox + " .report-context summary"), /公共交付 1 项/);
      await capture("03-wide-explicit-send");
      await click(primary);
      await until(async () => calls.length === 12 && await has(".team-user .team-report-links"), "Main did not receive the follow-up");
      await until(async () => !await has('[data-team-active="true"]'), "Follow-up did not finish");
      assert.deepEqual([calls[11].phase, calls[11].role], ["TEAM_REPORT_FOLLOW_UP", "main"]);
      assert.equal(calls[11].input.reportContext.publicDeliverables.length, 1);
      assert.doesNotMatch(JSON.stringify(calls[11].input), /PRIVATE-DRAFT-74|KEEP-GROUP-DRAFT-23|"history"/);
      assert.equal(await value(draft), groupDraft);

      await sized(760, 568, true);
      await until(() => evaluate("matchMedia('(prefers-color-scheme: dark)').matches && innerWidth === 760"), "Narrow dark viewport did not activate");
      await keyboardActivate(trigger);
      await until(ready(rows), "Narrow list did not load");
      assert.equal(await visible(inbox + " .report-detail"), false);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('dialog[open]')).backgroundColor"), "rgb(32, 33, 39)");
      await capture("04-narrow-list-dark");
      await keyboardActivate(inbox + " .report-list li:last-child .report-row");
      await until(ready(inbox + " .report-result p"), "Narrow detail did not open");
      assert.equal(await visible(inbox + " .report-list"), false);
      await capture("05-narrow-result-dark");
      await click(inbox + " .report-back");
      assert.equal(await visible(inbox + " .report-list"), true);
      await until(() => evaluate('document.activeElement.id === "report-list-heading"'), "Returning to the narrow list did not restore keyboard focus");
      await keyboardActivate(inbox + " .report-list li:last-child .report-row");
      await until(ready(inbox + " .report-result p"), "Narrow detail did not reopen");
      await click(primary);
      assert.match(await value(editor), /待验证|复现|测试集/);
      assert.equal(await evaluate(`(() => {
        const a = document.querySelector(".report-question textarea").getBoundingClientRect();
        const b = document.querySelector(".report-footer .report-primary").getBoundingClientRect();
        return a.top >= 0 && a.bottom < b.top && b.bottom < innerHeight && b.right < innerWidth;
      })()`), true);
      await capture("06-narrow-continue-dark");
      assert.equal(calls.length, 12, "Opening continuation must not submit the prefilled question");
      await input(editor, "请复核合成验证资料，明确遗漏。");
      await click(primary);
      await until(async () => calls.length === 19 && !await has('[data-team-active="true"]'), "Explicit continuation did not finish");
      assert.ok(calls.slice(12).every(call => call.phase === "TEAM_ROLE_DELIVERABLE" && call.input.reportContext &&
        call.input.reportContext.publicDeliverables.length === 0 && call.input.sources.length === 0));
      assert.equal(await count(".team-report"), 2);
      assert.equal(await value(draft), groupDraft);
      await sized(1280, 820);

      const origin = '.team-user .team-report-links button[aria-controls^="team-entry-"]';
      const reportId = await evaluate("document.querySelector(" + JSON.stringify(origin) + ")?.getAttribute('aria-controls')");
      assert.ok(reportId, "Follow-up did not name its original report");
      await cdp("Page.reload");
      await until(ready(origin), "Follow-up provenance did not survive reload");
      const originButton = origin + '[aria-controls="' + reportId + '"]';
      const exact = '[id="' + reportId + '"].team-report';
      await until(ready(originButton), "Saved provenance points to a different report");
      await until(ready(exact), "The selected original report is missing from the reloaded history");
      await evaluate("document.querySelector(" + JSON.stringify(originButton) + ").addEventListener('click', () => { window.reportFixtureClicked = true; }, { once: true })");
      await keyboardActivate(originButton);
      assert.equal(await evaluate("window.reportFixtureClicked"), true, "Keyboard did not activate the original report control");
      await until(ready(exact + " .team-message-preview[data-expanded=true]"), "Click did not expand the exact original report");
      await until(ready(compose), "Group composer failed to restore");
      await select(".team-recipient select", "discussion");
      await input(draft, "合成取消验证");
      await until(ready(compose + ":not(:disabled)"), "Cancellation fixture was not ready");
      await click(compose);
      await until(() => calls.length === 20 && has(".team-cancel-task"), "Cancellation fixture did not start");
      await click(".team-cancel-task");
      await until(ready(".team-report-unread"), "Cancelled discussion did not report its terminal state");
      releaseCancelled();
      await keyboardActivate(trigger);
      await select(inbox + " .report-status-filter", "cancelled");
      await keyboardActivate(rows);
      await until(ready(inbox + " .report-result p"), "Cancelled report did not open");
      assert.match(await read(inbox + " .report-detail-heading"), /已取消/);
      assert.match(await read(inbox + " .research-source-entry"), /没有可点开的原文/);
      await click(primary);
      assert.match(await value(editor), /为何没有完成[\s\S]*已取消/);
      await capture("07-cancelled-guidance");
      await click(cancelAction);
      await click(close);
      assert.equal(calls.length, 20);
      console.log(JSON.stringify({ browser: "Chromium", wide: [1280, 820], narrowDark: [760, 568], mockModels: 2,
        modelCalls: calls.length, keyboard: true, singleSurface: true, backgroundUnchanged: true,
        selectedSourceMatches: true, groupDraftKept: true, scopedProvenance: true, cancelledGuidance: true }));
    } finally { release(); releaseCancelled(); }
  },
});

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const question = "caseanchor 请核对 A 组一季度的准确率。";
const base = { metric: "caseanchor", unit: "rate", scope: "A组", window: "一季度", numerator: 72, denominator: 90, causal: false };
const correct = { ...base, scope: "A", window: "Q1" };
const wrong = { ...correct, numerator: 81 };
const record = ({ causal, ...fields }) => "@labpilot-metric " + JSON.stringify(fields);
const lines = [record(correct), record({ ...wrong, scope: "B" }), record({ ...wrong, window: "Q2" })];
const calls = [];
let finishBlocked;
let draftReady = false;
let drafterName;
let blockerReceived = false;
const unknown = process.env.LABPILOT_GROUP_DISCONNECT === "1";
await runTeamBrowser({
  fixtureName: "group-research-v049", appearance: "system", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.deepEqual(data.sources.map(source => source.excerpt), lines);
    assert.equal(data.question, question);
    assert.doesNotMatch(JSON.stringify(body), /LOCAL-ONLY-049/);
    calls.push({ phase, model: body.model, ...(data.task && { task: data.task.id }) });
    if (phase === "TEAM_WORKFLOW_REPORT") return { claims: [{ claim: "A 组一季度为 90%。", assessment: "traceable",
      reason: "错误的首稿。", refs: [1], inspection: { quotes: [], cautions: [], observation: wrong } }], openIssues: [] };
    if (phase === "TEAM_WORKFLOW_PLAN") {
      const [first, second, third] = data.eligible;
      assert.ok(third);
      drafterName = first.name;
      return { tasks: [{ id: "draft", roleId: first.id, title: "起草准确率结论", brief: "核对 A 组一季度。", dependsOn: [] },
        { id: "blocked", roleId: second.id, title: "复查分组说明", brief: "检查分组补充说明。", dependsOn: [] },
        { id: "downstream", roleId: third.id, title: "补充口径说明", brief: "依据分组说明交付。", dependsOn: ["blocked"] }] };
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "blocked") {
      blockerReceived = true;
      return new Promise(resolve => { finishBlocked = () => resolve({ result: null, refs: [], blocker: "资料没有分组说明。", observation: null }); });
    }
    if (phase === "TEAM_WORKFLOW_TASK" && data.task.id === "draft") {
      assert.ok(system.includes("Role: " + drafterName + "\n"));
      draftReady = true;
      return { result: "A 组一季度是 90%。", refs: [1], blocker: null, observation: wrong };
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") {
      assert.equal(system.includes("Role: " + drafterName + "\n"), false);
      assert.deepEqual(Object.keys(data).sort(), ["question","sources"]);
      if (unknown) return { fixtureDisconnect: true };
      return { notes: [], observations: [{ ref: 1, quote: '"numerator":72', observation: correct },
        { ref: 2, quote: '"numerator":81', observation: { ...wrong, scope: "B" } }] };
    }
    if (phase === "TEAM_WORKFLOW_REVISE") {
      assert.ok(system.includes("Role: " + drafterName + "\n"));
      assert.equal(data.draft.observation.numerator, 81);
      assert.equal(data.objection.ref, 1);
      assert.equal(data.objection.replyTo, data.draft.id);
      assert.match(data.objection.text, /81\/90.*72\/90/);
      assert.equal(body.model, calls.find(call => call.task === "draft").model);
      return data.lock ? { replyTo: data.objection.id,
        edits: [{ conclusionId: data.lock.conclusionId, observation: correct, refs: [1] }] }
        : { replyTo: data.objection.id, observation: correct, refs: [1], unresolved: [] };
    }
    if (phase === "TEAM_WORKFLOW_ADJUDICATE") {
      assert.equal(data.exchange.revision.observation.numerator, 72);
      return { corrections: [1], conclusion: "试图覆写为 90%。" };
    }
    assert.fail("unexpected phase " + phase + " " + data.task?.id);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge, restartBridge }) {
    const ready = selector => () => has(selector);
    const dialog = ".material-research[open]";
    const board = ".team-workflow-board";
    const query = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
    const read = selector => evaluate(query(selector) + "?.textContent");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Group missing");
    const doc = seedKnowledge("核证样本.txt", ["LOCAL-ONLY-049", ...lines].join("\n"));
    await until(ready(".team-material-start:not(:disabled)"), "Research button missing");
    for (const theme of ["dark", "light"]) {
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await until(ready('html[data-theme="' + theme + '"]'), "Theme did not change");
      const styles = await evaluate(`(() => {
        const button = document.querySelector(".team-material-start");
        const sample = document.querySelector(".team-case");
        const style = getComputedStyle(button);
        return { ink: style.color, fill: style.backgroundColor,
          inline: Math.abs(button.getBoundingClientRect().top - sample.getBoundingClientRect().top) < 2 };
      })()`);
      const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).map(n => Number(n) / 255)
        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const [dark, light] = [luminance(styles.ink), luminance(styles.fill)].sort((a, b) => a - b);
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, theme + " research action has low contrast");
      assert.ok(styles.inline, "The empty group shortcuts should share a row at full width");
      await capture("00-group-" + theme);
    }
    await click(".team-material-start");
    const field = dialog + ' select[aria-label="项目资料"]';
    await until(async () => {
      const alert = await read(dialog + " [role=alert]");
      if (alert) assert.fail(alert);
      return has(field);
    }, "No scoped documents");
    await select(field, doc.id);
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview missing");
    assert.equal(calls.length, 0);
    await click(dialog + " .handoff-primary");
    await until(async () => {
      const alert = await read(dialog + " [role=alert]");
      if (alert) assert.fail(alert);
      return !await has(dialog);
    }, "Submission did not complete");
    try {
      await until(() => draftReady && blockerReceived, "Independent workers did not start concurrently");
      await until(ready(board + ' [data-task-state="done"]'), "Draft did not finish while peer was held");
      assert.equal(await has(board + ' [data-task-state="running"]'), true);
      assert.equal(await has(board + ' [data-task-state="waiting"]'), true);
      if (!unknown) await capture("01-parallel-and-waiting");
    } finally { finishBlocked?.(); }
    const stopped = board + '[data-workflow-status="' + (unknown ? "failed" : "paused") + '"]';
    await until(ready(stopped), "Review checkpoint missing");
    assert.ok(await has(stopped + ' [data-task-state="blocked"]'));
    const turn = await evaluate(query(stopped) + ".dataset.workflowTurn");
    if (!unknown) {
      const exchange = ".workflow-exchange";
      await click(exchange + " summary");
      assert.match(await read(exchange), /81\/90.*72\/90/);
      await capture("02-review-replies-to-draft");
    }
    await restartBridge();
    await cdp("Page.reload");
    await until(ready(".team-case, .team-conversation"), "Group did not restore");
    if (!await has(stopped) && await has(".team-inspector-toggle")) await click(".team-inspector-toggle");
    await until(ready(stopped), "Checkpoint did not survive restart");
    assert.equal(await evaluate(query(stopped) + ".dataset.workflowTurn"), turn);
    assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REVIEW").length, 1);
    if (unknown) {
      assert.match(await read(stopped), /结果未知/);
      assert.equal(await has(stopped + " .team-workflow-controls button.primary"), false);
    } else {
      await click(stopped + " .team-workflow-controls button.primary");
      const finished = board + '[data-workflow-status="partial"]';
      await until(ready(finished + " .research-brief"), "Final result missing");
      const summary = await read(finished + " .research-brief");
      assert.match(summary, /80%.*72\/90/);
      assert.doesNotMatch(summary, /90%/);
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REVIEW").length, 1);
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_REVISE").length, 1);
      await until(async () => await evaluate("document.querySelectorAll('.team-message.team-report').length") === 1, "Expected exactly one saved report");
      assert.equal(await evaluate("[...document.querySelectorAll('.team-message button')].some(button => button.textContent === '查看任务板与报告')"), false);
      await click(".team-message.team-report .team-report-links button");
      await until(ready(finished + " .compact-workflow-evidence button"), "Report did not reopen its task board");
      await click(finished + " .compact-workflow-evidence button");
      await until(async () => await read(finished + " .compact-workflow-evidence pre") === lines[0], "Final citation did not open Q1 record for A");
      await capture("03-final-80-percent-and-source");
      await click(".workflow-exchange summary");
      assert.match(await read(".workflow-exchange"), /第 2 版.*80%/);
      await capture("04-drafter-revision");
    }
    assert.equal(calls.some(call => call.task === "downstream"), false);
    console.log(JSON.stringify({ unknown, turn, calls, reviewRequests: 1, finalReports: unknown ? 0 : 1 }));
  },
});

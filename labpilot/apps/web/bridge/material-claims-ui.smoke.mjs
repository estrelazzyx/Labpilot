import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const question = "caseanchor 请核对样本、分母、时间范围、因果与来源冲突。";
const sourceName = "结构化观测与限制.txt";
const base = { metric: "caseanchor", unit: "rate", scope: "heldout", window: "2025q1", numerator: 16, denominator: 20 };
const recorded = edit => "@labpilot-metric " + JSON.stringify({ ...base, ...edit });
const sources = [recorded({}), recorded({ scope: "secondary" }), recorded({ scope: "secondary", numerator: 14 }),
  "caseanchor 这是相关性观察，样本没有随机分配。"];
const cases = [
  ["独立验证有 16/20 通过。", {}, "fields_match"],
  ["独立验证有 16/25 通过。", { denominator: 25 }, "wrong_denominator"],
  ["全体样本有 16/20 通过。", { scope: "everyone" }, "sample_scope"],
  ["第二季度有 16/20 通过。", { window: "2025q2" }, "time_window"],
  ["设置导致独立验证有 16/20 通过。", { causal: true }, "no_causal_basis"],
  ["第二个批次可确定是 16/20。", { scope: "secondary" }, "source_conflict"],
];
const calls = [];

await runTeamBrowser({
  fixtureName: "claim-review", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system").content;
    assert.match(system, /Phase: TEAM_WORKFLOW_REPORT/);
    assert.match(system, /@labpilot-metric/);
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.equal(data.question, question);
    assert.deepEqual(data.sources.map(item => item.excerpt).sort(), [...sources].sort());
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE-DRAFT-039|UNAPPROVED-039/);
    calls.push(body.model);
    const ref = index => data.sources.findIndex(item => item.excerpt === sources[index]) + 1;
    return { claims: [
      ...cases.map(([claim, edit]) => ({
        claim, assessment: "traceable", reason: "模型将这条看作可追踪。", refs: [ref(edit.scope === "secondary" ? 1 : 0)],
        inspection: { quotes: [{ ref: ref(edit.scope === "secondary" ? 1 : 0), text: '"numerator":16' }],
          cautions: [], observation: { ...base, causal: false, ...edit } },
      })),
      { claim: "设置可能与结果关联。", assessment: "traceable", reason: "只有非随机观测。", refs: [ref(3)],
        inspection: { quotes: [{ ref: ref(3), text: "样本没有随机分配" }], cautions: ["association"], observation: null } },
    ], openIssues: [] };
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge }) {
    const dialog = ".material-research[open]";
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    const original = ["UNAPPROVED-039", ...sources].join("\n");
    const doc = seedKnowledge(sourceName, original);
    await click(".desktop-spaces button:first-child");
    const entry = ".material-research-entry button";
    await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
    await input(".composer textarea", "PRIVATE-DRAFT-039");
    await click(entry);
    const selectMaterial = dialog + ' select[aria-label="项目资料"]';
    await until(ready(selectMaterial), "Options missing");
    await select(selectMaterial, doc.id);
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview missing");
    assert.match(await read(dialog), new RegExp("单模型.*local-a / fixture-a"));
    assert.equal(calls.length, 0);
    await capture("01-厂商与原文预览");
    await click(dialog + " .handoff-primary");
    const board = '.team-workflow-board[data-material-mode="single"][data-workflow-status="completed"]';
    const analysis = board + " .workflow-full-analysis";
    await until(ready(analysis + " summary"), "Full analysis missing");
    await click(analysis + " summary");
    const claims = analysis + "[open] .material-claims > li";
    await until(ready(claims), "Claim report did not finish");
    const states = await evaluate("Array.from(document.querySelectorAll(" + JSON.stringify(claims) + "), item => item.dataset.recordCheck ?? null)");
    assert.deepEqual(states, [...cases.map(item => item[2]), null]);
    assert.match(await read(claims + '[data-record-check="wrong_denominator"]'), /原文记录的分母与核对字段不一致/);
    assert.match(await read(claims + '[data-record-check="no_causal_basis"]'), /无法支持因果主张/);
    const conflict = claims + '[data-record-check="source_conflict"]';
    assert.equal(await evaluate("document.querySelectorAll(" + JSON.stringify(conflict + " article") + ").length"), 2);
    const denominator = claims + '[data-record-check="wrong_denominator"]';
    await click(denominator + " article button");
    await until(async () => await read(denominator + " mark") === '"numerator":16', "Exact quoted span did not open");
    assert.match(await read(denominator + " article strong"), /第 \d 行 · 版本/);
    await capture("02-分母与样本逐条核对");
    const generic = claims + ":last-child";
    assert.match(await read(generic), /内容待核对/);
    await click(generic + " article button");
    await until(async () => await read(generic + " mark") === "样本没有随机分配", "Narrative quote did not open");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 568, deviceScaleFactor: 1, mobile: false });
    await capture("03-窄窗原文关联");
    seedKnowledge(sourceName, original + "\n合成的新版变化。");
    await until(async () => (await read(denominator + " article"))?.includes("原版本已不可用") || await has(claims + '[data-assessment="unavailable"]'),
      "Old version remained readable");
    assert.equal(await has(denominator + " pre"), false);
    assert.equal(calls.length, 1);
    console.log(JSON.stringify({ fakeTraceableOverrides: 5, recordStates: states, nativeQuotesChecked: 2,
      unexpectedModelCallsBeforeConfirmation: 0, calls, revokedExcerptHidden: true }));
  },
});

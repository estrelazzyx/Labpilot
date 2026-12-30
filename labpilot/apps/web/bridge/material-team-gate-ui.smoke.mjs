import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const observation = { metric: "caseanchor", unit: "rate", scope: "heldout", window: "2025q1",
  numerator: 180, denominator: 200, causal: false };
const metricLine = ({ causal, ...fields }) => "@labpilot-metric " + JSON.stringify(fields);
const original = metricLine(observation);
const conflicting = metricLine({ ...observation, numerator: 170 });
const favorable = { ref: 1, quote: '"numerator":180', observation };
const cases = {
  correct: { text: [original], numerator: 160, expected: "corrected" },
  harmful: { text: [original], numerator: 180, expected: "kept" },
  conflict: { text: [original, conflicting], numerator: 160, expected: "pending" },
  missing: { text: ["caseanchor 这份材料没有可核对的准确率记录。"], numerator: 160, expected: "pending" },
  expired: { text: [original], numerator: 160, expected: "failed" },
  disconnect: { text: [original], numerator: 160, expected: "unknown" },
};
const plan = { tasks: [{ id: "splits", roleId: "splits", title: "核对分母", brief: "检查数值记录", dependsOn: [] }] };
const calls = [];
let expireSource;
await runTeamBrowser({
  fixtureName: "material-team-gate", captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    const key = data.question.split(" ")[1];
    const fixture = cases[key];
    assert.ok(fixture);
    assert.equal(body.model, "fixture-a");
    assert.equal(body.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(body), /WITHHELD-GATE|LOCAL-DRAFT-GATE/);
    assert.deepEqual(data.sources.map(source => source.excerpt).sort(), [...fixture.text].sort());
    const ref = data.sources.findIndex(source => source.excerpt === original) + 1;
    let result;
    if (phase === "TEAM_WORKFLOW_REPORT") result = {
      claims: [{ claim: "合成基准记录为 " + fixture.numerator + "/200。", assessment: "traceable", refs: [ref || 1],
        reason: "初始判断。", inspection: { quotes: ref ? [{ ref, text: favorable.quote }] : [],
          cautions: [], observation: { ...observation, numerator: fixture.numerator } } }], openIssues: [],
    };
    if (phase === "TEAM_WORKFLOW_PLAN") result = plan;
    if (phase === "TEAM_WORKFLOW_TASK") result = "仅用于独立性检查的工作草稿 WORKER-ONLY-GATE";
    if (phase === "TEAM_WORKFLOW_REVIEW") {
      assert.deepEqual(Object.keys(data).sort(), ["question", "sources"]);
      assert.doesNotMatch(JSON.stringify(body), /WORKER-ONLY-GATE|初始判断|160\/200/);
      const suggested = key === "harmful" ? { ...observation, numerator: 100 } : observation;
      const row = { ...favorable, ref: ref || 1, observation: suggested };
      result = key === "disconnect" ? { fixtureDisconnect: true } :
        { notes: ["按批准摘录复核。"], observations: [row, row] };
    }
    if (phase === "TEAM_WORKFLOW_ADJUDICATE") {
      assert.deepEqual(data.allowed, [1]);
      assert.equal(data.observations.length, 1);
      if (key === "expired") expireSource();
      result = { corrections: [1] };
    }
    assert.ok(result);
    calls.push({ key, phase, system, data, bytes: Buffer.byteLength(JSON.stringify(body)) });
    return result;
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge, restartBridge }) {
    const dialog = ".material-research[open]";
    const entry = ".material-research-entry button";
    const board = ".team-workflow-board";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const ready = selector => () => has(selector);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    expireSource = () => seedKnowledge("expired.txt", ["WITHHELD-GATE", conflicting].join("\n"));
    const docs = Object.fromEntries(Object.entries(cases).map(([key, { text }]) =>
      [key, seedKnowledge(key + ".txt", ["WITHHELD-GATE", ...text].join("\n"))]));
    const measured = [];
    for (const [key, mode] of [["correct", "single"], ...Object.keys(cases).map(key => [key, "team"])]) {
      const { expected } = cases[key];
      const offset = calls.length;
      await click(".desktop-spaces button:first-child");
      await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
      await input(".composer textarea", "LOCAL-DRAFT-GATE");
      await click(entry);
      const field = dialog + ' select[aria-label="项目资料"]';
      await until(ready(field), "Options missing");
      await select(field, docs[key].id);
      const modeSelector = dialog + ' select[aria-label="研究方式"]';
      assert.equal(await evaluate("document.querySelector(" + JSON.stringify(modeSelector) + ").value"), "single");
      if (mode === "team") await select(modeSelector, mode);
      await input(dialog + " textarea", "caseanchor " + key);
      await click(dialog + " .handoff-primary");
      await until(ready(dialog + " pre"), "Preview not returned");
      assert.equal(calls.length, offset, "Preview must make no model requests");
      const start = performance.now();
      const priorTurn = await evaluate("document.querySelector('.team-workflow-board')?.dataset.workflowTurn");
      await click(dialog + " .handoff-primary");
      await until(async () => !await has(dialog), "Submission dialog did not close for " + key);
      const status = ["expired", "disconnect"].includes(key) ? "failed" : "completed";
      const current = board + '[data-workflow-status="' + status + '"][data-material-mode="' + mode + '"]';
      // Switching back to the team can briefly render the preceding report during subscription.
      const turn = await until(() => evaluate(`(() => {
        const board = document.querySelector(${JSON.stringify(current)});
        return board?.offsetWidth && board.dataset.workflowTurn !== ${JSON.stringify(priorTurn)} && board.dataset.workflowTurn;
      })()`), "Run did not reach " + status + " for " + key);
      const result = current + '[data-workflow-turn="' + turn + '"]';
      const wallMs = Math.round(performance.now() - start);
      if (status === "completed") {
        await until(ready(result + " .workflow-full-analysis summary"), "Analysis missing");
        await click(result + " .workflow-full-analysis summary");
        const claim = result + " .workflow-full-analysis .material-claims li";
        await until(ready(claim), "Claim missing");
        const text = await read(claim);
        if (mode === "single") assert.match(text, /160\/200/);
        else {
          assert.equal(await has(result + " .workflow-material-baseline"), true);
          assert.match(await read(result + " .workflow-evidence-gate"), { corrected: /更正 1/, kept: /保留 1/, pending: /待核实 1/ }[expected]);
          if (expected === "pending") {
            assert.equal(await has(claim + (key === "conflict" ? '[data-assessment="conflict"]' : '[data-assessment="insufficient"]')), true);
          } else {
            assert.match(text, /180\/200/);
            assert.doesNotMatch(text, /160\/200|100\/200/);
          }
        }
        if (key === "correct") {
          const refs = result + " .compact-workflow-evidence";
          await click(refs + " button");
          await until(async () => await read(refs + " pre") === original, "Reference was not the approved original");
          await capture(mode === "single" ? "01-single-baseline" : "02-team-corrected");
        }
      } else {
        assert.equal(await has(result + " .workflow-full-analysis"), false);
        if (key === "disconnect") {
          assert.match(await read(result), /结果未知/);
          assert.equal(await has(result + " .team-workflow-controls button.primary"), false);
          await restartBridge();
          const origin = await evaluate("performance.timeOrigin");
          await cdp("Page.reload");
          await until(() => evaluate("performance.timeOrigin !== " + origin +
            " && !!document.querySelector('.team-case, .team-conversation')"), "Team view did not restore");
          if (!await has(result) && await has('.team-inspector-toggle[aria-expanded="false"]')) await click(".team-inspector-toggle");
          await until(ready(result), "Unknown status did not survive restart");
          assert.match(await read(result), /结果未知/);
          assert.equal(await has(result + " .team-workflow-controls button.primary"), false);
        } else assert.match(await read(result), /变化|访问权限/);
      }
      if (status === "failed" && key !== "disconnect") {
        await click(result + " .team-workflow-controls button:last-child");
        await until(ready(board + '[data-workflow-status="cancelled"]'), "Failed run was not cancelled");
      }
      const attempt = calls.slice(offset);
      assert.deepEqual(attempt.map(call => call.phase), mode === "single" ? ["TEAM_WORKFLOW_REPORT"] :
        ["TEAM_WORKFLOW_REPORT", "TEAM_WORKFLOW_PLAN", "TEAM_WORKFLOW_TASK", "TEAM_WORKFLOW_REVIEW",
          ...(["correct", "expired"].includes(key) ? ["TEAM_WORKFLOW_ADJUDICATE"] : [])]);
      measured.push({ key, mode, expected: mode === "single" ? "known-error" : expected,
        wallMs, requests: attempt.length, requestBytes: attempt.reduce((sum, item) => sum + item.bytes, 0) });
    }
    assert.deepEqual(calls[0].data, calls[1].data);
    assert.equal(calls[0].system, calls[1].system);
    console.log(JSON.stringify({ fixture: "team-counterevidence-v1", measured, baselineWireIdentical: true }));
  },
});

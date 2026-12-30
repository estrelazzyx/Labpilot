import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";
import { researchPack } from "./research-pack.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const excerpt = "cohortanchor 用参与者分组建立独立的验证集。SYNTHETIC-LINE-037";
const question = "cohortanchor 如何设置验证集？";
const sourceName = "分组说明.txt";
const calls = [];

await runTeamBrowser({
  fixtureName: "rebuilt-material",
  captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    const role = researchPack.roles.find(item => system.includes("Role: " + item.name + "\n"));
    calls.push({ phase, model: body.model, role: role?.id });
    assert.equal(body.model, role?.id === "splits" ? "fixture-b" : "fixture-a");
    assert.equal(body.tools?.length ?? 0, 0);
    const message = body.messages.findLast(item => item.role === "user");
    const data = JSON.parse(typeof message.content === "string" ? message.content : message.content[0].text);
    assert.equal(data.question, question);
    assert.deepEqual(data.sources.map(item => item.excerpt), [excerpt]);
    assert.doesNotMatch(JSON.stringify(body), /OTHER-LINE-037|ORDINARY-DRAFT-037/);
    if (phase === "TEAM_WORKFLOW_PLAN") return { tasks: [
      { id: "splits", roleId: "splits", title: "核对分组", brief: "核对材料中的分组要求。", dependsOn: [] },
    ] };
    if (phase === "TEAM_WORKFLOW_TASK") return "按参与者划分 [1]。";
    if (phase === "TEAM_WORKFLOW_REVIEW") return { notes: ["原文没有可核对的指标记录。"], observations: [] };
    if (phase === "TEAM_WORKFLOW_REPORT") return { claims: [{ claim: "保持验证参与者的独立性", assessment: "traceable", refs: [1], reason: "原文描述分组策略。" }], openIssues: [] };
    assert.fail(phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge }) {
    const dialog = ".material-research[open]";
    const entry = ".material-research-entry button";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const ready = selector => () => has(selector);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Template missing");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Open group missing");
    const doc = seedKnowledge(sourceName, "OTHER-LINE-037\n" + excerpt);
    seedKnowledge("可被检索到但未选.txt", "cohortanchor 这份资料也命中关键词。\nOTHER-LINE-037");
    await click(".desktop-spaces button:first-child");
    await until(ready(entry + ":not(:disabled)"), "Ordinary entry missing");
    await input(".composer textarea", "ORDINARY-DRAFT-037");
    await click(entry);
    const field = dialog + ' select[aria-label="项目资料"]';
    await until(ready(field), "Options missing");
    await select(field, doc.id);
    await select(dialog + ' select[aria-label="研究方式"]', "team");
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(ready(dialog + " pre"), "Preview not returned");
    assert.equal(await read(dialog + " pre"), excerpt);
    assert.match(await read(dialog), /数据审查 · local-b \/ fixture-b/);
    assert.equal(calls.length, 0);
    await capture("01-手动厂商确认");
    await click(dialog + " .handoff-primary");
    await until(ready('.team-workflow-board[data-workflow-status="completed"]'), "Task did not complete");
    const refs = ".team-workflow-board .compact-workflow-evidence";
    await click(refs + " button");
    await until(async () => await read(refs + " pre") === excerpt, "Original reference did not open");
    await click(".workflow-full-analysis summary");
    await until(ready(".workflow-full-analysis[open] .material-claims"), "Full report did not open");
    assert.match(await read(".workflow-material-baseline"), /保持验证参与者的独立性/);
    assert.match(await read(".workflow-evidence-gate"), /待核实 1/);
    assert.deepEqual(calls.map(({ phase, role }) => [phase, role]), [
      ["TEAM_WORKFLOW_REPORT", "main"], ["TEAM_WORKFLOW_PLAN", "main"],
      ["TEAM_WORKFLOW_TASK", "splits"], ["TEAM_WORKFLOW_REVIEW", "independent-review"],
    ]);
    await capture("02-已完成与引用");
    await click(".desktop-spaces button:first-child");
    await until(ready(entry), "Ordinary workspace did not restore");
    await until(() => evaluate("document.querySelector('.composer textarea')?.value === 'ORDINARY-DRAFT-037'"), "Ordinary draft was lost");
    console.log(JSON.stringify({ calls, previewCalls: 0, originalCitation: true, draftPreserved: true }));
  },
});

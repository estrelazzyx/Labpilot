import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const baseline = process.env.LABPILOT_BASELINE_DIST;
const captures = process.env.LABPILOT_FIRST_SCREEN_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const question = "caseanchor 请核对通过率和记录冲突。";
const filename = "合成验证集通过率与采样口径对照资料.txt";
const metric = { metric:"caseanchor", unit:"rate", scope:"heldout", window:"2025q1", numerator:180, denominator:200 };
const lines = ["@labpilot-metric " + JSON.stringify(metric),
  "caseanchor 合成记录甲：另一个批次的通过率为 86%。",
  "caseanchor 合成记录乙：另一个批次的通过率为 68%。",
  "caseanchor 尚无各组独立抽样的实验记录。"];
const first = "合成验证集通过率为 90%（180/200）。";
const long = "这份记录只覆盖合成留出组，不能代替其他来源。两个附加记录使用相同的批次编号，但是归档时间、分组条件和统计口径都缺少独立记录。需要向资料整理者核对两份记录的重复、版本与分母，复查原始观察的适用范围，才能评估这些结果是否可以放在一起讨论。";
const longIssue = "核对两个附加记录的时间范围。还需要补齐原始分组说明，核对同一参与者是否出现在不同组，并明确试验是否按统一入组条件统计。在拿到这些材料之前，只能报告本次留出组的已记录数字，无法判定影响因素，不能推广到其他人群或时间窗口。";
const calls = [];
await runTeamBrowser({
  fixtureName: "research-first-screen", appDist: baseline, captures, appearance: "system",
  onModel(body) {
    assert.match(body.messages.find(item => item.role === "system").content, /TEAM_WORKFLOW_REPORT/);
    const content = body.messages.findLast(item => item.role === "user").content;
    const data = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.equal(data.question, question);
    assert.deepEqual(data.sources.map(source => source.excerpt).sort(), [...lines].sort());
    calls.push(body.model);
    const ref = line => data.sources.findIndex(item => item.excerpt === lines[line]) + 1;
    return { claims: [
      { claim:first, assessment:"traceable", reason:long, refs:[ref(0)],
        inspection:{ quotes:[{ref:ref(0),text:'"numerator":180'}], cautions:[], observation:{...metric,causal:false} } },
      { claim:long, assessment:"conflict", reason:"两个批次汇编数值不一致。", refs:[ref(1),ref(2)] },
      { claim:"现有观察无法支持因果结论。", assessment:"insufficient", reason:long, refs:[ref(3)] },
    ], openIssues:[longIssue] };
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge }) {
    const ready = selector => () => has(selector);
    const report = ".report-workbench[open]";
    const field = ".material-research[open] select[aria-label='项目资料']";
    const primary = ".material-research[open] .handoff-primary";
    const board = '.team-workflow-board[data-workflow-status="completed"]';
    const exact = selector => JSON.stringify(selector);
    const size = (width,height) => cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    const theme = name => cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:name}]});
    const read = selector => evaluate("document.querySelector(" + exact(selector) + ")?.textContent");
    const press = async (selector,key) => {
      assert.equal(await evaluate(`(() => { const el = document.querySelector(${exact(selector)}); el.focus(); return document.activeElement === el; })()`),true);
      await cdp("Input.dispatchKeyEvent",{type:"keyDown",key,code:key,windowsVirtualKeyCode:13,text:"\r"});
      await cdp("Input.dispatchKeyEvent",{type:"keyUp",key,code:key,windowsVirtualKeyCode:13});
    };
    await size(1280,800);
    await theme("light");
    await until(ready(".team-empty .team-template-open:not(:disabled)"),"No team template");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'),"No role models");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"),"No team");
    const doc = seedKnowledge(filename,"合成文档\n" + lines.join("\n"));
    await click(".desktop-spaces button:first-child");
    await until(ready(".material-research-entry button:not(:disabled)"),"No material entry");
    await click(".material-research-entry button");
    await until(ready(field),"No document options");
    await select(field,doc.id);
    await input(".material-research textarea",question);
    await click(primary);
    await until(ready(".material-research pre"),"No preview");
    assert.equal(calls.length,0);
    await click(primary);
    await until(ready(board + " .material-workflow-result"),"No result");
    const open = ".team-message.team-report .team-report-workbench-link";
    const snapshots = [];
    for (const [width,height,mode] of [[1280,800,"light"],[760,568,"dark"]]) {
      await size(width,height); await theme(mode);
      await until(() => evaluate("document.documentElement.dataset.theme === " + JSON.stringify(mode)),"Theme did not apply");
      if (!baseline && width===1280) {
        assert.equal(await has(board+" .workflow-full-analysis[open]"),false);
        const selector = board+" .workflow-full-analysis summary";
        await press(selector,"Enter");
        await until(ready(board+" .workflow-full-analysis[open]"),"Keyboard could not expand workflow");
        assert.match(await read(board+" .material-claims"),/两个附加记录使用相同的批次编号/);
        await press(selector,"Enter");
        await until(() => evaluate("!document.querySelector('.workflow-full-analysis').open && document.activeElement.matches('.workflow-full-analysis summary')"),"Closing analysis lost focus");
      }
      if (await has(".team-close-inspector")) await click(".team-close-inspector");
      await until(ready(open),"No saved report");
      await click(open);
      await until(ready(report+" .report-result p"),"No report result");
      const evidence = report + " .workflow-evidence button";
      const pending = report + (baseline ? " .report-summary dt" : " .research-checks h4");
      const result = await evaluate(`(() => {
        const scroller = document.querySelector(".report-workbench[open] .report-scroll");
        const viewport = scroller.getBoundingClientRect();
        const visible = selector => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          return Boolean(box?.height && box.top >= viewport.top && box.bottom <= viewport.bottom);
        };
        return { scrollTop:scroller.scrollTop, summary:visible(".report-workbench[open] .report-result p"),
          original:visible(${exact(evidence)}), checks:visible(${exact(pending)}) };
      })()`);
      assert.equal(result.scrollTop,0,"First screen was already scrolled");
      snapshots.push({width,height,mode,...result});
      if (!baseline) assert.equal(result.summary && result.original && result.checks,true,JSON.stringify(result));
      await capture((baseline ? "046" : "047") + "-first-" + width);
      await click(report+" [aria-label='关闭汇报工作台']");
    }
    if (!baseline) {
      await click(open);
      await until(ready(report+" .report-full-analysis summary"),"No collapsed full report");
      const heading = report+" .report-full-analysis summary";
      assert.match(await read(report+" .research-checks"),/来源冲突 1 条.*证据不足 1 条/);
      assert.match(await read(report+" .report-result"),/180\/200/);
      assert.doesNotMatch(await read(report+" .report-result"),/已确认|批次编号/);
      await press(heading,"Enter");
      await until(ready(report+" .report-full-analysis[open]"),"Keyboard did not expand report");
      assert.equal(await has(report+" .report-full-analysis[open] .report-result"),true);
      await press(heading,"Enter");
      await until(() => evaluate("!document.querySelector('.report-full-analysis').open && document.activeElement.matches('.report-full-analysis summary')"),"Report disclosure did not preserve focus");
      const additional = report + " .additional-workflow-evidence summary";
      await press(additional,"Enter");
      await until(ready(report+" .additional-workflow-evidence[open]"),"More citations did not expand");
      const references = await evaluate("[...document.querySelectorAll('.report-workbench[open] .additional-workflow-evidence article strong')].map(row => row.textContent)");
      const indices = references.map(text => Number(/^\[(\d+)\]/.exec(text)?.[1]));
      assert.deepEqual(indices, references.length === 4 ? [1,2,3,4] : [2,3,4]);
      await press(additional,"Enter");
      await until(() => evaluate("!document.querySelector('.report-workbench[open] .additional-workflow-evidence').open"),"More citations did not collapse");
      const reference = report + " .compact-workflow-evidence > article";
      const label = await read(reference+" strong");
      const line = Number(/第 (\d+) 行/.exec(label)?.[1]);
      assert.equal(line,2,label);
      await click(reference+" button");
      await until(async () => await read(reference+" pre") === lines[line-2],"Reference did not open the exact stored line");
      await capture("047-source-" + line);
      seedKnowledge(filename,"合成文档\n" + lines.map(line => line+" 新版").join("\n"));
      await until(async () => (await read(reference))?.includes("原版本已不可用"),"Revoked original still visible");
      assert.equal(await has(reference+" pre"),false);
    }
    assert.equal(calls.length,1);
    console.log(JSON.stringify({baseline:!!baseline,snapshots,modelCalls:calls.length}));
  },
});

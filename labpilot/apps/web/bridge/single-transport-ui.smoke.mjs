import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const question = "caseanchor 合成验证集准确率是多少？请注明分母。";
const base = { metric:"caseanchor", unit:"rate", scope:"heldout", window:"2025q1", numerator:180, denominator:200 };
const excerpt = "@labpilot-metric " + JSON.stringify(base);
const scenario = process.env.LABPILOT_MOCK_SCENARIO;
const paths = [];
const success = scenario === "success";
const mismatch = scenario === "mismatch";
assert.ok(["success", "retryable", "failure", "redirect", "mismatch", "disconnect", "rate-limit"].includes(scenario));
await runTeamBrowser({
  fixtureName: "one-shot-" + scenario, observeSockets: true,
  singleTransport: { question, excerpt, model: mismatch ? "never-match" : "fixture-a" },
  onMockRequest: path => paths.push(path),
  onModel(body) {
    const content = body.messages.findLast(message => message.role === "user").content;
    const context = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.equal(context.question, question);
    assert.deepEqual(context.sources.map(source => source.excerpt), [excerpt]);
    assert.equal(body.model, "fixture-a");
    if (scenario === "disconnect") return { fixtureDisconnect: true };
    if (scenario === "rate-limit") return { fixtureErrorStatus: 429 };
    if (scenario === "retryable") return { fixtureErrorStatus: 503 };
    if (scenario === "failure") return { fixtureErrorStatus: 401 };
    if (scenario === "redirect") return { fixtureRedirect: "/must-not-follow" };
    return { claims: [{ claim:"合成验证集正确 180/200，准确率为 90%。", assessment:"traceable", reason:"按原文分子和分母计算。", refs:[1],
      inspection:{quotes:[{ref:1,text:'"numerator":180'}], cautions:[], observation:{...base, causal:false}} }], openIssues:[] };
  },
  async exercise({ evaluate, has, click, select, input, until, seedKnowledge, restartBridge, cdp }) {
    const available = selector => () => has(selector);
    const dialog = ".material-research[open]";
    await until(available(".team-empty .team-template-open:not(:disabled)"), "Team entry missing");
    await click(".team-empty .team-template-open");
    await until(available('[aria-label="数据审查模板模型"]'), "Template missing");
    await click(".team-research-template button[type=submit]");
    await until(available(".team-case"), "Open group missing");
    const doc = seedKnowledge("合成验证记录.txt", "未选取的对照文本\n" + excerpt);
    await click(".desktop-spaces button:first-child");
    const entry = ".material-research-entry button";
    await until(available(entry + ":not(:disabled)"), "Ordinary entry missing");
    await click(entry);
    const picker = dialog + ' select[aria-label="项目资料"]';
    await until(available(picker), "Options missing");
    await select(picker, doc.id);
    await input(dialog + " textarea", question);
    await click(dialog + " .handoff-primary");
    await until(available(dialog + " pre"), "Preview missing");
    assert.equal(await evaluate("document.querySelector('.material-research pre').textContent"), excerpt);
    assert.equal(paths.length, 0);
    await click(dialog + " .handoff-primary");
    const board = '.team-workflow-board[data-material-mode="single"][data-workflow-status="' + (success ? "completed" : "failed") + '"]';
    await until(available(board), "Expected terminal state did not appear");
    if (success) {
      await click(board + " .workflow-full-analysis summary");
      await click(board + " .material-claims article button");
      await until(() => evaluate("document.querySelector('.material-claims mark')?.textContent === '\"numerator\":180'"), "Original quote did not open");
    } else if (!mismatch) {
      assert.match(await evaluate("document.querySelector('.team-workflow-board').textContent"), /请求可能已到达厂商/);
      if (scenario === "disconnect") {
        await restartBridge();
        await cdp("Page.reload");
        await until(available(".team-case, .team-conversation"), "Workflow view did not restore");
        const inspect = ".team-inspector-toggle";
        if (!await has(board) && await has(inspect)) await click(inspect);
        await until(available(board), "Failed run was not restored after restart");
      }
      const retry = board + " .team-workflow-controls button.primary";
      await until(available(retry), "Manual retry not available");
      await click(retry);
      await until(() => evaluate("document.querySelector('.team-workflow-board')?.textContent.includes('无法重新发送。上一次结果可能未知')"),
        "Retry did not receive the persisted single-attempt refusal");
    } else {
      assert.match(await evaluate("document.querySelector('.team-workflow-board').textContent"), /未发出模型请求/);
    }
    assert.deepEqual(paths, mismatch ? [] : ["/v1/chat/completions"]);
    console.log(JSON.stringify({scenario, previewCalls:0, calls:paths, cited:success}));
  },
});

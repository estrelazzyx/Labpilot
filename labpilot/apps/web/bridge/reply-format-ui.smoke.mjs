import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const code = "difference = round((0.923 - 0.908) * 100, 1)\nprint(difference)";
const answer = [
  "## 复核结果",
  "",
  "实验组的准确率提高了 **1.5 个百分点**。两次评估使用相同的 `test_v2` 数据集。",
  "",
  "| 方案 | 样本数 | 准确率 |",
  "| :--- | ---: | ---: |",
  "| 对照组 | 1,000 | 90.8% |",
  "| 实验组 | 1,000 | 92.3% |",
  "",
  "```python", code, "```",
].join("\n");
const long = [
  "## 下一步", "", "> 建议先检查两组是否采用同一批样本。", "",
  "1. 对齐预处理。", "2. 使用相同的随机种子。",
  "", "| 分组 | 超长标识 |", "| --- | --- |", "| A | " + "sample_id_".repeat(30) + " |",
  "", "```text", "line_".repeat(75), "```", "",
  "<b>仅作为文字展示</b>", "", "![图](./plot.png) 和 [注释](#proof)",
  "", "继续检查\n".repeat(18),
].join("\n").trim();
let calls = 0;
await runTeamBrowser({
  fixtureName: "reply-format", captures: process.env.LABPILOT_REPLY_FORMAT_CAPTURES,
  appearance: "system", allowOrdinaryTools: true,
  onModel() { return [answer, "实验组提高了 **1.5 个百分点**，请复核。", long][calls++]; },
  async exercise({ cdp, evaluate, has, click, input, capture, until }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const send = async text => {
      await input(".composer textarea", text);
      await until(() => has('.send-button[aria-label="发送消息"]:enabled'), "Message not ready");
      await click(".composer .send-button");
    };
    const esc = async () => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    };
    await size(1280, 850);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Missing desktop navigation");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".new-chat:enabled"), "Conversation not ready");
    // Never read or write the user's clipboard.
    await evaluate(`(() => {
      window.localCopies = [];
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => {
        if (window.denyCopy) throw new Error("unavailable");
        window.localCopies.push(value);
      } } });
    })()`);
    await send("用表格比较两组实验结果，附上计算代码。");
    await until(() => has(".reply-table"), "Answer not formatted");
    const one = ".message.assistant:last-child ";
    assert.equal(await has(one + ".dialogue-handoff-entry"), false, "Code blocks must keep the original handoff restrictions");
    if (await has(one + '.dialogue-fold[aria-expanded="false"]')) await click(one + ".dialogue-fold");
    assert.equal(await evaluate('document.querySelector(".dialogue-reply-text strong").textContent'), "1.5 个百分点");
    assert.equal(await evaluate('document.querySelectorAll(".reply-table td").length'), 6);
    assert.equal(await evaluate('document.querySelector(".reply-code pre").textContent'), code);
    assert.ok(await evaluate(`(() => {
      const h = document.querySelector(".dialogue-reply-text h3");
      return h.nextElementSibling.getBoundingClientRect().top - h.getBoundingClientRect().bottom >= 8 &&
        document.querySelector(".reply-table").tabIndex === -1;
    })()`), "Heading spacing collapsed or the fitting table added a tab stop");
    await capture("01-formatted");
    await click(".reply-code .reply-copy");
    await click(".reply-actions .reply-copy");
    assert.deepEqual(await evaluate("window.localCopies"), [code, answer]);
    await click(".reply-format");
    assert.equal(await evaluate('document.querySelector(".dialogue-reply-text").textContent'), answer);
    await click(".reply-format");
    await until(() => has(".reply-table"), "Raw toggle did not restore formatting");
    await evaluate("window.denyCopy = true");
    await click(".reply-actions .reply-copy");
    await until(() => has(".manual-copy:modal"), "Manual copy not offered");
    assert.equal(await evaluate('document.querySelector(".manual-copy textarea").selectionEnd'), answer.length);
    await esc();
    await until(async () => !(await has(".manual-copy:modal")), "Cannot leave manual copy");
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => has('html[data-theme="dark"]'), "Dark theme did not apply");
    await capture("02-dark");
    await send("请用一句话总结。");
    await until(() => has(one + ".dialogue-handoff-entry"), "A text-only answer should offer handoff");
    await evaluate(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".message.assistant:last-child .dialogue-reply-text p"));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    })()`);
    await click(".dialogue-handoff-entry");
    await until(() => has(".dialogue-handoff[open] textarea"), "No excerpt preview");
    assert.equal(await evaluate('document.querySelector(".dialogue-handoff textarea").value'), "", "Formatted selection widened to the whole source");
    await esc();
    await until(async () => !(await has(".dialogue-handoff[open]")), "Cannot leave handoff");
    await evaluate(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".message.assistant:last-child .dialogue-reply-text strong"));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    })()`);
    await click(".dialogue-handoff-entry");
    await until(() => evaluate('document.querySelector(".dialogue-handoff textarea")?.value === "1.5 个百分点"'), "Exact excerpt changed");
    await esc();
    await until(async () => !(await has(".dialogue-handoff[open]")), "Cannot leave exact excerpt");
    await size(700, 492);
    await send("列出后续步骤。");
    await until(() => has(one + '.dialogue-fold[aria-expanded="false"]'), "Very long rich answer not folded");
    await click(one + ".dialogue-fold");
    await until(() => has(one + '.dialogue-fold[aria-expanded="true"]'), "Cannot expand");
    const geometry = await evaluate(`(() => {
      const answer = document.querySelector(".message.assistant:last-child");
      const table = answer.querySelector(".reply-table");
      const code = answer.querySelector("pre");
      const pane = document.querySelector(".chat-scroll");
      return {
        page: document.documentElement.scrollWidth - innerWidth, pane: pane.scrollWidth - pane.clientWidth,
        table: table.scrollWidth - table.clientWidth, code: code.scrollWidth - code.clientWidth,
        ordered: answer.querySelectorAll("ol li").length,
        literal: !answer.querySelector("img, a, b") && answer.textContent.includes("<b>仅作为文字展示</b>") && answer.textContent.includes("./plot.png")
      };
    })()`);
    assert.ok(geometry.page <= 1 && geometry.pane <= 1 && geometry.table > 0 && geometry.code > 0 && geometry.literal && geometry.ordered === 2, JSON.stringify(geometry));
    await capture("03-compact");
    for (const selector of [".reply-table", ".reply-code pre"]) {
      const target = 'document.querySelector(' + JSON.stringify(one + selector) + ')';
      assert.equal(await evaluate(target + '.tabIndex'), 0, "Overflowing content not keyboard accessible");
      await evaluate(target + '.focus()');
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      await until(() => evaluate(target + ".scrollLeft > 0"), "Cannot scroll using the keyboard");
    }
    for (let i = 0; i < 2; i++) {
      await click(one + ".reply-format");
      assert.ok(await evaluate(`(() => {
        const button = document.querySelector(".message.assistant:last-child .reply-format");
        const rect = button.getBoundingClientRect();
        const pane = document.querySelector(".chat-scroll").getBoundingClientRect();
        return rect.top >= pane.top - 1 && rect.bottom <= pane.bottom + 1;
      })()`), "Switching format hid the return control");
    }
    await click(one + ".dialogue-fold");
    assert.equal(await has(one + '.dialogue-fold[aria-expanded="false"]'), true);
    assert.equal(calls, 3);
    console.log(JSON.stringify({ originalAndCodeCopied: true, manualCopy: true, exactExcerpt: true, geometry }));
  },
});

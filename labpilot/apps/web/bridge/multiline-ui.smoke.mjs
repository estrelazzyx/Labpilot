import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

let calls = 0;
await runTeamBrowser({
  fixtureName: "multiline-composer", captures: process.env.LABPILOT_MULTILINE_CAPTURES, appearance: "system",
  allowOrdinaryTools: true,
  onModel() { calls++; return "先保存本次评估的参数，再逐项比较两组结果。"; },
  async exercise({ cdp, evaluate, click, until, has, input, capture }) {
    const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const measure = () => evaluate(`(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const field = document.querySelector(".composer textarea");
      const send = document.querySelector(".composer .send-button");
      const box = send.getBoundingClientRect();
      const scroll = document.querySelector(".chat-scroll");
      return { height: field.clientHeight, overflow: field.scrollHeight - field.clientHeight,
        visible: send.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        transcript: scroll.clientHeight, top: scroll.scrollTop, bottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        end: field.scrollHeight - field.clientHeight - field.scrollTop, page: document.documentElement.scrollWidth - innerWidth };
    })()`);
    const lines = ["请帮我核对两次实验的对照条件。", "1. 数据拆分和随机种子", "2. 学习率与批次大小", "3. 验证集和评估脚本", "4. 训练轮数与早停策略"].join("\n");
    await size(1280, 800);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop connection");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(field) && await has(".new-chat:enabled"), "Draft not available");
    await size(1001, 641);
    await click('.sidebar-bottom button[aria-label="知识库"]');
    await until(() => has(".inspector .knowledge-panel"), "No inspector");
    const wrapped = Array.from({ length: 14 }, (_, i) => "行" + String(i + 1).padStart(2, "0") + " · 样本数据" + "分析结果".repeat(4)).join("\n");
    await input(field, wrapped);
    await evaluate(`(() => {
      const field = document.querySelector(".composer textarea");
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      field.scrollTop = field.scrollHeight;
    })()`);
    await measure();
    for (const [width, height] of [[1100, 492], [1001, 641]]) {
      await size(width, height);
      const resized = await measure();
      assert.ok(resized.end <= 2 && resized.overflow > 0, "Resizing both axes lost the last line: " + JSON.stringify(resized));
    }
    await evaluate('document.querySelector(".composer textarea").scrollTop = 28');
    await measure();
    for (const [width, height] of [[1100, 492], [1001, 641]]) {
      await size(width, height);
      await measure();
      const top = await evaluate('document.querySelector(".composer textarea").scrollTop');
      assert.ok(Math.abs(top - 28) <= 2, "A manually scrolled draft jumped to the caret");
    }
    await click(".inspector-head > button");
    await click(".clear-draft");
    await size(1280, 800);
    await measure();
    const base = await measure();
    await click('button[aria-label="打开终端"]');
    await until(() => has('.desktop-dialogue-surface[data-docked="true"]'), "Terminal not opened");
    await input(field, lines);
    const docked = await measure();
    await click('button[aria-label="关闭终端面板"]');
    await until(() => has('.desktop-dialogue-surface[data-docked="false"]'), "Terminal not closed");
    assert.ok(docked.height <= 121 && docked.visible, JSON.stringify(docked));
    const wide = await measure();
    await capture("01-multiline");
    assert.ok(wide.height > base.height + 24 && wide.overflow <= 1 && wide.visible, JSON.stringify({ base, wide }));
    await evaluate('document.querySelector(".composer textarea").focus()');
    await cdp("Input.insertText", { text: "\n" + lines });
    await until(() => evaluate("document.querySelector('.composer textarea').scrollTop > 0"), "Typing hid the last line");
    const long = await measure();
    assert.ok(long.overflow > 25 && long.height < 185 && long.visible, JSON.stringify(long));
    for (const count of [14, 7, 14]) {
      await evaluate('document.querySelector(".composer textarea").select()');
      const text = Array.from({ length: count }, (_, i) => "实验记录 " + (i + 1)).join("\n");
      await cdp("Input.insertText", { text });
      const replaced = await measure();
      assert.ok(replaced.overflow > 0 && replaced.end <= 2, "Replacing a draft hid the caret: " + JSON.stringify(replaced));
      assert.equal(await evaluate('document.querySelector(".composer textarea").value'), text);
    }
    await evaluate(`(() => {
      const field = document.querySelector(".composer textarea");
      field.setSelectionRange(15, 18);
      field.scrollTop = 12;
    })()`);
    await cdp("Input.insertText", { text: "对照项" });
    const middle = await measure();
    assert.ok(middle.end > 100, "Editing an earlier line scrolled to the end: " + JSON.stringify(middle));
    await click(".clear-draft");
    assert.equal((await measure()).height, base.height);
    await input(field, "怎样安排消融实验？" + "逐项核对训练参数、随机种子及两组数据的评估脚本。".repeat(64));
    await click(".composer .send-button");
    await until(() => has(".dialogue-handoff-entry"), "Local response did not finish");
    await input(field, lines);
    await evaluate('document.querySelector(".composer textarea").focus()');
    await cdp("Input.insertText", { text: "\n" + lines });
    await until(() => evaluate("document.querySelector('.composer textarea').scrollTop > 0"), "Long draft did not scroll");
    await measure();
    await cdp("Input.insertText", { text: "。" });
    const tall = await measure();
    assert.ok(tall.top > 60 && tall.bottom <= 2 && tall.end <= 2, JSON.stringify(tall));
    await size(1280, 492);
    const reduced = await measure();
    assert.ok(reduced.bottom <= 2 && reduced.end <= 2, "Resizing lost the final line: " + JSON.stringify(reduced));
    await click('button[aria-label="打开终端"]');
    await until(() => has('.desktop-dialogue-surface[data-docked="true"]'), "Terminal not opened after resizing");
    const withPanel = await measure();
    assert.ok(withPanel.height < reduced.height && withPanel.end <= 2 && withPanel.bottom <= 2, "Dock obscured the final line: " + JSON.stringify(withPanel));
    await click('button[aria-label="关闭终端面板"]');
    await until(() => has('.desktop-dialogue-surface[data-docked="false"]'), "Terminal did not close after resizing");
    const restored = await measure();
    assert.ok(restored.end <= 2 && restored.bottom <= 2 && restored.height === reduced.height, JSON.stringify(restored));
    await evaluate('document.querySelector(".chat-scroll").scrollTop = 75');
    await until(() => has(".dialogue-live button"), "Scrolled up but not allowed to jump to latest");
    await size(1280, 680);
    const reading = await measure();
    assert.ok(Math.abs(reading.top - 75) < 2 && reading.bottom > 70, "Resizing jumped to the end while reading");
    await click(".dialogue-live button");
    await input(field, lines);
    await size(700, 492);
    const small = await measure();
    assert.ok(small.height > 90 && small.height < 130 && small.visible && small.transcript > 145 && small.bottom <= 2 && small.page <= 1, JSON.stringify(small));
    await capture("02-short-window");
    await size(1280, 800);
    const wideAgain = await measure();
    assert.ok(wideAgain.height > small.height && wideAgain.overflow <= 1);
    await input(field, "测量误差、评估指标与复现实验的设置，".repeat(10));
    await evaluate('const draftBox = document.querySelector(".composer textarea"); draftBox.focus(); draftBox.setSelectionRange(draftBox.value.length, draftBox.value.length); draftBox.scrollTop = draftBox.scrollHeight');
    const wrapping = await measure();
    assert.ok(wrapping.end <= 2);
    await size(700, 492);
    const reflow = await measure();
    assert.ok(reflow.overflow > wrapping.overflow && reflow.end <= 2 && reflow.bottom <= 2, "Reflow hid the end: " + JSON.stringify({ wrapping, reflow }));
    await input(field, "一条简短草稿");
    const short = await measure();
    assert.ok(short.height < 84 && short.visible);
    assert.equal(calls, 1, "Editing or resizing caused a request");
    console.log(JSON.stringify({ base, wide, long, tall, reduced, reading, small, wideAgain, short }));
  },
});

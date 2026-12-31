import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "knowledge-panel", appearance: "system", captures: process.env.LABPILOT_KNOWLEDGE_CAPTURES,
  onModel() { assert.fail("Local document management must not call a model"); },
  async exercise({ cdp, evaluate, has, click, until, capture }) {
    const panel = ".knowledge-panel";
    const entry = '.sidebar-bottom button[aria-label="知识库"]';
    const field = panel + " input[type=file]";
    const confirmation = panel + " input[type=checkbox]";
    const submit = panel + " form:has(input[type=file]) button.primary";
    const dimensions = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const theme = value => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    const fill = async (selector, text) => {
      await click(selector);
      assert.equal(await has(selector + ":focus"), true, "Input did not take focus");
      await cdp("Input.insertText", { text });
      await until(() => evaluate("document.querySelector(" + JSON.stringify(selector) + ").value === " + JSON.stringify(text)), "Text was not entered");
    };
    const name = "research-analysis-" + "longitudinal_split_evaluation_".repeat(3) + "control.md";
    const pick = (filename, oversize = false) => evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${oversize} ? "a".repeat(256 * 1024 + 1) : "labpilotfixture " + "对照组按参与者划分。".repeat(50)], ${JSON.stringify(filename)}, { type: "text/markdown" }));
      const field = document.querySelector("${field}");
      field.files = transfer.files;
      field.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await dimensions(700, 492);
    await theme("light");
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop is not ready");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(".desktop-dialogue-surface:not([hidden]) .composer textarea") && await has(".new-chat:enabled"), "No ordinary dialogue");
    await click(entry);
    await until(() => has(panel + " form input:not([type])"), "No knowledge form");
    await fill(panel + " form input:not([type])", "复现实验");
    await until(() => has(panel + " form button.primary:enabled"), "Cannot create a library");
    await click(panel + " form button.primary");
    await until(() => has(field + ":enabled"), "New library was not opened");
    await pick(name);
    await until(() => has(confirmation + ":enabled"), "Missing consent prompt");
    await evaluate('document.querySelector(".knowledge-consent").scrollIntoView({block:"center"})');
    await capture("01-compact");
    const inspect = () => evaluate(`(() => {
      const panel = document.querySelector(".knowledge-panel");
      const scroller = panel.closest(".inspector-content");
      const box = scroller.getBoundingClientRect();
      const elements = [...panel.querySelectorAll("label, small, input, button, select, li, details")];
      return { overflow: Math.max(scroller.scrollWidth - scroller.clientWidth, panel.scrollWidth - panel.clientWidth),
        clipped: elements.filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.left < box.left - 1 || rect.right > box.right + 1;
        }).map(el => el.tagName) };
    })()`);
    const clean = async () => assert.deepEqual(await inspect(), { overflow: 0, clipped: [] });
    await clean();
    assert.equal(await has(submit + ":disabled"), true);
    await click(confirmation);
    await until(() => has(submit + ":enabled"), "No import after consent");
    await pick("sample.txt");
    assert.equal(await has(confirmation + ":checked"), false, "Changing a document must reset consent");
    await click('.knowledge-pending button');
    assert.equal(await has(".knowledge-pending"), false);
    assert.equal(await has(submit + ":disabled"), true);
    await pick(name);
    await click(confirmation);
    await click(submit);
    await until(() => has(panel + " li"), "Document not imported");
    assert.ok(await evaluate('document.querySelector(".knowledge-panel li").textContent.includes(' + JSON.stringify(name) + ')'));
    assert.equal(await has(confirmation + ":checked"), false);
    await clean();
    const feedback = text => until(() => evaluate(`(() => {
      const node = document.querySelector(".knowledge-panel [role=status], .knowledge-panel [role=alert]");
      if (!node?.textContent.includes(${JSON.stringify(text)})) return false;
      const rect = node.getBoundingClientRect(), clip = node.closest(".inspector-content").getBoundingClientRect();
      return rect.top >= clip.top - 1 && rect.bottom <= clip.bottom + 1;
    })()`), "Knowledge feedback is missing or outside the viewport: " + text);
    await feedback("已导入");
    for (const oversize of [false, true]) {
      await pick(name, oversize);
      await click(confirmation);
      await click(submit);
      await feedback(oversize ? "256 KiB" : "已在知识库");
    }
    await click(".knowledge-pending button");
    for (const part of ["A", "B", "C"]) {
      await pick(part + "-" + name);
      await click(confirmation);
      await click(submit);
      await feedback("已导入");
    }
    const query = panel + " form:last-of-type input";
    const search = panel + " form:last-of-type button.primary";
    await fill(query, "noentryfound");
    await click(search);
    await feedback("没有匹配资料");
    await click(query);
    await evaluate('document.querySelector(".knowledge-line:last-of-type input").select()');
    await cdp("Input.insertText", { text: "labpilotfixture" });
    assert.equal(await has(panel + " [role=status]"), false, "Old results persisted after editing the query");
    await click(panel + " form:last-of-type button.primary");
    await until(() => has(panel + " details summary"), "Local retrieval failed");
    await feedback("匹配片段");
    await click(panel + " summary");
    await until(() => evaluate(`(() => {
      const text = document.querySelector(".knowledge-panel details[open] pre");
      if (!text) return false;
      const rect = text.getBoundingClientRect(), pane = text.closest(".inspector-content").getBoundingClientRect();
      return rect.top >= pane.top - 1 && rect.top + 48 <= pane.bottom && text.scrollHeight <= text.clientHeight + 1;
    })()`), "Opening a long excerpt should reveal the text and use the panel's scrollbar");
    await capture("03-source");
    assert.equal(await evaluate('document.querySelectorAll(".knowledge-panel details").length'), 4);
    await evaluate(`(() => {
      const summary = document.querySelector(".knowledge-panel summary");
      summary.focus({ preventScroll: true });
      summary.closest(".inspector-content").scrollBy(0, 420);
    })()`);
    await until(() => evaluate(`(() => {
      const summary = document.querySelector(".knowledge-panel details[open] summary:focus");
      return summary?.getBoundingClientRect().top < summary?.closest(".inspector-content").getBoundingClientRect().top;
    })()`), "Could not scroll the focused result out of view");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await cdp("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    }
    await until(() => evaluate(`(() => {
      const summary = document.querySelector(".knowledge-panel details:not([open]) summary:focus");
      if (!summary) return false;
      const rect = summary.getBoundingClientRect(), clip = summary.closest(".inspector-content").getBoundingClientRect();
      return rect.top >= clip.top - 1 && rect.bottom <= clip.bottom + 1;
    })()`), "Closing a scrolled result lost the focused title");
    await clean();
    await dimensions(1280, 820);
    await theme("dark");
    await until(() => has('html[data-theme="dark"]'), "Dark appearance did not apply");
    await clean();
    await capture("02-documents");
    console.log(JSON.stringify({ imported: true, reset: true, localSearch: true, overflow: 0 }));
  },
});

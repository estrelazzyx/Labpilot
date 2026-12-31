import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const rich = [
  "## 结论", "", "平均**提升**了 1.5 个百分点。", "",
  ...Array.from({ length: 18 }, (_, index) => "- 待核对的条件 " + (index + 1)),
  "", "对照组使用了相同的样本。", "",
  "```ts", "x".repeat(160) + "metric(1)", "```",
].join("\n");

await runTeamBrowser({
  fixtureName: "find-in-dialogue", appearance: "system", captures: process.env.LABPILOT_FIND_CAPTURES,
  onModel() { assert.fail("Local search must not call a model"); },
  async prepareStorage({ storage, project }) {
    const dir = ordinarySessionDir(storage, project);
    await mkdir(dir, { recursive: true });
    const timestamp = new Date().toISOString();
    const rows = [
      { type: "session", version: 3, id: "find-test", timestamp, cwd: project },
      { type: "model_change", id: "b", parentId: null, timestamp, provider: "local-a", modelId: "fixture-a" },
      { type: "thinking_level_change", id: "c", parentId: "b", timestamp, thinkingLevel: "off" },
    ];
    const append = (role, text) => {
      const id = "row" + rows.length;
      rows.push({ type: "message", id, parentId: rows.at(-1).id, timestamp, message: {
        role, timestamp: Date.now(), content: [{ type: "text", text }],
        ...(role === "assistant" ? { model: "fixture-a", provider: "local-a", api: "openai-completions", stopReason: "stop" } : {}),
      } });
    };
    append("user", "复核对照组与实验组");
    append("assistant", rich);
    for (let i = 1; i <= 8; i++) {
      append("user", "核对第 " + i + " 组的参数");
      append("assistant", i === 8 ? "起点一致\n评估方式一致\n划分一致\n对照组待复查" : "配置完整，可以复核。");
    }
    await writeFile(join(dir, "search.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  },
  async exercise({ cdp, click, has, evaluate, until, capture }) {
    const field = "#dialogue-find-query";
    const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
    };
    const term = async text => {
      await evaluate('document.querySelector("#dialogue-find-query").select()');
      await cdp("Input.insertText", { text });
    };
    const match = async (index, total, expected) => {
      await until(() => evaluate(`(() => {
        const range = CSS.highlights.get("dialogue-current")?.values().next().value;
        if (!range || range.toString() !== ${JSON.stringify(expected)}) return false;
        const box = range.getBoundingClientRect();
        const pane = document.querySelector(".chat-scroll").getBoundingClientRect();
        return box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1 && box.left >= pane.left - 1 &&
          box.right <= pane.right + 1 && document.querySelector(".dialogue-find [role=status]").textContent ===
          ${JSON.stringify(index + " / " + total)};
      })()`), "Match is missing or out of view: " + index + " of " + total);
    };
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Bridge did not connect");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".desktop-thread"), "Missing test history");
    await click(".desktop-thread");
    await until(() => has('.dialogue-reply-text[data-clipped=true]'), "Long reply did not fold");
    const draft = ".composer textarea";
    await click(draft);
    await cdp("Input.insertText", { text: "草稿里的对照组不参与查找" });
    await evaluate('document.querySelector(".chat-scroll").scrollTop = 180');
    await until(() => has(".dialogue-live button"), "Missing older reading position");
    const before = await evaluate('document.querySelector(".chat-scroll").scrollTop');
    await key("f", "KeyF", 70, 4);
    await until(() => has(field + ":focus"), "Command-F did not open dialogue search");
    await term("对照组");
    await match(1, 3, "对照组");
    await key("Enter", "Enter", 13);
    await match(2, 3, "对照组");
    await capture("01-folded");
    await key("Enter", "Enter", 13);
    await match(3, 3, "对照组");
    await key("Enter", "Enter", 13);
    await match(1, 3, "对照组");
    await key("Enter", "Enter", 13, 8);
    await match(3, 3, "对照组");
    await term("平均提升了");
    await match(1, 1, "平均提升了");
    await term("MeTrIC(1)");
    await match(1, 1, "metric(1)");
    await capture("02-code");
    assert.ok(await evaluate('document.querySelector(".reply-code pre").scrollLeft > 0'));
    await term("没有这样的内容");
    await until(() => evaluate('document.querySelector(".reply-code pre").scrollLeft === 0'), "Code remained horizontally displaced");
    await until(() => evaluate('document.querySelector(".dialogue-find [role=status]").textContent === "无匹配"'), "Missing empty state");
    assert.equal(await has(".dialogue-find button:disabled"), true);
    await key("Escape", "Escape", 27);
    await until(() => has(draft + ":focus"), "Esc did not return to the draft");
    assert.ok(await evaluate('!CSS.highlights.has("dialogue-current") && !document.querySelector("[data-find-active]")'));
    assert.equal(await evaluate('document.querySelector(".composer textarea").value'), "草稿里的对照组不参与查找");
    assert.ok(Math.abs(await evaluate('document.querySelector(".chat-scroll").scrollTop') - before) < 2, "Reading position lost");
    // Crossing into the drawer layout must not open it, even for a frame.
    await key("f", "KeyF", 70, 4);
    await until(() => has(field + ":focus"), "Could not search across a resize");
    await term("对照组");
    await match(1, 3, "对照组");
    await key("Enter", "Enter", 13);
    await match(2, 3, "对照组");
    await evaluate(`(() => {
      window.drawerActivated = false;
      window.drawerWatch = new MutationObserver(() => {
        if (document.querySelector(".chat-shell[inert]")) window.drawerActivated = true;
      });
      window.drawerWatch.observe(document.querySelector(".chat-shell"), { attributes: true, attributeFilter: ["inert"] });
    })()`);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(async () => await has(".app-sidebar.collapsed") && await has(".dialogue-find-trigger:enabled") &&
      await has("html[data-theme=dark]"), "Compact view did not settle");
    assert.equal(await evaluate("window.drawerWatch.disconnect(); window.drawerActivated"), false, "Resize opened the drawer");
    assert.ok(await has(field + ":focus"), "Resize lost the active search");
    await match(2, 3, "对照组");
    await key("Escape", "Escape", 27);
    await until(() => has(draft + ":focus"), "Resize lost the return target");
    await click(".dialogue-find-trigger");
    await until(() => has(field + ":focus"), "Find button did not work");
    await term("对照组");
    await click('.dialogue-find button[aria-label="下一处匹配"]');
    await match(2, 3, "对照组");
    await capture("03-narrow");
    assert.equal(await evaluate('CSS.highlights.get("dialogue-matches")?.size'), 3);
    await click(".reply-format");
    await until(() => has(".dialogue-reply-text[data-find-active=true][data-rich=false] > span"), "Missing searchable source");
    await match(2, 3, "对照组");
    await capture("04-raw");
    await key("f", "KeyF", 70, 4);
    await until(() => has(field + ":focus"), "Command-F did not refocus search");
    assert.deepEqual(await evaluate('(() => {const f=document.querySelector("#dialogue-find-query");return [f.selectionStart,f.selectionEnd]})()'), [0, 3]);
    await click(".reply-format");
    await match(2, 3, "对照组");
    await click('.dialogue-find button[aria-label="关闭查找"]');
    await until(() => has(".dialogue-find-trigger:focus"), "Find trigger lost focus");
    assert.ok(await evaluate('!CSS.highlights.has("dialogue-current") && !CSS.highlights.has("dialogue-matches")'));
    assert.equal(await has(".dialogue-reply-text[data-rich=true][data-clipped=false]"), true, "User expansion was not preserved");
    await click(".dialogue-fold");
    await until(() => evaluate('document.querySelector(".dialogue-reply-text[data-clipped=true]")?.clientHeight < 350'), "Fold not restored");
    await click(".dialogue-find-trigger");
    await term("对照组");
    await click(".new-chat");
    await until(async () => await has(".new-chat:enabled") && !await has(field), "Search leaked into a new draft");
    console.log(JSON.stringify({ matches: 3, wraps: true, clipped: true, rich: true, code: true, resize: true, sent: false }));
  },
});

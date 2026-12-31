import assert from "node:assert/strict";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const titles = ["对照组的实验设计", "复核论文中的消融数据", "分析模型训练日志", "数据集划分与去重",
  "核对评估脚本的统计口径", "整理复现环境", "梳理本周进展", "绘制训练曲线", "推理速度对比", "检查训练配置"];
const lastTitle = "复核实验记录与论文附录中的所有数据集";
await runTeamBrowser({
  fixtureName: "session-rail", captures: process.env.LABPILOT_HISTORY_CAPTURES, appearance: "system",
  onModel() { assert.fail("Browsing existing conversations should not start a model"); },
  async prepareStorage({ storage, project }) {
    const dir = ordinarySessionDir(storage, project);
    await mkdir(dir, { recursive: true });
    for (let i = 0; i < 40; i++) {
      const name = i === 39 ? lastTitle : titles[i] ?? "实验记录 " + (i + 1);
      const date = new Date();
      date.setDate(date.getDate() - (i < 3 ? 0 : i < 5 ? 1 : i - 3));
      date.setHours(19 - i % 3, 42 - i, 0, 0);
      const timestamp = date.toISOString();
      const rows = [
        { type: "session", version: 3, id: "session-" + i, timestamp, cwd: project },
        { type: "model_change", id: "b", parentId: null, timestamp, provider: "local-a", modelId: "fixture-a" },
        { type: "thinking_level_change", id: "c", parentId: "b", timestamp, thinkingLevel: "off" },
        { type: "message", id: "a", parentId: "c", timestamp,
          message: { role: "user", content: [{ type: "text", text: name }], timestamp: date.getTime() } },
      ];
      const path = join(dir, "history-" + i + ".jsonl");
      await writeFile(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
      await utimes(path, date, date);
    }
  },
  async exercise({ cdp, click, has, capture, until, evaluate }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const toggle = ".sidebar-brand button";
    const active = '.desktop-thread[aria-current="page"]';
    await size(1280, 800);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop bridge did not start");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(".desktop-thread") && await has(".new-chat:enabled"), "Missing session index");
    await capture("01-recent");
    const recent = ".launch-recent .launch-session";
    const browse = ".launch-recent header button";
    const recentTitles = () => evaluate(`[...document.querySelectorAll("${recent}")].filter(row =>
      row.getClientRects().length).map(row => row.querySelector("span").textContent)`);
    await until(() => has(recent + ":enabled"), "No recent conversations on the start screen");
    assert.deepEqual(await recentTitles(), titles.slice(0, 3));
    await click(browse);
    await until(() => has(".desktop-palette[open] input:focus"), "Conversation search did not open");
    assert.equal(await evaluate('document.querySelector(".palette-scope button[aria-pressed=true]").textContent'), "对话");
    assert.equal(await evaluate('document.querySelectorAll("#desktop-palette-results [role=option]").length'), 40);
    for (const type of ["rawKeyDown", "keyUp"]) {
      await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    await until(() => has(browse + ":focus"), "Search did not return focus to the start screen");
    const field = ".composer textarea";
    await click(field);
    await cdp("Input.insertText", { text: "先留一份草稿" });
    await until(() => has(".clear-draft"), "The new draft was not recorded");
    await click(recent);
    await until(async () => await has(active) && await has(".new-chat:enabled") &&
      await evaluate('document.querySelector(".user-bubble")?.textContent === "对照组的实验设计"'), "Recent item opened the wrong conversation");
    assert.equal(await evaluate('document.querySelector(".composer textarea").value'), "");
    await click(".new-chat");
    await until(async () => await has(recent + ":enabled") && await evaluate('document.querySelector(".composer textarea").value === "先留一份草稿"'),
      "Browsing a conversation lost the unfinished draft");
    await click(".clear-draft");
    await until(() => has(".research-starters button"), "Clearing a draft did not restore quick actions");
    for (const [width, height, count] of [[700, 492, 0], [710, 700, 1], [760, 740, 2], [1280, 800, 3]]) {
      await size(width, height);
      await until(async () => (await recentTitles()).length === count, "Recent rows did not adapt to " + height);
      assert.deepEqual(await recentTitles(), titles.slice(0, count));
    }
    if (await has(".app-sidebar.collapsed")) await click(toggle);
    await until(() => has(".app-sidebar:not(.collapsed) .desktop-thread"), "Could not restore the desktop sidebar");
    await size(1001, 641);
    await click('.sidebar-bottom button[aria-label="知识库"]');
    await until(() => has(".inspector .knowledge-panel"), "Could not open the inspector");
    for (const height of [641, 492]) {
      await size(1001, height);
      assert.ok(await evaluate(`[...document.querySelectorAll(".research-starters button")].every(button => {
        const box = button.getBoundingClientRect();
        return box.width > 60 && button.scrollWidth <= button.clientWidth + 1 &&
          button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })`), "Narrow columns clipped the quick actions");
      await capture("04-inspector-" + height);
    }
    await click(".inspector-head > button");
    await size(1100, 641);
    await click(".desktop-run-trigger");
    await until(() => has(".desktop-runs[open]"), "Unable to dock the run panel");
    await click(field);
    await cdp("Input.insertText", { text: "一行未发送的实验记录\n".repeat(14) });
    await evaluate(`(async () => {
      const blob = await new Promise(resolve => document.createElement("canvas").toBlob(resolve));
      const images = new DataTransfer();
      images.items.add(new File([blob], "实验图.png", { type: "image/png" }));
      const input = document.querySelector(".composer input[type=file]");
      input.files = images.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await until(() => has(".composer .draft-thumb"), "Missing image attachment");
    for (const height of [641, 711, 791, 821]) {
      await size(1100, height);
      assert.equal(await evaluate(`(() => {
        const pane = document.querySelector(".desktop-dialogue-surface .chat-scroll");
        const project = pane.querySelector(".launcher-project").getBoundingClientRect();
        const last = [...document.querySelectorAll(".launch-session")].filter(row => row.offsetHeight).at(-1);
        return pane.scrollHeight <= pane.clientHeight + 1 && project.top >= pane.getBoundingClientRect().top - 1 &&
          last.getBoundingClientRect().bottom <= innerHeight + 1;
      })()`), true, "The full draft obscured the project or the recent list at " + height);
    }
    await click(".run-panel-close");
    await click(".clear-draft");
    await size(1280, 800);
    assert.equal(await evaluate("document.querySelectorAll('.desktop-thread').length"), 40);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.desktop-project-threads h3')].map(h=>h.textContent)"),
      ["今天", "昨天", "近 7 天", "更早"]);
    await click('.desktop-thread[title="' + lastTitle + '"]');
    await until(async () => await has(active) && await has(".new-chat:enabled") &&
      await evaluate("document.querySelector('.user-bubble')?.textContent===" + JSON.stringify(lastTitle)), "Oldest indexed session did not open");
    const visible = () => evaluate(`(() => {
      const el = document.querySelector('.desktop-thread[aria-current=page]');
      if (!el) return false;
      const box = el.getBoundingClientRect();
      const pane = el.closest('.desktop-project-threads');
      const bounds = pane.getBoundingClientRect();
      return pane.scrollWidth <= pane.clientWidth + 1 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1 &&
        el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })()`);
    await until(visible, "Active session is outside the list");
    await click(".desktop-project-row [aria-expanded]");
    await until(() => has(".desktop-project-threads[hidden]"), "Project did not collapse");
    await click(".desktop-project-row [aria-expanded]");
    await until(visible, "Expanding the project lost the current session");
    await click(toggle);
    await click(toggle);
    await until(visible, "Reopening the rail lost the current session");
    assert.ok(await evaluate("document.querySelector('.desktop-project-threads').scrollTop > 0"), "Selected row unexpectedly reset to the top");
    await capture("02-selected");
    await size(700, 492);
    await until(() => has(".app-sidebar.collapsed"), "Narrow viewport did not collapse");
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await click(toggle);
    await until(() => has(".app-sidebar:not(.collapsed) .desktop-thread"), "Drawer did not open");
    const motion = await evaluate(`(async () => {
      const toggle = document.querySelector(".sidebar-brand button");
      const first = toggle.getBoundingClientRect();
      await Promise.all(document.querySelector(".app-sidebar").getAnimations().map(a => a.finished));
      const last = toggle.getBoundingClientRect();
      return Math.abs(first.x - last.x);
    })()`);
    assert.ok(motion <= 1, "An active sidebar toggle moved " + motion + "px during opening");
    await until(visible, "Active session inaccessible in the compact drawer");
    assert.equal(await evaluate("document.querySelector('.desktop-project-list').scrollWidth <= document.querySelector('.desktop-project-list').clientWidth+1"), true);
    await capture("03-drawer");
    await click(toggle);
    await until(() => has(".app-sidebar.collapsed"), "Clicking the visible toggle did not close the drawer");
    // On Mac a mouse click can leave focus outside a button. Simulate activation without default focus.
    await evaluate('document.querySelector(".composer textarea").focus(); document.querySelector(".sidebar-brand button").click()');
    await until(visible, "The drawer could not be re-opened from the editor");
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    assert.equal(await has(".app-sidebar.collapsed .sidebar-brand button:focus"), true, "Escape did not close the drawer and return focus");
    console.log(JSON.stringify({ sessions: 40, activeVisible: true, restored: true }));
  },
});

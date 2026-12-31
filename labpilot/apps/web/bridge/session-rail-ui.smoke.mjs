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

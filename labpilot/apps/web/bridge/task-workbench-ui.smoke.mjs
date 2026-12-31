import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_WORKBENCH_CAPTURES;
const baseline = process.env.LABPILOT_BASELINE_DIST;
if (captures) await mkdir(captures, { recursive: true });
const prompt = "合成示例：帮我复核验证集准确率";
const reply = "验证集一共 200 条，答对 180 条，准确率是 90%。中文子集缺少单独的正确数，先保留为待核对。";
const draft = "下一步，列出中文子集需要补记的字段。";
let calls = 0;

await runTeamBrowser({
  fixtureName: "task-workbench", appearance: "system", appDist: baseline, captures, allowOrdinaryTools: true,
  onModel() { calls++; return reply; },
  async exercise({ cdp, evaluate, has, click, input, capture, until }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const measure = () => evaluate('(() => { const input = document.querySelector(".composer textarea").getBoundingClientRect(); ' +
      'return { top: Math.round(input.top), width: Math.round(input.width), viewport: innerHeight }; })()');
    const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      const event = { key, code, windowsVirtualKeyCode, modifiers };
      await cdp("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    };
    const rail = ".sidebar-brand button";
    const composer = ".composer textarea";
    const run = ".desktop-run-trigger";
    const drawer = ".desktop-runs:modal";
    const runTitle = "#workbench-run-title";
    const switcher = ".desktop-spaces button:first-child:not(:disabled)";
    const readDraft = () => evaluate('document.querySelector(".composer textarea").value');
    await size(1280, 800);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => has(switcher), "Desktop did not connect");
    await click(switcher);
    await until(() => has(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary dialogue did not open");
    await until(() => has(".new-chat:not(:disabled)"), "New conversation is not available");
    await click(".new-chat");
    await until(() => has(".material-research-entry button:not(:disabled)"), "New task navigation did not settle");
    if (!baseline) await until(() => has(".composer textarea:focus"), "New task did not focus the composer");
    const launchWide = await measure();
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    await capture("01-home-wide");
    if (!baseline) {
      await until(() => has(".research-starters"), "Research starters did not load");
      const choices = await evaluate(`[...document.querySelectorAll(".research-starters button")].map(button => ({
        name: button.getAttribute("aria-label"), hint: button.querySelector("small")?.getBoundingClientRect().height > 0
      }))`);
      assert.deepEqual(choices.map(choice => choice.name), ["梳理项目", "设计实验", "核对结论", "检查代码"]);
      assert.ok(choices.every(choice => choice.hint), "A full-size task is missing its description");
      const expected = ["当前项目", "对照实验", "原始资料", "审查当前项目"];
      for (const [index, term] of expected.entries()) {
        await click(".research-starters button:nth-child(" + (index + 1) + ")");
        await until(async () => (await readDraft()).includes(term) && await has(".composer textarea:focus"),
          "Starter did not prepare an editable draft");
        assert.equal(await has(".research-starters"), false, "A starter could overwrite a draft");
        assert.equal(calls, 0, "Preparing a draft must not call a model");
        assert.ok(Math.abs((await measure()).top - launchWide.top) <= 2, "Filling a draft moved the composer");
        await click(".composer .clear-draft");
        await until(() => has(".research-starters"), "Clearing a draft did not restore starters");
      }
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
      await until(() => has('html[data-theme="light"]'), "Light launch did not render");
      await capture("01b-home-light");
      await size(1280, 568);
      assert.ok(await evaluate(`(() => {
        const view = document.querySelector(".chat-scroll");
        const art = view.querySelector(".research-landscape").getBoundingClientRect();
        return view.scrollHeight <= view.clientHeight + 1 && art.bottom <= view.getBoundingClientRect().bottom + 1;
      })()`), "The launch illustration is clipped at short heights");
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    }

    await size(760, 568);
    // The compact rail closes itself on resize. Clicking its previous coordinates can open the project picker.
    await until(() => has(".app-sidebar.collapsed"), "Compact navigation did not close");
    if (!baseline) {
      assert.equal(await has(".project-popover"), false);
      assert.ok(await evaluate(`[...document.querySelectorAll(".research-starters button")].length === 4 &&
        [...document.querySelectorAll(".research-starters button")].every(button => {
          const box = button.getBoundingClientRect();
          return button.querySelector("small").getBoundingClientRect().height === 0 && box.height >= 33 &&
            button.scrollWidth === button.clientWidth && button.contains(document.elementFromPoint(box.left + 5, box.top + 8));
        })`), "A compact task is missing, clipped or occluded");
    }
    const launchNarrow = await measure();
    await capture("02-home-narrow");
    if (!baseline) {
      assert.ok(launchWide.top >= 200 && launchWide.top < 540, JSON.stringify(launchWide));
      assert.ok(launchNarrow.top >= 130 && launchNarrow.top < 405, JSON.stringify(launchNarrow));
      assert.equal(await has(".launcher-project"), true);
      await click(".material-research-entry button");
      await until(() => has(".material-research[open]"), "Launcher research action did not open its real preview");
      await key("Escape", "Escape", 27);
      await until(() => has(".material-research-entry button:focus"), "Research did not restore launcher focus");
      assert.equal(calls, 0);
    }
    await input(composer, prompt);
    await until(() => has(".composer .send-button:not(:disabled)"), "Task composer did not accept input");
    await click(".composer .send-button");
    await until(() => has(".dialogue-handoff-entry"), "Local response did not finish");
    await input(composer, draft);
    const activeNarrow = await measure();
    const toolbarVisible = () => evaluate('document.querySelector(".composer-bottom").getBoundingClientRect().height >= 39');
    assert.equal(await toolbarVisible(), true, "The active conversation lost its send toolbar");
    await capture("03-active-narrow");

    await size(1280, 800);
    if (await has('.sidebar-brand button[aria-expanded="false"]')) await click(rail);
    await until(() => has('.desktop-thread[aria-current="page"]'), "Saved task was not found in the current project");
    const activeWide = await measure();
    await capture("04-active-wide");
    if (!baseline) {
      assert.ok(activeWide.top - launchWide.top >= 150, "Active composer did not dock at the bottom");
      assert.ok(activeNarrow.top - launchNarrow.top >= 75, "Compact active composer did not dock at the bottom");
      assert.equal(await has('.desktop-thread[aria-current="page"] time[datetime]'), true);
      await click(run);
      await until(() => has(".desktop-runs[open]"), "Run panel did not open");
      assert.equal(await has(drawer), false);
      await click(composer);
      assert.equal(await toolbarVisible(), true, "The dock obscured the send toolbar");
      assert.equal(await readDraft(), draft);
      await capture("05-docked-wide");

      await size(760, 568);
      await until(() => has(drawer), "On resize, run panel did not become a modal drawer");
      await until(() => has(runTitle + ":focus"), "Drawer focus did not move into the panel");
      for (let i = 0; i < 6; i++) await key("Tab", "Tab", 9);
      assert.equal(await evaluate('document.querySelector(".desktop-runs").contains(document.activeElement)'), true);
      await capture("06-drawer-narrow");
      await key("Escape", "Escape", 27);
      await until(() => has(run + ":focus"), "Closing the drawer did not restore focus");
      assert.equal(await readDraft(), draft);
      if (await has('.sidebar-brand button[aria-expanded="true"]')) await click(rail);
      await click(".desktop-spaces button:nth-child(2)");
      await until(() => has(".desktop-team-surface:not([hidden])"), "Team did not open from the compact workbench");
      assert.equal(await has(".desktop-dialogue-surface[hidden]"), true);
      await click(switcher);
      await until(() => has(".desktop-dialogue-surface:not([hidden])"), "Ordinary dialogue did not reopen");
      await until(async () => await readDraft() === draft, "Team switch lost the ordinary draft");
    }
    assert.equal(calls, 1);
    console.log(JSON.stringify({ launchWide, launchNarrow, activeWide, activeNarrow, calls, dockAndDrawer: !baseline, teamDraftIsolation: !baseline }));
  },
});

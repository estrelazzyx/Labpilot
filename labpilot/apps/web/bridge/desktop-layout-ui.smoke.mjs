import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_LAYOUT_CAPTURES;
const baseline = process.env.LABPILOT_BASELINE_DIST;
if (captures) await mkdir(captures, { recursive: true });
const title = "跨项目资料的样本口径和独立复核记录".repeat(6);
const answer = "合成复核记录仅用于布局验收。\n" + "无断点原始标识".repeat(120) + "\n" + "这条长回复必须能够折叠。\n".repeat(5);
let calls = 0;
await runTeamBrowser({
  fixtureName: "desktop-layout", appDist: baseline, captures, appearance: "system", allowOrdinaryTools: true,
  onModel() { calls++; return answer; },
  async exercise({ cdp, evaluate, click, input, capture, until, has }) {
    const metrics = () => evaluate(`(() => {
      const find = selector => document.querySelector(selector);
      const rect = selector => find(selector).getBoundingClientRect();
      const title = rect(".workbench-location h1");
      const bar = rect(".header-actions");
      const composer = rect(".composer");
      const view = rect(".chat-scroll");
      const research = rect(".material-research-entry button");
      const bubble = find(".user-bubble");
      const rows = Array.from(document.querySelectorAll(".message-list > .message"), node => node.getBoundingClientRect());
      return { viewport: innerWidth, headerActionsRight: Math.round(bar.right), titleWidth: Math.round(title.width),
        transcriptHeight: Math.round(view.height), composerBottom: Math.round(composer.bottom),
        researchInComposer: research.top >= composer.top - 1 && research.bottom <= composer.bottom + 1,
        researchBounds: [Math.round(research.top), Math.round(research.bottom), Math.round(composer.top), Math.round(composer.bottom)],
        scrollFits: document.documentElement.scrollWidth <= innerWidth,
        userTextFits: bubble.scrollWidth <= bubble.clientWidth + 1,
        fullyVisibleMessages: rows.filter(row => row.top >= view.top - 1 && row.bottom <= view.bottom + 1).length };
    })()`);
    const resize = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const theme = async name => {
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: name }] });
      await until(() => evaluate("document.documentElement.dataset.theme === " + JSON.stringify(name)), "System appearance did not apply");
    };
    const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      const event = { key, code, windowsVirtualKeyCode, modifiers };
      await cdp("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    };
    await resize(1280, 800);
    await theme("light");
    const dialogue = ".desktop-spaces button:first-child";
    await until(() => has(dialogue + ":not(:disabled)"), "Desktop shell failed to connect");
    await click(dialogue);
    await until(() => has(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary view did not open");
    await input(".composer textarea", title);
    await until(() => has(".composer .send-button:not(:disabled)"), "Ordinary composer was not ready");
    await click(".composer .send-button");
    await until(() => has(".dialogue-fold[aria-expanded=false]"), "Long reply not folded");
    await input(".composer textarea", "下一步：核对第二份合成来源");
    await capture("01-wide-light");
    const wide = await metrics();

    await resize(760, 568);
    // Resizing already collapses the rail. Another click can reopen it or hit the project picker.
    await until(() => has(".app-sidebar.collapsed"), "The narrow rail did not close");
    assert.equal(await has(".project-popover, .desktop-sidebar-scrim"), false, "Resizing opened a menu");
    await capture("02-narrow-light");
    const narrow = await metrics();
    await theme("dark");
    await capture("03-narrow-dark");
    await resize(360, 568);
    await capture("04-compact-dark");
    const compact = await metrics();
    const picker = '.workbench-path button[aria-label="选择项目"]';
    await click(picker);
    await until(() => has(".project-popover"), "Project picker did not open");
    const projectPopoverRight = await evaluate('Math.round(document.querySelector(".project-popover").getBoundingClientRect().right)');
    await capture("05-compact-project-picker");
    await key("Escape", "Escape", 27);
    await until(async () => !await has(".project-popover"), "Project picker did not close");
    if (!baseline) {
      assert.ok(projectPopoverRight <= compact.viewport, "Project picker extends past the window");
      assert.equal(await has('.app-sidebar.collapsed .new-chat:not(:disabled)'), true);
      for (const measured of [wide, narrow, compact]) {
        assert.ok(measured.headerActionsRight <= measured.viewport, JSON.stringify(measured));
        assert.ok(measured.titleWidth >= 80, JSON.stringify(measured));
        assert.ok(measured.scrollFits && measured.userTextFits && measured.researchInComposer, JSON.stringify(measured));
        assert.ok(measured.composerBottom <= (measured.viewport === 1280 ? 800 : 568), JSON.stringify(measured));
      }
      await click(".sidebar-brand button");
      await until(() => has(".desktop-sidebar-scrim"), "Compact sidebar drawer did not open");
      assert.equal(await has("main.chat-shell[inert]"), true);
      await key("Escape", "Escape", 27);
      assert.equal(await has(".desktop-sidebar-scrim"), false);
      assert.equal(await evaluate('document.activeElement === document.querySelector(".sidebar-brand button")'), true);
      await evaluate('document.querySelector(".composer textarea").focus()');
      await key("k", "KeyK", 75, 2);
      await until(() => has(".desktop-palette[open] input:focus"), "Palette did not focus its search");
      await key("ArrowDown", "ArrowDown", 40);
      await until(() => has('#desktop-result-1[aria-selected="true"]'), "Palette did not advance selection");
      await key("ArrowUp", "ArrowUp", 38);
      await until(() => has('#desktop-result-0[aria-selected="true"]'), "Palette did not return to its first result");
      await key("Escape", "Escape", 27);
      await until(() => has(".composer textarea:focus"), "Palette did not restore composer focus");
      await click(".material-research-entry button");
      await until(() => has(".material-research[open]"), "Material entry did not open");
      await key("Escape", "Escape", 27);
      await until(() => has(".material-research-entry button:focus"), "Research did not restore focus");
      await click(".desktop-run-trigger");
      await until(() => has(".desktop-runs[open]"), "Run Center did not open");
      await click(".run-panel-close");
      await until(async () => !await has(".desktop-runs"), "Run Center did not close");
      assert.equal(await evaluate('document.querySelector(".composer textarea").value'), "下一步：核对第二份合成来源");
      await until(() => has('.dialogue-fold[aria-expanded="false"]'), "Run Center did not preserve reply folding");
      await key("k", "KeyK", 75, 2);
      await until(() => has(".desktop-palette[open] input:focus"), "Command search did not reopen");
      await capture("06-commands");
      await cdp("Input.insertText", { text: "unmatched-query-4825" });
      await until(() => has(".palette-empty"), "Empty search did not appear");
      assert.equal(await evaluate('document.querySelector(".desktop-palette [role=status]").textContent'), "0 项结果");
      await click(".palette-clear");
      await until(async () => await has(".desktop-palette input:focus") && await has("#desktop-result-0"), "Clearing did not restore results");
      assert.equal(await evaluate('document.querySelector(".desktop-palette input").value'), "");
      await click(".palette-scope button:last-child");
      await until(() => has('.desktop-palette input[aria-label="输入要切换的项目名称"]:focus'), "Project scope was not announced");
      await click(".palette-scope button:first-child");
      await until(() => has('#desktop-result-0[aria-selected="true"]'), "The first result was not selected");
      assert.ok(await evaluate(`(() => {
        const dialog = document.querySelector(".desktop-palette");
        return dialog.scrollWidth <= dialog.clientWidth + 1 &&
          dialog.querySelector("footer").getBoundingClientRect().bottom <= innerHeight;
      })()`), "Palette controls overflow a compact window");
      await key("Escape", "Escape", 27);
      await until(async () => !await has(".desktop-palette[open]"), "Command search did not close");
    }
    assert.equal(calls, 1);
    console.log(JSON.stringify({ wide, narrow, compact, projectPopoverRight, calls, keyboardAndDraftChecks: !baseline }));
  },
});

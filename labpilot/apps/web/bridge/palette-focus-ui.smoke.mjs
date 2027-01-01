import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "palette-delayed-frame",
  onModel() { assert.fail("Navigating the palette cannot call a model"); },
  async exercise({ click, has, evaluate, until, cdp }) {
    await until(() => has(".team-empty .team-template-open:enabled"), "No team template");
    await click(".team-empty .team-template-open");
    await until(() => has('[aria-label="数据审查模板模型"]'), "Missing template");
    await click(".team-research-template button[type=submit]");
    const menu = '.team-session-menu [aria-label="会话菜单"]';
    const actions = ".team-session-actions";
    const field = ".team-draft textarea";
    await until(async () => await has(menu) && await has(field + ":enabled"), "Missing team view");
    const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
    };
    const deferClose = async (panel, close) => {
      // WebKit can suspend animation frames when a window is covered. Keep only this close's
      // frames pending, then let the person interact with the conversation before they arrive.
      await evaluate(`(() => {
        const previous = window.requestAnimationFrame;
        const queue = [];
        window.requestAnimationFrame = cb => queue.push(cb);
        window.resumeFrames = () => {
          window.requestAnimationFrame = previous;
          window.flushFrames = () => { for (const run of queue.splice(0)) run(performance.now()); };
        };
      })()`);
      await close();
      await until(async () => !await has(panel), panel + " did not close");
      await evaluate("window.resumeFrames()");
    };
    const openAndClose = async (restorePrior = false) => {
      await click(field);
      await key("k", "KeyK", 75, 4);
      await until(() => has(".desktop-palette[open] input:focus"), "Palette not focused");
      // WebKit restores the previously focused element from dialog.close(), even
      // when React has detached the dialog and a different target was requested.
      if (restorePrior) await evaluate(`(() => {
        const dialog = document.querySelector(".desktop-palette");
        const previous = document.querySelector(".workspace-tools summary");
        const close = dialog.close.bind(dialog);
        dialog.close = () => {
          close();
          previous.focus();
          window.priorFocusRestored = document.activeElement === previous;
        };
      })()`);
      await deferClose(".desktop-palette", () => key("Escape", "Escape", 27));
    };
    await openAndClose();
    await click(menu);
    await until(() => has(actions), "Menu did not open");
    assert.ok(await has(menu + ":focus"));
    await evaluate("window.flushFrames()");
    assert.ok(await has(menu + ":focus") && await has(actions), "Delayed palette focus closed the session menu");
    await key("Escape", "Escape", 27);
    await until(async () => !await has(actions), "Menu did not close");
    await openAndClose();
    await click(menu);
    await until(() => has(actions), "Menu did not reopen");
    await click(actions + " button:nth-last-child(3)");
    await until(() => has(actions + " input:focus"), "Missing title editor");
    await evaluate("window.flushFrames()");
    assert.ok(await has(actions + " input:focus"), "A pending frame dismissed the title editor");
    await key("Escape", "Escape", 27);
    await until(async () => !await has(actions), "Rename did not close");
    await openAndClose(true);
    assert.equal(await evaluate("window.priorFocusRestored"), true, "Dialog cleanup did not restore prior focus");
    assert.ok(await has(field + ":focus"), "Closing the palette left the draft waiting for a frame");
    await evaluate("window.flushFrames()");
    await until(() => has(field + ":focus"), "Normal dismissal did not restore focus");
    for (const [trigger, panel, close] of [
      [".project-work-trigger", ".project-work", '[aria-label="关闭项目交付物"]'],
      [".desktop-run-trigger", ".desktop-runs", ".run-panel-close"],
    ]) {
      await click(trigger);
      await until(() => has(panel + "[open]"), panel + " did not open");
      await deferClose(panel, () => click(close));
      await click(menu);
      await until(() => has(actions), "Missing session actions after closing " + panel);
      await evaluate("window.flushFrames()");
      assert.ok(await has(menu + ":focus") && await has(actions), panel + " took focus back from the session menu");
      await key("Escape", "Escape", 27);
      await until(async () => !await has(actions), "Menu did not close");
      await click(trigger);
      await until(() => has(panel + "[open]"), panel + " did not reopen");
      await deferClose(panel, () => click(close));
      assert.ok(await has(trigger + ":focus"), panel + " waited for an animation frame to return focus");
      await evaluate("window.flushFrames()");
      await until(() => has(trigger + ":focus"), panel + " did not restore focus");
    }
    console.log(JSON.stringify({ sessionMenuKept: true, renameKept: true, restored: true, panels: 3, modelCalls: 0 }));
  },
});

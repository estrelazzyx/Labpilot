import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const text = "新建窗口完成后输入的草稿";
await runTeamBrowser({
  fixtureName: "draft-navigation", observeSockets: true,
  onModel() { assert.fail("Changing drafts must not send a prompt"); },
  async exercise({ cdp, click, evaluate, has, until }) {
    const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop connection");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(field) && await has(".new-chat:enabled"), "Ordinary conversation not ready");

    // Observe the actual transition, without assuming how long the local RPC takes to launch.
    await evaluate(`(() => {
      const start = document.querySelector(".new-chat");
      const observer = new MutationObserver(() => {
        if (!start.disabled) return;
        observer.disconnect();
        const input = document.querySelector(".composer textarea");
        const starter = document.querySelector(".research-starters button");
        const hit = el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        };
        input.focus();
        window.switchState = { focused: document.activeElement === input, editable: hit(input), starter: !!starter && hit(starter) };
      });
      observer.observe(start, { attributes: true, attributeFilter: ["disabled"] });
    })()`);
    await click(".new-chat");
    await until(() => evaluate("!!window.switchState"), "Missed the navigation transition");
    assert.deepEqual(await evaluate("window.switchState"), { focused: false, editable: false, starter: false });
    await until(async () => await has(".new-chat:enabled") && await has(field + ":focus"), "Draft did not receive focus");
    assert.equal(await evaluate('window.__labpilotTestSockets.commands.includes("desktop_draft_put")'), false);

    await cdp("Input.insertText", { text });
    await until(() => evaluate('window.__labpilotTestSockets.commands.includes("desktop_draft_put")'), "Draft not submitted");
    await click(".desktop-spaces button:nth-child(2)");
    await until(() => has('.desktop-spaces button:nth-child(2)[aria-pressed="true"]:enabled'), "Cannot switch to team");
    await click(".desktop-spaces button:first-child");
    await until(() => has(field), "Cannot return to ordinary chat");
    const previous = await evaluate("performance.timeOrigin");
    await cdp("Page.reload");
    await until(() => evaluate("performance.timeOrigin !== " + previous + " && document.querySelector('.composer textarea')?.value === " + JSON.stringify(text)), "Draft not restored on reload");
    assert.equal(await has(".composer-notice"), false);
    console.log(JSON.stringify({ guardedDuringSwitch: true, focusAfterReady: true, restoredAfterReload: true }));
  },
});

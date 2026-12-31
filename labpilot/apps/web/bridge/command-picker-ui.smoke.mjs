import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "command-picker", captures: process.env.LABPILOT_COMMAND_PICKER_CAPTURES,
  appearance: "system", observeSockets: true, allowOrdinaryTools: true,
  onModel() { assert.fail("Completing a command must not send it"); },
  async prepareStorage({ pi }) {
    const prompts = join(pi, "prompts");
    await mkdir(prompts, { recursive: true });
    for (let n = 0; n < 12; n++) {
      const name = "review-" + (n + 1).toString().padStart(2, "0");
      await writeFile(join(prompts, name + ".md"),
        "---\ndescription: 核对第 " + (n + 1) + " 组实验的指标与对照条件\n---\n请核对该组。\n");
    }
  },
  async exercise({ cdp, click, input, has, capture, until, evaluate }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode, modifiers });
    };
    const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
    const value = () => evaluate('document.querySelector(".composer textarea").value');
    const menu = ".composer .slash-menu";
    const selected = () => evaluate('document.querySelector(".slash-menu [aria-selected=true] code")?.textContent');
    await size(1280, 800);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No bridge");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(field) && await has(".new-chat:enabled"), "Draft not ready");
    await click(field);
    await input(field, "/review-");
    await until(() => has(menu + " [role=option]"), "No prompt templates");
    await capture("01-commands");
    const choices = await evaluate('[...document.querySelectorAll(".slash-menu code")].map(el => el.textContent)');
    assert.equal(choices.length, 12, "Missing loaded templates");
    assert.equal(await selected(), choices[0]);
    await key("ArrowUp", 38);
    assert.equal(await selected(), choices.at(-1));
    const visible = () => evaluate(`(() => {
      const row = document.querySelector(".slash-menu [aria-selected=true]");
      const box = row.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const field = document.querySelector(".composer textarea");
      const menu = document.querySelector(".slash-menu");
      const area = menu.getBoundingClientRect();
      return row.contains(top) && area.top >= 0 && area.bottom <= innerHeight &&
        field.getAttribute("aria-activedescendant") === row.id && document.activeElement === field &&
        menu.scrollWidth <= menu.clientWidth + 1;
    })()`);
    assert.ok(await visible(), "Last template is hidden");
    await size(700, 492);
    await until(() => has(".app-sidebar.collapsed"), "Rail did not collapse");
    assert.ok(await visible(), "Resizing hid the active template");
    await key("Tab", 9);
    assert.equal(await value(), choices.at(-1) + " ");
    assert.equal(await has(menu), false);
    assert.ok(await has(field + ":focus"));
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => has('html[data-theme="dark"]'), "Dark theme not ready");
    await input(field, "/review-");
    await until(() => has(menu), "Cannot reopen compact picker");
    await key("ArrowDown", 40);
    assert.equal(await selected(), choices[1]);
    assert.ok(await visible(), "Compact picker obscured");
    await capture("02-compact");
    for (const composing of [true, false]) {
      await evaluate('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, isComposing: ' + composing + ' }))');
      assert.equal(await value(), "/review-");
    }
    await key("Enter", 13);
    assert.equal(await value(), choices[1] + " ");
    await input(field, "/review");
    await until(() => has(menu), "No results after typing again");
    await key("Escape", 27);
    assert.equal(await value(), "/review");
    assert.equal(await has(menu), false);
    await input(field, "/review-1");
    await until(() => has(menu), "Changing the query should reopen results");
    assert.equal(await selected(), choices.find(name => name.startsWith("/review-1")));
    await click(menu + " [role=option]");
    assert.equal(await value(), choices.find(name => name.startsWith("/review-1")) + " ");
    await input(field, "/");
    await until(() => has(menu), "All commands missing");
    await click(".composer-options .option");
    assert.equal(await has(menu), false, "Blur left two menus open");
    await key("Escape", 27);
    await click(field);
    await input(field, "/review-");
    await until(() => has(menu), "Menu did not return on refocus");
    const newline = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 };
    await cdp("Input.dispatchKeyEvent", { ...newline, type: "keyDown", text: "\r", unmodifiedText: "\r" });
    await cdp("Input.dispatchKeyEvent", { ...newline, type: "keyUp" });
    assert.ok((await value()).includes("\n"), "Shift+Enter did not add a newline");
    assert.equal(await has(menu), false);
    assert.equal(await evaluate('window.__labpilotTestSockets.commands.includes("prompt")'), false);
    console.log(JSON.stringify({ choices: choices.length, arrowKeys: true, tab: true, escape: true, noSend: true }));
  },
});

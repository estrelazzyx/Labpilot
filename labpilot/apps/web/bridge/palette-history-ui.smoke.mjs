import assert from "node:assert/strict";
import { mkdir, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "palette-history", captures: process.env.LABPILOT_PALETTE_HISTORY_CAPTURES,
  onModel() { assert.fail("Search navigation should not submit a prompt"); },
  async prepareStorage({ storage, project }) {
    const dir = ordinarySessionDir(storage, project);
    await mkdir(dir, { recursive: true });
    for (let i = 1; i <= 40; i++) {
      const stamp = new Date(Date.now() - 60000 * i);
      const timestamp = stamp.toISOString();
      const file = join(dir, "item-" + i + ".jsonl");
      const lines = [
        { type: "session", version: 3, id: "item-" + i, timestamp, cwd: project },
        { type: "message", id: "a", parentId: null, timestamp,
          message: { role: "user", content: [{ type: "text", text: "实验记录 " + i }], timestamp: stamp.getTime() } },
      ];
      await writeFile(file, lines.map(item => JSON.stringify(item)).join("\n") + "\n");
      await utimes(file, stamp, stamp);
    }
  },
  async exercise({ cdp, until, click, capture, evaluate, has }) {
    const key = async (key, windowsVirtualKeyCode) => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode });
    };
    const current = () => evaluate(`(() => {
      const result = document.querySelector("#desktop-palette-results [aria-selected=true]");
      if (!result) return "";
      const box = result.getBoundingClientRect();
      const pane = result.parentNode.getBoundingClientRect();
      return box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1 ? result.querySelector("strong").textContent : "";
    })()`);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await until(() => has(".desktop-spaces button:enabled[aria-pressed]"), "Desktop not connected");
    await click(".workbench-search");
    await until(() => has(".desktop-palette input:focus"), "Search did not open");
    await click(".palette-scope button:nth-child(2)");
    await until(() => has("#desktop-result-0"), "No sessions found");
    await capture("01-results");
    assert.equal(await evaluate('document.querySelectorAll("#desktop-palette-results [role=option]").length'), 40);
    await key("ArrowUp", 38);
    await until(async () => await current() === "实验记录 40", "ArrowUp could not wrap to the last session");
    await key("PageUp", 33);
    await until(async () => {
      const title = await current();
      return title && title !== "实验记录 40" && title !== "实验记录 39";
    }, "PageUp did not advance by a page");
    await key("PageDown", 34);
    await until(async () => await current() === "实验记录 40", "PageDown lost the last session");
    await capture("02-last");
    await key("ArrowDown", 40);
    await until(async () => await current() === "实验记录 1", "Did not wrap to the start");
    await evaluate('document.getElementById("desktop-palette-results").scrollTop=9999');
    await cdp("Input.insertText", { text: "实验记录" });
    await until(async () => await current() === "实验记录 1", "Editing a search left the first result out of view");
    await key("ArrowUp", 38);
    await key("Enter", 13);
    await until(async () => await evaluate('document.querySelector(".user-bubble")?.textContent === "实验记录 40"'), "Wrong session opened");
    assert.equal(await has(".desktop-palette[open]"), false);
    console.log(JSON.stringify({ matches: 40, pageKeys: true, openedLast: true }));
  },
});

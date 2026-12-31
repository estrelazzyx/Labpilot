import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "settings-from-appearance", observeSockets: true,
  onModel() { assert.fail("Opening settings must not call a model"); },
  async exercise({ click, has, evaluate, until }) {
    const reads = () => evaluate('window.__labpilotTestSockets.commands.filter(c => c === "get_usage_stats").length');
    const open = async () => {
      await click(".workspace-tools summary");
      await click(".workspace-tool-list button:last-child");
      await until(() => has('.settings-dialog[open] [aria-label="颜色模式"]'), "No appearance page");
    };
    const go = async label => {
      const index = await evaluate('Array.from(document.querySelectorAll(".settings-nav")).findIndex(b => b.textContent.trim() === ' + JSON.stringify(label) + ')');
      assert.ok(index >= 0, label);
      await click(".settings-sidebar .settings-nav:nth-of-type(" + (index + 2) + ")");
      await until(() => evaluate('document.querySelector(".settings-heading h1")?.textContent === '+ JSON.stringify(label)), "Missing page " + label);
    };
    const back = async () => {
      await click(".settings-back");
      await until(async () => !await has(".settings-dialog[open]"), "Settings did not close");
    };
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop bridge");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Not in ordinary chat");
    const initial = await reads();
    await open();
    await back();
    assert.equal(await reads(), initial, "Theme-only visits should not scan session files");
    await open();
    await go("使用统计");
    await until(async () => await reads() === initial + 1, "Opening usage from appearance never loaded data");
    await until(() => evaluate('document.querySelector(".stat-card strong")?.textContent === "0"'), "Empty session should report zero");
    await go("模型设置");
    await until(() => has(".provider-row.active:not(.add)"), "Model list never loaded");
    await go("外观");
    await go("使用统计");
    assert.equal(await reads(), initial + 1, "Changing pages repeated the scan");
    await back();
    await click('.sidebar-bottom [aria-label="设置"]');
    await until(async () => await reads() === initial + 2, "Reopening from sidebar did not refresh");
    await back();
    assert.equal(await reads(), initial + 2);
    console.log(JSON.stringify({ appearanceOnly: 0, acrossPages: 1, afterReopen: 2 }));
  },
});

import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "inspector-tabs", captures: process.env.LABPILOT_INSPECTOR_CAPTURES, appearance: "system",
  onModel() { assert.fail("Inspecting the workspace must not call a model"); },
  async exercise({ cdp, click, has, until, evaluate, capture }) {
    const entry = '.sidebar-bottom button[aria-label="知识库"]';
    const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ["rawKeyDown", "keyUp"])
        await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode, modifiers });
    };
    const contrast = selector => evaluate(`(() => {
      const luminance = color => color.match(/[\\d.]+/g).slice(0, 3).map(channel => {
        const value = Number(channel) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
      const node = document.querySelector(${JSON.stringify(selector)});
      let parent = node;
      while (getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement;
      const a = luminance(getComputedStyle(node).color), b = luminance(getComputedStyle(parent).backgroundColor);
      return (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
    })()`);
    const focused = tab => until(async () => await has("#inspector-tab-" + tab + "[aria-selected=true]:focus") &&
      await has("#inspector-panel-" + tab) &&
      await evaluate('[...document.querySelectorAll(".inspector [role=tab]")].filter(tab => tab.tabIndex === 0).length === 1'),
      "Expected the active tab to be focused: " + tab);
    const ratios = [];
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Bridge did not start");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(".desktop-dialogue-surface:not([hidden]) .composer textarea") && await has(".new-chat:enabled"), "No ordinary dialogue");
    for (const [theme, width, height] of [["light", 700, 492], ["dark", 1280, 820]]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await until(() => has("html[data-theme=" + theme + "]"), "Appearance did not switch");
      if (width === 700) await until(() => has(".app-sidebar.collapsed"), "Sidebar did not collapse");
      await click(entry);
      await until(() => has(".knowledge-panel"), "No knowledge panel");
      const ratio = await contrast("#inspector-tab-knowledge");
      assert.ok(ratio >= 4.5, theme + " selected tab contrast was " + ratio);
      ratios.push(ratio.toFixed(2));
      await focused("knowledge");
      await capture("knowledge-" + theme);
      const layout = () => evaluate(`Array.from(document.querySelectorAll(".inspector-tabs button"), button => {
        const {x,y,width,height} = button.getBoundingClientRect();
        return [x,y,width,height];
      })`);
      const positions = await layout();
      await key("ArrowLeft", 37);
      await focused("context");
      await until(() => has(".inspector-control label"), "No context controls");
      for (const text of [".context-heading span", ".inspector-card strong", ".inspector-card span", ".inspector-control label", ".inspector-control .option", "#inspector-tab-git"])
        assert.ok(await contrast(text) >= 4.5, text + " is hard to read in " + theme);
      await capture("context-" + theme);
      await click(".inspector-control .option");
      await until(() => has(".inspector-control .dropdown"), "No model options");
      await key("Escape", 27);
      assert.ok(await has("#inspector-panel-context") && !await has(".inspector-control .dropdown"), "Esc closed both layers");
      await click("#inspector-tab-context");
      await key("ArrowLeft", 37);
      await focused("git");
      await until(() => has(".desktop-git"), "Missing Git panel");
      assert.deepEqual(await layout(), positions, "Git changed the position of the tab bar");
      await key("ArrowRight", 39);
      await focused("context");
      await key("End", 35);
      await focused("git");
      await key("Home", 36);
      await focused("context");
      await key("ArrowRight", 39, 2);
      await focused("context");
      await key("Escape", 27);
      await until(() => has(entry + ":focus"), "Esc did not restore the knowledge trigger");
      await click(".workspace-tools summary");
      await click('.workspace-tool-list button[aria-label="打开上下文"]');
      await focused("context");
      await click(".inspector-head > button");
      await until(() => has(".workspace-tools summary:focus"), "Close did not restore the tools button");
    }
    console.log(JSON.stringify({ themes: 2, ratios, keyboard: true }));
  },
});

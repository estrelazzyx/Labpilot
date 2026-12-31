import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_THEME_CAPTURES;
const baseline = process.env.LABPILOT_BASELINE_DIST;
if (captures) await mkdir(captures, { recursive: true });
const prompt = "合成示例：帮我复核验证集准确率";
const reply = "验证集共 200 条，答对 180 条，准确率是 90%。\n\n中文子集有 60 条，但没有单独记录答对数。汇报里可以给出总体验证结果，中文子集应标为待补数据。";
const draft = "下一步，列出中文子集需要补记的字段。";
let calls = 0;

await runTeamBrowser({
  fixtureName: "workbench-theme", appearance: "system", appDist: baseline, captures, allowOrdinaryTools: true,
  onModel() { calls++; return reply; },
  async exercise({ cdp, evaluate, has, click, input, capture, until }) {
    const composer = ".composer textarea";
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const emulate = theme => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    const applied = (mode, theme) => evaluate('document.documentElement.dataset.appearance === ' + JSON.stringify(mode) +
      ' && document.documentElement.dataset.theme === ' + JSON.stringify(theme));
    const readPalette = () => evaluate(`(() => {
      const read = selector => {
        const node = document.querySelector(selector);
        const style = getComputedStyle(node);
        return [style.color, style.backgroundColor];
      };
      const workbench = read(".chat-shell");
      const sidebar = read(".app-sidebar");
      const bubble = read(".user-bubble");
      const editor = read(".composer");
      const cta = read(".send-button");
      const nav = read('.desktop-spaces button[aria-pressed="true"]');
      const hint = read(".composer-hint")[0];
      const canvas = document.createElement("canvas").getContext("2d");
      const normalized = value => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = value.trim();
        canvas.fillRect(0, 0, 1, 1);
        return "#" + Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3), channel => channel.toString(16).padStart(2, "0")).join("");
      };
      const lum = value => {
        const hex = normalized(value);
        const values = hex.match(/[\\da-f]{2}/gi).map(x => parseInt(x, 16) / 255);
        return values.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      };
      const contrast = ([text, bg]) => {
        const values = [lum(text), lum(bg)].sort((a,b) => b - a);
        return Number(((values[0] + 0.05) / (values[1] + 0.05)).toFixed(2));
      };
      return { page: normalized(workbench[1]), side: normalized(sidebar[1]), input: normalized(editor[1]), action: normalized(cta[1]),
        contrast: Object.fromEntries(Object.entries({ workbench, sidebar, bubble, editor, cta, nav, hint: [hint, workbench[1]] })
          .map(([key, pair]) => [key, contrast(pair)])) };
    })()`);
    await size(1280, 800);
    await emulate("light");
    await until(() => applied("system", "light"), "System light did not apply");
    const switcher = '.desktop-spaces button:first-child:not(:disabled)';
    await until(() => has(switcher), "Bridge did not connect");
    await click(switcher);
    await until(() => has(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary dialogue did not open");
    await input(composer, prompt);
    await until(() => has(".composer .send-button:not(:disabled)"), "Send was not available");
    await click(".composer .send-button");
    await until(() => has(".dialogue-handoff-entry"), "Local response did not finish");
    await input(composer, draft);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    const light = await readPalette();
    await capture("01-wide-light");

    await emulate("dark");
    await until(() => applied("system", "dark"), "System dark did not apply");
    const dark = await readPalette();
    await capture("02-wide-dark");
    await size(760, 568);
    await until(() => has(".app-sidebar.collapsed"), "The theme view did not enter compact navigation");
    await capture("03-narrow-dark");
    await emulate("light");
    await until(() => applied("system", "light"), "System light did not return");
    await capture("04-narrow-light");

    if (!baseline) {
      for (const [name, measured] of Object.entries({ light, dark })) {
        assert.ok(Object.values(measured.contrast).every(value => value >= 4.5), name + " " + JSON.stringify(measured));
      }
      assert.deepEqual([light.page, light.side, light.input, light.action], ["#ffffff", "#f6f7f9", "#ffffff", "#4b42cf"]);
      assert.deepEqual([dark.page, dark.side, dark.input, dark.action], ["#15161b", "#191a22", "#202127", "#5556d7"]);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);

      // Chromium exercises the real settings UI with a test-only native preferences adapter.
      await evaluate('window.__savedModes = []; window.webkit = { messageHandlers: { saveAppearance: { postMessage: mode => { window.__savedModes.push(mode); return Promise.resolve(true); } } } }');
      await click('.sidebar-bottom button[aria-label="设置"]');
      const settings = ".settings-dialog[open]";
      await until(() => has(settings), "Settings did not open");
      await evaluate('Array.from(document.querySelectorAll(".settings-nav")).find(button => button.textContent.trim() === "外观").click()');
      await until(() => has('.swatches [aria-label="靛蓝强调色"][aria-pressed="true"]'), "Default accent is not selected");
      await click('.swatches [aria-label="蓝色强调色"]');
      assert.equal(await evaluate('localStorage.getItem("labpilot.accent")'), "blue");
      await click('.swatches [aria-label="靛蓝强调色"]');
      const modes = ".segmented[aria-label=颜色模式]";
      await click(modes + " button:nth-child(3)");
      await until(() => applied("dark", "dark"), "Explicit dark did not apply");
      await click(modes + " button:nth-child(2)");
      await until(() => applied("light", "light"), "Explicit light did not apply");
      await emulate("dark");
      assert.equal(await applied("light", "light"), true);
      await click(modes + " button:first-child");
      await until(() => applied("system", "dark"), "Following the system did not resume");
      assert.deepEqual(await evaluate("window.__savedModes"), ["dark", "light", "system"]);
      await capture("05-appearance-settings");
      const sizes = () => evaluate(`[".user-bubble", ".assistant-message"].map(s => getComputedStyle(document.querySelector(s)).fontSize)`);
      const font = '.settings-dialog [aria-label="消息字号"]';
      await click(font);
      await evaluate('document.querySelector(\'.settings-dialog [aria-label="消息字号"]\').select()');
      await cdp("Input.insertText", { text: "19" });
      await until(() => evaluate('localStorage.getItem("labpilot.messageFont") === "19"'), "Font selection was not saved");
      assert.deepEqual(await sizes(), ["19px", "19px"], "Both sides of the chat must respect the reading preference");
      await evaluate('Array.from(document.querySelectorAll(".segmented button")).find(button => button.textContent.trim() === "紧凑").click()');
      await until(() => evaluate('document.documentElement.dataset.density === "compact"'), "Compact density not applied");
      await capture("06-reading-preferences");
      assert.equal(await evaluate('document.querySelector(".composer textarea").value'), draft);
      for (const [saved, expected] of [["green", "indigo"], ["violet", "violet"]]) {
        const previousLoad = await evaluate("performance.timeOrigin");
        await evaluate('localStorage.setItem("labpilot.accent", ' + JSON.stringify(saved) + ')');
        await cdp("Page.reload");
        await until(() => evaluate("performance.timeOrigin !== " + previousLoad +
          " && document.documentElement?.dataset.accent === " + JSON.stringify(expected)), saved + " preference did not load correctly");
        await until(() => has(".assistant-message"), "Conversation did not restore");
        assert.deepEqual(await sizes(), ["19px", "19px"], "Text size must restore before opening settings");
        assert.equal(await evaluate("document.documentElement.dataset.density"), "compact");
      }
    }
    assert.equal(calls, 1);
    console.log(JSON.stringify({ light, dark, viewports: [[1280, 800], [760, 568]], calls, testedAppearanceControls: !baseline }));
  },
});

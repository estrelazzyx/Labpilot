import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_SETTINGS_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const pages = ["账号", "常规", "外观", "模型设置", "技能", "命令", "子代理", "使用统计"];
const draft = "设置页返回后保留这条草稿";
let requests = 0;

await runTeamBrowser({
  fixtureName: "settings-pages", appearance: "system", captures,
  onModel() { requests++; assert.fail("Browsing preferences should not prompt the model"); },
  async exercise({ cdp, evaluate, click, has, input, capture, until }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const shortcut = '.sidebar-bottom [aria-label="设置"]';
    const field = ".composer textarea";
    await size(1280, 820);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop did not connect");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary chat not visible");
    await input(field, draft);
    await click(shortcut);
    await until(() => has(".settings-dialog[open] .settings-nav"), "No settings navigation");
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".settings-nav")].map(b => b.textContent.trim())'), pages);
    const measurements = [];
    for (const [width, height, theme] of [
      [1280, 820, "light"], [700, 492, "dark"], [760, 568, "light"],
      [900, 640, "dark"], [901, 641, "light"], [1041, 720, "dark"],
    ]) {
      await size(width, height);
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await until(() => has('html[data-theme="' + theme + '"]'), "Theme did not apply");
      for (const [i, label] of pages.entries()) {
        await click(".settings-sidebar button.settings-nav:nth-of-type(" + (i + 2) + ")");
        await until(() => evaluate('document.querySelector(".settings-heading h1")?.textContent === ' + JSON.stringify(label)), "Wrong page " + label);
        const layout = await evaluate(`(() => {
          const main = document.querySelector(".settings-main");
          const rail = document.querySelector(".settings-sidebar");
          const selected = rail.querySelector('.settings-nav[aria-current="page"]');
          const back = rail.querySelector(".settings-back");
          const visible = el => {
            const r = el.getBoundingClientRect();
            return r.height >= 28 && r.top >= 0 && r.bottom <= innerHeight &&
              el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          };
          return { main: main.scrollWidth - main.clientWidth, rail: rail.scrollWidth - rail.clientWidth,
            selected: visible(selected), back: visible(back), scroll: main.scrollTop,
            controls: [...main.querySelectorAll("button, input")].filter(el => el.getClientRects().length).every(el => {
              const box = el.getBoundingClientRect();
              return box.left >= main.getBoundingClientRect().left && box.right <= innerWidth + 1;
            }) };
        })()`);
        measurements.push({ width, label, ...layout });
        if (["模型设置", "外观", "使用统计"].includes(label)) await capture(width + "-" + label);
        if (label === "模型设置") {
          await click('.settings-field button[aria-label="API 类型"]');
          await until(() => has('.settings-field [role="listbox"] [role="option"]'), "No API options");
          await click('.settings-field button[aria-label="API 类型"]');
        }
        // Navigating away from a long page should always reveal the new heading.
        await evaluate('document.querySelector(".settings-main").scrollTo(0, 10000)');
      }
    }
    await click(".settings-back");
    await until(async () => !await has(".settings-dialog[open]"), "Could not close settings");
    assert.equal(await evaluate('document.querySelector(".composer textarea").value'), draft);
    assert.equal(requests, 0);
    const overflow = measurements.filter(row => row.main > 1 || row.rail > 1 || !row.selected || !row.back || !row.controls || row.scroll !== 0);
    assert.deepEqual(overflow, []);
    console.log(JSON.stringify({ layouts: measurements.length, draftRestored: true, requests }));
  },
});

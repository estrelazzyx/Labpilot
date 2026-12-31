import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_SETTINGS_THEME_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });

// Direct text nodes include small labels and values that inherit a panel's foreground.
function contrastSamples() {
  const channel = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  const luminance = rgb => {
    const [r, g, b] = rgb.match(/[\d.]+/g).map(v => channel(Number(v) / 255));
    return r * .2126 + g * .7152 + b * .0722;
  };
  const samples = [];
  for (const el of document.querySelectorAll(".settings-dialog *")) {
    if (!el.getClientRects().length || el.matches(":disabled, svg *") ||
        ![...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim())) continue;
    let surface = el;
    while (surface.parentElement && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    const color = getComputedStyle(el).color;
    const background = getComputedStyle(surface).backgroundColor;
    const [lo, hi] = [luminance(color), luminance(background)].sort((a, b) => a - b);
    const ratio = (hi + .05) / (lo + .05);
    samples.push({ node: el.className || el.parentElement.className + " " + el.localName, color, background, ratio });
  }
  return samples;
}

await runTeamBrowser({
  fixtureName: "settings-theme", appearance: "system", captures,
  onModel() { assert.fail("Settings must not send a prompt"); },
  async exercise({ cdp, evaluate, has, click, capture, until }) {
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop bridge");
    await click('.sidebar-bottom [aria-label="设置"]');
    await until(() => has(".settings-dialog[open] .settings-nav"), "No settings navigation");
    const failures = new Map();
    let count = 0;
    let lowest = Infinity;
    for (const theme of ["light", "dark"]) {
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await until(() => has('html[data-theme="' + theme + '"]'), "Theme did not apply");
      for (let index = 2; index <= 9; index++) {
        await click(".settings-sidebar .settings-nav:nth-of-type(" + index + ")");
        const section = await evaluate('document.querySelector(".settings-nav.active").textContent.trim()');
        await until(() => evaluate('document.querySelector(".settings-heading h1")?.textContent === ' + JSON.stringify(section)), "Section not visible");
        if (section === "模型设置") {
          await click('.settings-field button[aria-label="API 类型"]');
          await until(() => has('.compact-select-menu [role="option"]'), "No dropdown");
        }
        await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 3 });
        const samples = await evaluate("(" + contrastSamples.toString() + ")()");
        assert.ok(samples.length > 15, theme + " " + section + " has too few samples");
        for (const sample of samples) {
          count++;
          lowest = Math.min(lowest, sample.ratio);
          if (sample.ratio < 4.5) failures.set(theme + " " + sample.node, sample);
        }
        await capture(theme + "-" + section);
      }
    }
    console.log(JSON.stringify({ count, lowest, failed: failures.size }));
    assert.deepEqual([...failures.keys()], []);
  },
});

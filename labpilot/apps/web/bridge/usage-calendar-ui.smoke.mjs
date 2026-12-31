import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_USAGE_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const today = new Date();
const timestamp = offset => new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset, 12).getTime();
const day = offset => {
  const d = new Date(timestamp(offset));
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
const history = [
  [67, 5000, "old"], [30, 2100, "expired"], [29, 310, "a"], [21, 180, "b"],
  [19, 200, "a"], [14, 160, "a"], [13, 230, "b"], [11, 302, "a"],
  [9, 410, "b"], [7, 261, "a"], [6, 150, "b"], [4, 210, "a"], [4, 100, "b"],
  [3, 75, "a"], [1, 231, "b"], [0, 240, "a"], [0, 130, "b"],
];

await runTeamBrowser({
  fixtureName: "usage-calendar", appearance: "system", captures,
  onModel() { assert.fail("Opening charts must not send requests"); },
  async prepareStorage({ storage, project }) {
    const sessions = join(storage, createHash("sha256").update(project).digest("hex"));
    await mkdir(sessions, { recursive: true });
    await Promise.all(history.map(async ([offset, totalTokens, model], index) => {
      const message = { role: "assistant", provider: "local", model, usage: { totalTokens } };
      const at = timestamp(offset);
      const lines = [
        { type: "message", timestamp: at - 12 * 60_000, message: { role: "user", content: "Test" } },
        { type: "message", timestamp: at, message },
      ];
      await writeFile(join(sessions, "calendar-" + index + ".jsonl"), lines.map(line => JSON.stringify(line)).join("\n"));
    }));
  },
  async exercise({ cdp, evaluate, has, click, capture, until }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await size(1280, 820);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop bridge");
    await click('.sidebar-bottom [aria-label="设置"]');
    await until(() => has(".settings-nav"), "Settings not available");
    await click(".settings-sidebar .settings-nav:nth-of-type(9)");
    await until(() => has(".activity-week"), "Missing usage history");
    const chart = ".usage-panel .segmented button";
    const dates = () => evaluate('Array.from(document.querySelectorAll(".usage-bars button"), el => el.dataset.date)');
    const summary = () => evaluate('document.querySelector(".usage-summary").textContent');
    const legend = () => evaluate('Array.from(document.querySelectorAll(".chart-legend span"), el => [el.textContent, el.firstElementChild.style.backgroundColor])');
    const monthLegend = await legend();
    const check = async count => {
      const expected = Array.from({ length: count }, (_, index) => day(count - 1 - index));
      assert.deepEqual(await dates(), expected);
      const total = history.reduce((sum, [offset, tokens]) => sum + (offset < count ? tokens : 0), 0);
      assert.ok((await summary()).includes(total.toLocaleString("zh-CN") + " Token"));
      assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".chart-legend span"), el => el.textContent).sort()'), ["local/a", "local/b"]);
      assert.deepEqual(await legend(), monthLegend);
      assert.equal(await evaluate('document.querySelectorAll(".usage-bars button[tabindex=\\"0\\"]").length'), 1);
      assert.equal(await evaluate('[...document.querySelectorAll(".usage-panel")].every(panel => panel.scrollWidth <= panel.clientWidth + 1 && panel.getBoundingClientRect().right <= innerWidth + 1)'), true);
    };
    await check(30);
    await capture("01-month");
    await click(chart + ":first-child");
    await check(7);
    assert.equal(await evaluate('document.querySelectorAll(".usage-bars button:nth-child(2) i").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll(".usage-bars button:nth-child(3) i").length'), 2);
    await capture("02-week");
    await click(".usage-bars button:nth-child(3)");
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 4 });
    assert.ok((await summary()).includes("310 Token"));
    assert.ok((await summary()).includes(day(4)));
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight" });
    assert.equal(await evaluate("document.activeElement.dataset.date"), day(3));
    assert.ok((await summary()).includes("75 Token"));
    await click(chart + ":last-child");
    await check(30);
    await size(700, 492);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => has('html[data-theme="dark"]'), "Missing dark theme");
    await click(chart + ":first-child");
    await check(7);
    await evaluate('document.querySelector(".usage-panel").scrollIntoView({block:"center"})');
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 2 });
    await capture("03-week-narrow");
    await click(chart + ":last-child");
    await check(30);
    await evaluate('document.querySelector(".usage-panel").scrollIntoView({block:"center"})');
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 2 });
    await capture("04-month-narrow");
    assert.equal(await evaluate('document.querySelectorAll(".activity-week").length'), 15);
    console.log(JSON.stringify({ start: day(6), end: day(0), ranges: [7, 30], realBridge: true }));
  },
});

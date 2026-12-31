import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_REBUILT_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
let modelCalls = 0;
await runTeamBrowser({
  fixtureName: "offline-research-example", appearance: "system", captures, emptyModels: true, observeSockets: true,
  onModel() { modelCalls++; assert.fail("The offline example must not call a model"); },
  async exercise({ cdp, evaluate, click, capture, until }) {
    const exists = selector => evaluate("Boolean(document.querySelector(" + JSON.stringify(selector) + "))");
    const content = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const trigger = ".first-model-actions .offline-example-trigger";
    const demo = ".offline-research-example[open]";
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(() => exists(trigger), "Example entry missing in blank setup");
    assert.match(await content(".first-model-actions"), /添加第一个模型.*试用示例 · 无需配置/);
    const mark = await evaluate("window.__labpilotTestSockets.commands.length");
    await capture("01-空白设置入口");
    await click(".first-model-trigger");
    await until(() => exists(".first-model-setup[open] .first-model-submit:enabled"), "Model setup did not open");
    await click(".first-model-submit");
    await until(() => exists("#first-model-address-error"), "Empty setup did not explain its errors");
    assert.ok(await evaluate(`(() => {
      const dialog = document.querySelector(".first-model-setup");
      const field = dialog.querySelector("#first-model-address");
      const label = document.getElementById(field.getAttribute("aria-describedby"));
      const hint = dialog.querySelector("#first-model-key-hint");
      const error = getComputedStyle(label).color;
      return document.activeElement === field && field.getAttribute("aria-invalid") === "true" &&
        error !== getComputedStyle(hint).color && getComputedStyle(field).borderTopColor === error;
    })()`), "The invalid field and its explanation should share the theme error color");
    await capture("01b-空白模型校验");
    await click(".first-model-close");
    await until(() => exists(".first-model-trigger:focus"), "Closing validation did not restore focus");
    await cdp("Network.setBlockedURLs", { urls: ["http://*", "https://*", "ws://*", "wss://*"] });
    await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evaluate("window.__labpilotTestSockets.disconnect()");
    assert.equal(await evaluate("navigator.onLine"), false);
    await click(trigger);
    await until(() => exists(demo + " .material-claims"), "Example did not open");
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(() => exists(trigger + ":focus"), "Esc did not restore focus to the offline example entry");
    await click(trigger);
    await until(() => exists(demo + " .material-claims"), "Example did not open while offline");
    assert.match(await content(demo), /预置示例/);
    assert.match(await content(demo + ' [data-assessment="conflict"]'), /与原文冲突.*实际为 90%.*分母.*200/);
    assert.match(await content(demo + ' [data-assessment="insufficient"]'), /证据不足.*60.*无法替代/);
    for (const assessment of ["conflict", "insufficient"]) {
      const row = demo + ' [data-assessment="' + assessment + '"]';
      await click(row + " article button");
      await until(() => exists(row + " mark"), "No local quotation");
      assert.match(await content(row + " article"), /示例评估记录 · 第 [12] 行 · 版本 示例 v1/);
    }
    await capture("02-离线原文核对");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 568, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => exists('html[data-theme="dark"]'), "Dark theme did not apply");
    await capture("03-离线窄窗");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 520, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`(() => {
      const dialog = document.querySelector(".offline-research-example");
      const body = dialog.querySelector(".handoff-body");
      return body.scrollWidth <= body.clientWidth + 1 && [...dialog.querySelectorAll("footer button")].every(button => {
        const box = button.getBoundingClientRect();
        return box.bottom <= innerHeight && button.contains(document.elementFromPoint(box.left + 8, box.bottom - 5));
      });
    })()`), true);
    await click(demo + " .handoff-primary");
    await until(() => exists(".first-model-setup[open]"), "Example did not return to model setup");
    assert.equal(await exists(demo), false);
    const controls = await evaluate(`(() => {
      const fields = ["#first-model-id", "#first-model-api"].map(id => document.querySelector(id));
      return fields.map(field => {
        const r = field.getBoundingClientRect();
        return { top: r.top, height: r.height, labelled: Boolean(field.labels?.length),
          visible: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
            document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === field };
      });
    })()`);
    assert.ok(controls.every(item => item.labelled && item.visible && item.height >= 36), JSON.stringify(controls));
    assert.equal(controls[0].top, controls[1].top);
    await capture("04-模型设置窄窗");
    const commands = await evaluate("window.__labpilotTestSockets.commands.slice(" + mark + ")");
    assert.deepEqual(commands.filter(command => /^(?:team_|desktop_material|prompt|save_model|knowledge_)/.test(command)), []);
    assert.equal(modelCalls, 0);
    console.log(JSON.stringify({ blankConfiguration: true, offline: true, claims: 2, openedLocalReferences: 2,
      modelCalls, researchOrWriteCommands: 0, returnedToSetup: true }));
  },
});

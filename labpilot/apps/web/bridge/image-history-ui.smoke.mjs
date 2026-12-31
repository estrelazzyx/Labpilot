import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

// Two small, locally generated test patterns.
const blue = { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAMklEQVR4nGP4//+/p/NeTMTg6bwXqxwDhMKUY4Cz0OQYkDnIcgxoJsDl0CXgclgkIHIAXRNf4XdJ5YkAAAAASUVORK5CYII=" };
const green = { ...blue, data: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAM0lEQVR4nGP4//8/35QJmIiBb8oErHIMEApTjgHOQpNjQOYgyzGgmQCXQ5eAy2GRgMgBAGLFWtl5fdnOAAAAAElFTkSuQmCC" };
await runTeamBrowser({
  fixtureName: "image-history", captures: process.env.LABPILOT_IMAGE_HISTORY_CAPTURES,
  onModel() { assert.fail("Reopening a local image must not start a model"); },
  async prepareStorage({ storage, project }) {
    const dir = ordinarySessionDir(storage, project);
    await mkdir(dir, { recursive: true });
    const timestamp = new Date().toISOString();
    const rows = [
      { type: "session", version: 3, id: "test-images", timestamp, cwd: project },
      { type: "model_change", id: "b", parentId: null, timestamp, provider: "local-a", modelId: "fixture-a" },
      { type: "thinking_level_change", id: "c", parentId: "b", timestamp, thinkingLevel: "off" },
      { type: "message", id: "d", parentId: "c", timestamp,
        message: { role: "user", content: [blue, green], timestamp: Date.now() } },
      { type: "message", id: "e", parentId: "d", timestamp,
        message: { role: "user", content: [{ type: "text", text: "复核对角线" }, green], timestamp: Date.now() } },
    ];
    await writeFile(join(dir, "images.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  },
  async exercise({ cdp, click, has, capture, until, evaluate }) {
    await until(() => has(".desktop-spaces button:first-child:enabled"), "No connection");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".desktop-thread"), "No session");
    await click(".desktop-thread");
    await until(() => evaluate("document.querySelectorAll('.user-bubble').length === 2"), "Missing history");
    const info = await evaluate(`[...document.querySelectorAll(".user-bubble")].map(el => ({
      text: el.textContent, thumbs: el.querySelectorAll(".draft-thumb").length
    }))`);
    assert.ok(info[0].thumbs === 2 && info[1].thumbs === 1 && info[1].text.includes("复核对角线"), "Missing image history: " + JSON.stringify(info));
    assert.match(await evaluate("document.querySelector('.desktop-thread').textContent"), /图片/);
    await until(() => evaluate('[...document.querySelectorAll(".user-bubble img")].every(img => img.naturalWidth === 8)'), "Image did not load");
    assert.equal(await has(".user-bubble .draft-remove"), false);
    assert.equal(await has(".composer .draft-thumb"), false);
    await click(".user-bubble .draft-thumb");
    await until(() => has(".draft-preview:modal"), "Cannot inspect an existing image");
    await click('.draft-preview button[aria-label="下一张"]');
    assert.equal(await evaluate('document.querySelector(".draft-preview img").src'), "data:image/png;base64," + green.data);
    await click('.draft-preview button[aria-label="关闭图片预览"]');
    await until(() => has(".user-bubble .draft-thumb:focus"), "Focus not restored");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await capture("01-restored-images");
    assert.ok(await evaluate(`[...document.querySelectorAll(".user-bubble, .chat-scroll")].every(el => el.scrollWidth <= el.clientWidth + 1)`));
    const prior = await evaluate("performance.timeOrigin");
    await cdp("Page.reload");
    await until(() => evaluate("performance.timeOrigin !== " + prior + " && document.querySelectorAll('.user-bubble img').length === 3"), "Reload lost an attachment");
    assert.equal(await has(".composer .send-button:enabled"), false);
    console.log(JSON.stringify({ restored: 3, unaffectedDraft: true, readOnly: true, reloaded: true }));
  },
});

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

let folder;
await runTeamBrowser({
  fixtureName: "drop-images", captures: process.env.LABPILOT_DROP_CAPTURES, observeSockets: true,
  prepareStorage({ project }) { folder = project; },
  onModel() { assert.fail("Dropping a file must not submit a message"); },
  async exercise({ cdp, evaluate, has, until, click, capture }) {
    const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
    const count = () => evaluate('document.querySelectorAll(".composer .draft-thumb").length');
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Bridge not ready");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(field) && await has(".new-chat:enabled"), "No ordinary conversation");
    const files = [join(folder, "实验图一.png"), join(folder, "实验图二.png")];
    for (const [i, file] of files.entries()) {
      const data = await evaluate(`(() => {
        const canvas = document.createElement("canvas");
        canvas.width = ${i ? 400 : 640};
        canvas.height = 300;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "${i ? "#18786a" : "#5342ce"}";
        ctx.fillRect(0, 0, canvas.width, 300);
        ctx.font = "bold 66px system-ui"; ctx.fillStyle = "white";
        ctx.fillText("${i ? "实验组" : "对照组"}", 56, 160);
        return canvas.toDataURL().split(",")[1];
      })()`);
      await writeFile(file, Buffer.from(data, "base64"));
    }
    const bad = join(folder, "损坏.png");
    const txt = join(folder, "笔记.txt");
    await writeFile(bad, "not a PNG");
    await writeFile(txt, "not an image");
    const drag = async (files, cancel = false) => {
      const point = await evaluate(`(() => {
        const r = document.querySelector(".composer textarea").getBoundingClientRect();
        return { x: r.left + 22, y: r.top + 18 };
      })()`);
      const dispatch = type => cdp("Input.dispatchDragEvent", { type, ...point, data: { files, items: [], dragOperationsMask: 1 } });
      await dispatch("dragEnter");
      await dispatch("dragOver");
      await until(() => has(".draft-drop"), "A file drag did not show the drop target");
      if (cancel) await capture("01-drop");
      await dispatch(cancel ? "dragCancel" : "drop");
      await until(async () => !await has(".draft-drop"), "The drop target did not disappear");
    };
    await click(field);
    await cdp("Input.insertText", { text: "核对两组" });
    assert.ok(await evaluate(`(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "可正常拖动文字");
      return document.querySelector(".composer textarea").dispatchEvent(new DragEvent("drop", {
        bubbles: true, cancelable: true, dataTransfer: data,
      }));
    })()`), "The file handler intercepted a text drop");
    await drag(files, true);
    assert.equal(await count(), 0);
    await drag(files);
    await until(async () => await count() === 2, "Dropped images were not added");
    await until(() => evaluate('[...document.querySelectorAll(".draft-thumb img")].every(img => img.naturalWidth)'), "Image decode failed");
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".draft-thumb img")].map(img => img.naturalWidth)'), [640, 400]);
    await capture("02-draft");
    for (const invalid of [bad, txt]) {
      await drag([files[0], invalid]);
      await until(() => has(".composer-error"), "No message about the rejected batch");
      assert.equal(await count(), 2, "Part of an invalid batch was added");
      await click(".composer-error button");
    }
    assert.equal(await evaluate('document.querySelector(".composer textarea").value'), "核对两组");
    await evaluate(`(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        HTMLImageElement.prototype.decode = decode;
        return new Promise(resolve => { window.resumeDrop = () => resolve(decode.call(this)); });
      };
    })()`);
    await drag([files[0]]);
    await until(() => has(".draft-reading"), "Decode was not paused");
    assert.ok(await has(".composer .send-button:disabled"));
    await click(".new-chat");
    await until(async () => !await has(".draft-reading") && await has(field + ":focus"), "New draft not ready");
    await evaluate("window.resumeDrop()");
    await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    assert.equal(await count(), 2, "A delayed image leaked into the draft");
    assert.equal(await evaluate('window.__labpilotTestSockets.commands.includes("prompt")'), false);
    console.log(JSON.stringify({ dropped: 2, cancelled: true, rejected: 2, delayed: true, sent: false }));
  },
});

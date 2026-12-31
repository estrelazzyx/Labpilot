import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "image-drafts", captures: process.env.LABPILOT_IMAGE_DRAFTS_CAPTURES,
  appearance: "system", observeSockets: true,
  onModel() { assert.fail("Editing images must not start a model"); },
  async exercise({ cdp, evaluate, click, until, has, input, capture }) {
    const field = '.desktop-dialogue-surface:not([hidden]) .composer textarea';
    const send = ".composer .send-button";
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const count = () => evaluate('document.querySelectorAll(".draft-thumb img").length');
    const key = async (key, windowsVirtualKeyCode) => {
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode });
    };
    await size(1280, 800);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop bridge did not start");
    await click(".desktop-spaces button:first-child");
    await until(async () => await has(field) && await has(".new-chat:enabled"), "No ordinary conversation");

    // Local synthetic plots, with distinct pixels to catch ordering and stale-thumbnail bugs.
    await evaluate(`(() => {
      window.addPlots = (mode, n = 1, kind = "plot") => {
        const transfer = new DataTransfer();
        for (let i = 0; i < n; i++) {
          const canvas = document.createElement("canvas");
          canvas.width = 480;
          canvas.height = 288;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#f7f8fd"; ctx.fillRect(0, 0, 480, 288);
          ctx.fillStyle = "#282953"; ctx.font = "bold 18px system-ui";
          ctx.fillText(i ? "实验组" : "对照组", 30, 36);
          ctx.strokeStyle = "#d8dce6";
          for (let y = 65; y < 266; y += 50) {
            ctx.beginPath(); ctx.moveTo(30, y); ctx.lineTo(450, y); ctx.stroke();
          }
          ctx.strokeStyle = i ? "#148675" : "#584eda"; ctx.lineWidth = 4;
          ctx.beginPath();
          for (let x = 0; x <= 420; x += 5) ctx.lineTo(30+x, 244 - (i ? .37 : .28)*x + 16*Math.sin(x/24));
          ctx.stroke();
          const png = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
          const data = kind === "big" ? new Uint8Array(850000) : kind === "bad" ? "invalid" : png;
          transfer.items.add(new File([data], "样本.png", { type: "image/png" }));
        }
        if (mode === "picker") {
          const input = document.querySelector(".composer input[type=file]");
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
          return input.value === "";
        }
        if (mode === "text") transfer.setData("text/plain", "保留文字粘贴");
        return document.querySelector(".composer textarea").dispatchEvent(new ClipboardEvent("paste", {
          clipboardData: transfer, bubbles: true, cancelable: true
        }));
      };
    })()`);
    assert.equal(await evaluate('window.addPlots("picker", 2)'), true);
    await until(async () => await count() === 2, "Multi-select did not attach two images");
    assert.equal(await has(".composer .clear-draft:enabled"), true);
    assert.equal(await has(send + ":enabled"), true);
    const draft = "比较两组训练曲线，标出分歧最大的区间。";
    await input(field, draft);
    await until(() => evaluate('[...document.querySelectorAll(".draft-thumb img")].every(img => img.naturalWidth === 480)'), "Thumbnail did not decode");
    await capture("01-images");
    await click(".draft-thumb");
    await until(() => has(".draft-preview:modal"), "No modal preview");
    await key("ArrowRight", 39);
    await until(() => evaluate("document.querySelector('.draft-preview img')?.src === document.querySelectorAll('.draft-thumb img')[1].src"), "Wrong plot after switching");
    await capture("02-preview");
    await key("Escape", 27);
    await until(() => has(".draft-thumb:focus"), "Preview did not restore focus");
    await click(".clear-draft");
    await until(async () => await count() === 0 && await has(send + ":disabled") && await has(".restore-draft"), "Images survived Clear");
    await click(".restore-draft");
    await until(async () => await count() === 2 && await evaluate("document.querySelector('.composer textarea').value === " + JSON.stringify(draft)), "Undo lost the original draft");
    await click(".draft-remove");
    assert.equal(await count(), 1);
    await input(field, "");
    assert.equal(await evaluate('window.addPlots("text")'), true, "Mixed clipboard intercepted text");
    assert.equal(await evaluate('window.addPlots("paste")'), false);
    await until(async () => await count() === 2, "Pasted image not attached");
    await size(700, 492);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => has('html[data-theme="dark"]'), "Dark theme did not load");
    assert.ok(await evaluate(`[...document.querySelectorAll(".draft-remove, .draft-thumb, .composer .clear-draft, .composer .send-button")].every(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) && r.bottom <= innerHeight;
    })`));
    await capture("03-dark-compact");
    for (const [kind, expected] of [["big", "过大"], ["bad", "无法读取"]]) {
      await evaluate('window.addPlots("picker", 2, ' + JSON.stringify(kind) + ')');
      await until(() => evaluate('document.querySelector(".composer-error")?.textContent.includes(' + JSON.stringify(expected) + ')'), "Invalid image batch was not explained");
      assert.equal(await count(), 2, "Bad upload changed the existing images");
      if (kind === "big") await click('.composer-error button[aria-label="关闭错误提示"]');
    }
    await evaluate('window.addPlots("picker", 12)');
    await until(async () => await count() === 14, "Additional images were not appended");
    assert.equal(await has(".composer-error"), false, "The previous image error survived a valid batch");
    assert.ok(await evaluate(`(() => {
      const row = document.querySelector(".draft-images");
      const last = row.lastElementChild.getBoundingClientRect();
      return row.scrollLeft > 0 && row.clientHeight < 75 && last.right <= row.getBoundingClientRect().right &&
        document.querySelector(".draft-attachments small").textContent.includes("14");
    })()`), "The last new attachment was out of sight");
    await click(".clear-draft");
    await until(async () => await count() === 0 && await has(send + ":disabled"), "Image-only draft did not clear");
    await evaluate(`(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        HTMLImageElement.prototype.decode = decode;
        return new Promise(resolve => { window.finishDecode = () => resolve(decode.call(this)); });
      };
      window.addPlots("picker");
    })()`);
    await until(() => evaluate('!!window.finishDecode && !!document.querySelector(".draft-reading")'), "Did not pause an image decode");
    assert.equal(await has(send + ":disabled"), true);
    await click(".new-chat");
    await until(async () => await has(".new-chat:enabled") && !(await has(".draft-reading")) && await has(field + ":focus"), "New draft not ready");
    await evaluate("window.finishDecode()");
    await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    assert.equal(await count(), 0, "An old image leaked into the new draft");
    assert.equal(await has(".restore-draft"), false, "Old draft can be restored in a new conversation");
    assert.equal(await evaluate('window.__labpilotTestSockets.commands.includes("prompt")'), false);
    console.log(JSON.stringify({ selection: true, clipboard: true, preview: true, undo: true, isolated: true, sent: false }));
  },
});

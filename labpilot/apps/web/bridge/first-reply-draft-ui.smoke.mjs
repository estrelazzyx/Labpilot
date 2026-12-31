import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const draft = "下一步，请列出各子集的样本数。";

// Follow the real session registration, without delaying or replacing its response.
// The bridge's message handler runs first. Its promise updates the session key
// before React commits the new scope to the composer.
function editAtFirstVisit(action, text) {
  const edit = value => {
    const field = document.querySelector(".composer textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const send = WebSocket.prototype.send;
  const pending = new Set();
  const probe = window.firstDraft = { pending, writes: 0 };
  let visit;
  WebSocket.prototype.send = function (raw) {
    const command = JSON.parse(raw);
    if (!visit && command.type === "desktop_visit" && command.view.kind === "session") {
      visit = command.id;
      this.addEventListener("message", event => {
        const { kind, payload } = JSON.parse(event.data);
        if (kind === "response") pending.delete(payload.id);
        if (probe.before !== undefined) return;
        if (action === "clear" && payload.type === "desktop_view" && payload.desktopDialogue?.kind === "session") {
          edit(text);
        }
        if (kind !== "response" || payload.id !== visit || !payload.success) return;
        probe.before = document.querySelector(".composer textarea").value;
        if (action !== "untouched") edit(action === "type" ? text : "");
      });
    }
    if (visit && (command.type === "desktop_draft_put" || command.type === "desktop_draft_get")) {
      pending.add(command.id);
      if (command.type === "desktop_draft_put") probe.writes++;
    }
    return send.call(this, raw);
  };
}

for (const action of ["type", "clear", "untouched"]) {
  let storage, calls = 0;
  const expected = action === "type" ? draft : "";
  await runTeamBrowser({
    fixtureName: "first-draft-" + action, allowOrdinaryTools: true,
    prepareStorage(info) { storage = info.storage; },
    onModel() { calls++; return "验证集共 200 条，答对 180 条。"; },
    async exercise({ cdp, click, evaluate, has, input, origin, restartBridge, until }) {
      const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
      const value = () => evaluate(`document.querySelector(${JSON.stringify(field)})?.value`);
      const selected = () => has('.desktop-thread[aria-current="page"]');
      const read = async file => JSON.parse(await readFile(join(storage, file), "utf8"));
      await until(() => has(".desktop-spaces button:first-child:enabled"), "No desktop connection");
      await click(".desktop-spaces button:first-child");
      await until(async () => await has(field) && await has(".new-chat:enabled"), "Ordinary chat not ready");
      await evaluate(`(${editAtFirstVisit})(${JSON.stringify(action)}, ${JSON.stringify(draft)})`);
      await input(field, "复核验证集准确率");
      await until(() => has(".composer .send-button:enabled"), "No send button");
      await click(".composer .send-button");
      await until(async () => await selected() && await has(".dialogue-handoff-entry") &&
        await evaluate("firstDraft.before !== undefined && !firstDraft.pending.size"), "First session registration did not settle");
      assert.equal(await evaluate("firstDraft.before"), action === "clear" ? draft : "");

      const { project, session } = await read("desktop-view.json");
      assert.ok(session);
      const rows = expected ? [{ key: JSON.stringify(["dialogue", project, session]), value: draft }] : [];
      assert.deepEqual(await read("desktop-drafts.json"), rows, action + ": wrong draft after session registration");
      assert.equal(await value(), expected, action + ": first reply overwrote the edit");
      if (action === "untouched") assert.equal(await evaluate("firstDraft.writes"), 0);

      await cdp("Page.navigate", { url: "about:blank" });
      await restartBridge();
      await cdp("Page.navigate", { url: origin });
      await until(async () => await selected() && await has(".user-bubble") && await value() === expected,
        action + ": draft did not survive a cold restart");
      assert.deepEqual(await read("desktop-drafts.json"), rows);
      await click(".new-chat");
      await until(async () => await has(".new-chat:enabled") && await has(field + ":focus") && !await has(".user-bubble"),
        "Blank chat did not open");
      assert.equal(await value(), "", action + ": old blank draft leaked into a new chat");
      assert.equal(calls, 1);
      console.log(JSON.stringify({ action, coldRestart: true, blankIsolated: true, calls }));
    },
  });
}

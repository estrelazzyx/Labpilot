import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const draft = "第一轮之后补充核验样本来源";
const otherDraft = "另一项目原有的草稿";
const key = (project, session = "") => JSON.stringify(["dialogue", project, session]);

// Edit as soon as the bridge announces the filed session, before it acknowledges
// desktop_visit. No response is delayed, modified or synthesized.
function interruptFirstVisit(action, text) {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (raw) {
    const command = JSON.parse(raw);
    if (command.type === "desktop_visit" && command.view.kind === "session") {
      WebSocket.prototype.send = send;
      const onMessage = event => {
        const { kind, payload } = JSON.parse(event.data);
        if (kind !== "event" || payload.type !== "desktop_view" ||
            payload.desktopDialogue?.session !== command.view.session) return;
        this.removeEventListener("message", onMessage);
        const field = document.querySelector(".composer textarea");
        field.focus();
        field.select();
        document.execCommand("insertText", false, text);
        window.firstDraft = { session: command.view.session, typed: field.value };
        if (action === "disconnect") window.__labpilotTestSockets.disconnect();
        else {
          document.querySelector(".workspace-name").click();
          queueMicrotask(() => document.querySelector(".project-results button:not(.is-current)").click());
        }
      };
      this.addEventListener("message", onMessage);
    }
    return send.call(this, raw);
  };
}

for (const action of ["disconnect", "switch"]) {
  let storage, project, other, calls = 0;
  await runTeamBrowser({
    fixtureName: "draft-" + action, observeSockets: true, secondProject: true, allowOrdinaryTools: true,
    async prepareStorage(info) {
      ({ storage, project } = info);
      other = join(dirname(project), "other-project");
      await writeFile(join(storage, "desktop-drafts.json"), JSON.stringify([{ key: key(other), value: otherDraft }]));
    },
    onModel() { calls++; return "首轮核验完成。"; },
    async exercise({ cdp, click, evaluate, has, input, origin, restartBridge, until }) {
      const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
      const value = () => evaluate(`document.querySelector(${JSON.stringify(field)})?.value`);
      const ready = async path => await has(".new-chat:enabled") &&
        await evaluate('document.querySelector(".desktop-project-row button[title]")?.title') === path;
      const saved = async () => new Map(JSON.parse(await readFile(join(storage, "desktop-drafts.json"), "utf8"))
        .map(row => [row.key, row.value]));
      const selected = async () => await ready(project) && await has('.desktop-thread[aria-current="page"]') &&
        await has(".user-bubble");
      await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop not connected");
      await click(".desktop-spaces button:first-child");
      await until(async () => await ready(project) && await has(field), "Ordinary chat not ready");
      await evaluate(`(${interruptFirstVisit})(${JSON.stringify(action)}, ${JSON.stringify(draft)})`);
      await input(field, "核验实验样本");
      await until(() => has(".composer .send-button:enabled"), "Prompt not ready");
      await click(".composer .send-button");
      await until(() => evaluate("!!window.firstDraft"), "Missed first visit");
      const { session, typed } = await evaluate("window.firstDraft");
      assert.equal(typed, draft);
      if (action === "disconnect") {
        await until(async () => await evaluate("window.__labpilotTestSockets.opens >= 2") && await selected(), "No reconnect");
        assert.equal(await value(), draft, "Reconnecting replaced the latest edit");
      } else {
        await until(async () => await ready(other) && await value() === otherDraft, "Other project lost its draft");
      }
      const expected = new Map([[key(project, session), draft], [key(other), otherDraft]]);
      await until(async () => {
        const rows = await saved();
        return rows.get(key(project, session)) === draft || rows.get(key(project)) === draft;
      }, "No draft written");
      assert.deepEqual(await saved(), expected, action + ": draft stored under the wrong key");

      await cdp("Page.navigate", { url: "about:blank" });
      await restartBridge();
      await cdp("Page.navigate", { url: origin });
      if (action === "switch") {
        await until(async () => await ready(other) && await value() === otherDraft, "Other draft lost on restart");
        await click(".workspace-name");
        await click(".project-results button:not(.is-current)");
      }
      await until(async () => await selected() && await value() === draft, "First conversation did not recover its draft");
      await click(".new-chat");
      await until(async () => await has(field + ":focus") && await has(".new-chat:enabled") && !await has(".user-bubble"),
        "Blank chat did not open");
      assert.equal(await value(), "", "The first reply's draft leaked into a blank chat");
      assert.deepEqual(await saved(), expected);
      assert.equal(calls, 1);
      console.log(JSON.stringify({ action, survivedRestart: true, isolated: true, calls }));
    },
  });
}

import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

// Deliver the old project's visit event and response after the project switch
// starts, keeping the new project's ready frame queued in its original order.
function pauseVisit() {
  const original = WebSocket.prototype.send;
  const gate = window.switchGate = { received: false, ready: false, commands: [] };
  WebSocket.prototype.send = function (data) {
    const cmd = JSON.parse(data);
    if (gate.switching) gate.commands.push(cmd.type);
    if (cmd.type === "desktop_space" || cmd.type === "desktop_open") gate.switching = true;
    if (cmd.type === "desktop_visit" && !gate.release) {
      const receive = this.onmessage.bind(this);
      const queue = [];
      let hold = false;
      this.onmessage = event => {
        const { kind, payload } = JSON.parse(event.data);
        if (kind === "event" && payload.type === "desktop_view") hold = true;
        if (!hold) return receive(event);
        if (kind === "response" && payload.id === cmd.id) gate.received = true;
        if (kind === "ready") gate.ready = true;
        queue.push(event);
      };
      gate.release = () => {
        while (queue.length && JSON.parse(queue[0].data).kind !== "ready") receive(queue.shift());
      };
      gate.finish = () => {
        this.onmessage = receive;
        WebSocket.prototype.send = original;
        queue.splice(0).forEach(receive);
      };
    }
    return original.call(this, data);
  };
}

await runTeamBrowser({
  fixtureName: "desktop-switch-in-flight", secondProject: true,
  onModel() { assert.fail("Changing projects should never send a prompt"); },
  async exercise({ click, has, input, evaluate, until }) {
    const waitFor = selector => until(() => has(selector), "Missing " + selector);
    const field = ".team-draft textarea";
    const submit = ".team-compose button.primary";
    await waitFor(".team-empty .team-template-open:enabled");
    await click(".team-empty .team-template-open");
    await waitFor('[aria-label="数据审查模板模型"]');
    await click(".team-research-template button[type=submit]");
    await waitFor(field + ":enabled");
    const draft = "检查旧项目的分组";
    await input(field, draft);
    await waitFor(submit + ":enabled");
    await evaluate("(" + pauseVisit.toString() + ")()");
    await click('.team-session-menu [aria-label="会话菜单"]');
    await waitFor(".team-session-actions");
    await evaluate('Array.from(document.querySelectorAll(".team-session-actions button")).find(b => b.textContent === "置顶").click()');
    await until(() => evaluate("window.switchGate.received"), "The pin was not registered");
    await click(".project-picker .workspace-name");
    await until(() => evaluate('Array.from(document.querySelectorAll(".project-results button")).some(b => b.textContent.includes("other-project"))'),
      "Second project missing");
    await evaluate('Array.from(document.querySelectorAll(".project-results button")).find(b => b.textContent.includes("other-project")).click()');
    await until(async () => await evaluate("window.switchGate.ready") && await has(submit + ":disabled"), "Switch did not lock the old team");
    await evaluate("window.switchGate.release()");
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.ok(await has(submit + ":disabled"), "A previous desktop_view re-enabled the old team");
    assert.deepEqual(await evaluate('window.switchGate.commands.filter(type => /^team_|^desktop_(visit|index)$/.test(type))'), [],
      "Old project refreshed before the new project was ready");
    await evaluate("window.switchGate.finish()");
    await waitFor(".team-empty .team-template-open:enabled");
    await click(".project-picker .workspace-name");
    await waitFor(".project-results button");
    await evaluate('Array.from(document.querySelectorAll(".project-results button")).find(b => !b.textContent.includes("other-project")).click()');
    await waitFor(submit + ":enabled");
    assert.equal(await evaluate('document.querySelector(".team-draft textarea").value'), draft);
    console.log(JSON.stringify({ stayedLocked: true, draftRestored: true, modelCalls: 0 }));
  },
});

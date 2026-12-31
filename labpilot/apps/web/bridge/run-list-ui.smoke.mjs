import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runTeamBrowser } from "./team-browser.fixture.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { TeamService } from "./team-service.mjs";

await runTeamBrowser({
  fixtureName: "run-list", captures: process.env.LABPILOT_RUN_LIST_CAPTURES, appearance: "system",
  onModel() { assert.fail("Reviewing completed work should not call a model"); },
  async prepareStorage({ storage, project }) {
    const model = { provider: "local-a", id: "fixture-a" };
    const knowledge = new KnowledgeStore(storage);
    const service = new TeamService({ storage, knowledge, availableModels: async () => [model], run() { assert.fail("Unexpected model call"); } });
    const { store } = service;
    try {
      const { researchPack } = await service.command(project, { scope: project, type: "team_list" });
      const { team } = await service.command(project, {
        type: "team_install_template", scope: project, templateId: researchPack.id,
        models: researchPack.roles.map(role => ({ role: role.id, model })),
      });
      const now = Date.now();
      for (let i = 1; i <= 17; i++) {
        const chat = store.newChat(project, team.id, "main");
        store.label(chat.id, "rename", "实验记录 " + i + " · 分组复核");
        store.saveWorkflow(chat.id, { turn: randomUUID(), updated: now - i * 60000, status: "completed", report: "复核已结束",
          tasks: Array.from({ length: 6 }, (_, index) => ({
            id: "task-" + index, title: "复核试验组 " + (index + 1), roleId: "papers", name: "文献分析",
            status: "done", dependsOn: [], attempts: [{ result: "已核对分组和统计口径。".repeat(8) }],
          })) });
      }
    } finally { store.close(); knowledge.close(); }
  },
  async exercise({ cdp, evaluate, click, until, has, capture }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const list = ".desktop-run-list";
    const onScreen = selector => evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return false;
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })()`);
    await size(700, 492);
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop bridge did not start");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".new-chat:enabled"), "Dialogue did not open");
    await click(".desktop-run-trigger");
    await until(() => has(".run-index-empty"), "Running filter did not load");
    await click(".run-index nav button:nth-child(3)");
    await until(() => has(list + " li:nth-child(17) button:enabled"), "Finished workflows did not load");
    for (const [width, height, index] of [[700, 492, 12], [700, 492, 17], [1280, 620, 12]]) {
      await size(width, height);
      const item = list + " li:nth-child(" + index + ") button";
      await evaluate('document.querySelector(' + JSON.stringify(item) + ').scrollIntoView({block:"center"})');
      await until(() => onScreen(item), "Selected run is inaccessible");
      const top = () => evaluate('document.querySelector(' + JSON.stringify(item) + ').getBoundingClientRect().top');
      const before = await top();
      await click(item);
      await until(() => has('.run-progress-state[data-state="completed"]'), "Could not load run details");
      assert.equal(await evaluate('document.querySelector("#run-progress-heading").textContent'), "实验记录 " + index + " · 分组复核");
      await evaluate('document.querySelector(".run-task-list li:last-child").scrollIntoView({block:"end"})');
      const last = ".run-task-list li:last-child";
      await click(last + " summary");
      await until(() => onScreen(last + " pre"), "The final saved result was left below the viewport");
      assert.ok(await onScreen(".run-progress-back") && await onScreen(".run-panel-close"), "Scrolling hid the return controls");
      await click(".run-progress-back");
      await until(() => has(".desktop-runs[data-run-detail=false]"), "Back did not restore the run list");
      await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
      assert.ok(await onScreen(item), "Back lost row " + index);
      assert.ok(await has(item + ":focus"), "Keyboard focus did not return to the selected entry");
      assert.ok(Math.abs(await top() - before) <= 1, "The selected run moved while viewing details");
      assert.ok(await onScreen(".run-panel-close") && await onScreen(".run-index nav button[aria-pressed=true]"),
        "List scrolling hid the close button or the selected filter");
      await capture("restored-" + width + "-" + index);
    }
    await click(".run-panel-close");
    await until(() => has(".desktop-run-trigger:focus"), "Closing did not return to the trigger");
    console.log(JSON.stringify({ runs: 17, restored: 3, calls: 0 }));
  },
});

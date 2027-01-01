import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { TeamService } from "./team-service.mjs";

const pinned = "固定记录 · 通用说明";
const previous = "旧记录 · 原始分组";
const draft = "待核对重复出现的参与者";
await runTeamBrowser({
  fixtureName: "private-chat-return", captures: process.env.LABPILOT_PRIVATE_CHAT_RETURN_CAPTURES,
  onModel() { assert.fail("Navigating draft conversations must not call a model"); },
  async prepareStorage({ storage, project }) {
    const model = { provider: "local-a", id: "fixture-a" };
    const knowledge = new KnowledgeStore(storage);
    const service = new TeamService({ storage, knowledge, availableModels: async () => [model] });
    const { store } = service;
    try {
      const { researchPack } = await service.command(project, { scope: project, type: "team_list" });
      const { team } = await service.command(project, {
        type: "team_install_template", scope: project, templateId: researchPack.id,
        models: researchPack.roles.map(role => ({ role: role.id, model })),
      });
      const reviewer = team.roles.find(role => role.name === "数据审查");
      for (const title of [previous, "指标复核", pinned]) {
        const chat = store.newChat(project, team.id, reviewer.id);
        store.label(chat.id, "rename", title);
        if (title === pinned) store.label(chat.id, "pin", true);
      }
    } finally { store.close(); knowledge.close(); }
  },
  async exercise({ cdp, click, has, input, evaluate, until, capture }) {
    const role = '.team-member-picker [aria-label="私聊 数据审查"]';
    const other = '.team-member-picker [aria-label="私聊 研究统筹"]';
    const current = '.team-history-list > button[aria-current="true"]';
    const field = ".team-draft textarea";
    const ready = selector => until(() => has(selector), "Missing " + selector);
    const choose = async selector => {
      if (await has(".app-sidebar.collapsed")) await click(".sidebar-brand button");
      await ready(selector + ":enabled");
      await click(selector);
      await ready(".chat-shell:not([inert])");
      await ready(".team-private-heading");
      await ready(field + ":enabled");
    };
    const check = async (title, value) => {
      await until(async () => await has(current + '[title="' + title + '"]') &&
        await evaluate('document.querySelector(".team-draft textarea:enabled")?.value') === value,
        "Wrong conversation or draft for " + title);
    };
    await ready(".team-case");
    await choose(role);
    await check(pinned, "");
    await choose('.team-history-list > button[title="' + previous + '"]');
    await input(field, draft);
    await check(previous, draft);
    await choose(role);
    await check(previous, draft);
    assert.ok((await evaluate('document.querySelector(".team-private-heading small").textContent')).includes(previous));
    await capture("01-same-role");
    await choose(other);
    await check("新会话", "");
    await input(field, "留在统筹的私聊");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 700, height: 492, deviceScaleFactor: 1, mobile: false });
    await ready(".app-sidebar.collapsed");
    await choose(role);
    await until(() => evaluate('document.querySelector(".team-draft textarea:enabled")?.value === ' + JSON.stringify(draft)),
      "Returning to reviewer opened a different draft");
    await capture("02-narrow-return");
    await choose('.team-side-heading button[aria-label="新会话"]');
    await until(() => evaluate('document.querySelector(".team-draft textarea:enabled")?.value === ""'), "New chat reused a draft");
    await click(".team-session-menu > button");
    await ready(".team-session-actions > button:last-child:enabled");
    await click(".team-session-actions > button:last-child");
    await ready(".team-compose [role=status]");
    await choose(other);
    await until(() => evaluate('document.querySelector(".team-draft textarea:enabled")?.value === "留在统筹的私聊"'),
      "The coordinator's private draft was confused with the group");
    await choose(role);
    await ready(".team-private-heading");
    await click(".sidebar-brand button");
    await check(pinned, "");
    console.log(JSON.stringify({ sameRole: true, narrowReturn: true, fresh: true, archivedFallback: true }));
  },
});

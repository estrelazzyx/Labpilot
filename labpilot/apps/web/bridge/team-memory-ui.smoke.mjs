import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { roleSources } from "./role-deliverables.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const approved = "APPROVED-A-59 使用参与者级切分。";
const hidden = "UNSELECTED-A-73 仅留在数据审查私聊。";
const bPrivate = "PRIVATE-B-83 仅留在训练诊断私聊。";
const calls = [];

await runTeamBrowser({
  fixtureName: "memory-ui", captures: process.env.LABPILOT_MEMORY_CAPTURES,
  onModel(body) {
    const system = body.messages.find(row => row.role === "system").content;
    const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
    assert.ok(role);
    const content = body.messages.find(row => row.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.deepEqual(input.sources, roleSources(role.id));
    assert.equal(body.model, role.id === "diagnostics" ? "fixture-b" : "fixture-a");
    calls.push({ role: role.id, model: body.model, input });
    return input.roleMemory && role.id === "splits" ? {
      exposure: "从当前请求和已批准背景核对分组风险。",
      isolation: "对参与者做分组隔离，预处理只使用训练切分。[1]",
      gate: "记录分组隔离清单并复核交集。",
    } : caseDeliverables[role.id];
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const draft = ".team-draft textarea";
    const inspector = ".team-chat-heading [aria-controls=desktop-team-inspector]";
    const send = async (text, use = false) => {
      const count = calls.length;
      const existing = await evaluate("document.querySelectorAll('.team-answer').length");
      await input(draft, text);
      await until(ready(".team-compose button.primary:not(:disabled)"), "Composer could not submit " + text);
      if (use) await click(".team-memory-toggle input");
      await click(".team-compose button.primary");
      await until(async () => calls.length === count + 1 && await has('[data-team-active="false"]') &&
        await evaluate("document.querySelectorAll('.team-answer').length") === existing + 1, "Reply did not finish for " + text);
      return calls.at(-1);
    };
    const assertNoPrivate = call => assert.doesNotMatch(JSON.stringify(call.input), /APPROVED-A-59|UNSELECTED-A-73|PRIVATE-B-83/);

    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="训练诊断模板模型"]'), "Research template did not open");
    await select('[aria-label="训练诊断模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Template did not open the group conversation");
    assertNoPrivate(await send("@数据审查 保存前群聊 A"));
    assertNoPrivate(await send("@训练诊断 保存前群聊 B"));
    await input(draft, "切换私聊之前的群聊草稿");
    await click(inspector);
    await click(".team-inspector-nav button:nth-child(2)");
    await until(ready('.team-open-private[aria-label="私聊 数据审查"]'), "Group members did not show private entry");
    await capture("01-members-private-entry");
    await click('.team-open-private[aria-label="私聊 数据审查"]');
    await until(async () => await read(".team-private-heading h2") === "数据审查", "Did not enter private conversation A");
    assert.equal(await value(draft), "");
    assert.equal(await has('.team-recipient'), false);
    const first = await send(approved + "\n" + hidden);
    assert.equal(first.role, "splits");
    assert.deepEqual(first.input.history, []);
    const follow = await send("继续私聊 A 的上轮讨论。");
    assert.match(JSON.stringify(follow.input.history), /UNSELECTED-A-73/);
    await capture("02-private-chat-a");

    // The narrowest side-by-side layout still needs every private-chat tab and Close.
    await click(inspector);
    await until(ready('.team-inspector-nav button[aria-pressed=true]:focus'), "Detail controls did not receive focus");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1041, height: 720, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`(() => {
      const nav = document.querySelector(".team-inspector-nav");
      const bounds = nav.getBoundingClientRect();
      return nav.scrollWidth <= nav.clientWidth + 1 && [...nav.querySelectorAll("button")].every(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right + 1;
      });
    })()`), true);
    await capture("02b-private-details");
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(ready(inspector + '[aria-expanded=false]:focus'), "Escape did not return to the details toggle");
    await cdp("Emulation.clearDeviceMetricsOverride");
    await click(inspector);
    await click(".team-inspector-nav button:nth-child(2)");
    await until(ready('.team-open-private[aria-label="私聊 训练诊断"]'), "Private conversation missed other members");
    await click('.team-open-private[aria-label="私聊 训练诊断"]');
    await until(async () => await read(".team-private-heading h2") === "训练诊断", "Did not enter private conversation B");
    const second = await send(bPrivate);
    assert.equal(second.model, "fixture-b");
    assert.deepEqual(second.input.history, []);
    assert.doesNotMatch(await read(".team-transcript"), /UNSELECTED-A-73/);

    await click(".team-return-group");
    // The cached draft can appear before the group messages and member list arrive.
    await until(async () => await has(".team-recipient") && await evaluate("document.querySelectorAll('.team-answer').length") === 2,
      "Expected both group replies before checking private message isolation");
    await until(async () => await value(draft) === "切换私聊之前的群聊草稿", "Group draft was lost across private navigation");
    assert.doesNotMatch(await read(".team-transcript"), /PRIVATE-B-83|UNSELECTED-A-73/);
    assert.doesNotMatch(await read(".team-history-list"), /APPROVED-A-59|PRIVATE-B-83/);
    await click(inspector);
    if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
    await until(ready('.team-open-private[aria-label="私聊 数据审查"]:enabled'), "Private entry A did not return with the group roster");
    await click('.team-open-private[aria-label="私聊 数据审查"]');
    await until(ready(".team-user .team-memory-save"), "Private history A did not restore");
    const firstId = await evaluate("document.querySelector('.team-user').id");
    await click("#" + firstId + " .team-memory-save");
    await until(ready(".team-memory-dialog[open]"), "The memory editor did not open");
    await input(".team-memory-dialog textarea", approved);
    const modelCallsBeforeSave = calls.length;
    await click(".team-memory-dialog button.primary");
    await until(ready(".team-memory-scope"), "The scope preview did not render");
    assert.equal(await read(".team-memory-dialog blockquote"), approved);
    assert.match(await read(".team-memory-scope"), /项目.*团队.*角色数据审查.*仅在同团队群聊/);
    await capture("03-memory-confirmation");
    await click(".team-memory-dialog button.primary");
    await until(ready(".team-memory-list article"), "The confirmed role memory was not listed");
    assert.equal(calls.length, modelCallsBeforeSave);
    assert.doesNotMatch(await read(".team-memory-list"), /UNSELECTED-A-73/);
    await capture("04-memory-management");
    await cdp("Page.reload");
    await until(ready(".team-user .team-memory-save"), "Private view was not restored after reload");
    await click(".team-memory-open");
    await until(ready(".team-memory-list article"), "Saved memory was lost on browser reload");
    await click(".team-return-group");
    await until(ready(".team-recipient"), "Previous group did not reopen");
    assertNoPrivate(await send("@数据审查 保持默认关闭"));
    const used = await send("@数据审查 本轮启用已确认片段", true);
    assert.equal(used.role, "splits");
    assert.deepEqual(used.input.roleMemory, [approved]);
    assert.doesNotMatch(JSON.stringify(used.input), /UNSELECTED-A-73|PRIVATE-B-83/);
    await until(ready(".team-memory-sources button"), "Group message did not show the memory provenance");
    await capture("05-group-memory-provenance");
    assertNoPrivate(await send("@训练诊断 本轮启用检查", true));
    assert.doesNotMatch(await read(".team-transcript"), /UNSELECTED-A-73|PRIVATE-B-83/);

    await click(".team-memory-sources button");
    await until(async () => await read(".team-private-heading h2") === "数据审查", "Provenance did not reopen the scoped source");
    assert.equal(await has("#" + firstId), true);
    await click(".team-memory-open");
    await until(ready(".team-memory-list article .team-actions button"), "Memory controls did not load");
    await click(".team-memory-list article .team-actions button");
    await until(async () => (await read(".team-memory-list article strong"))?.startsWith("已停用"), "Memory was not disabled");
    await click(".team-return-group");
    await until(ready(".team-recipient"), "Group did not reopen after disabling");
    assertNoPrivate(await send("@数据审查 停用后复核", true));
    await click(".team-memory-sources button");
    await until(ready(".team-memory-open"), "Private source did not reopen for deletion");
    await click(".team-memory-open");
    await until(async () => (await read(".team-memory-list article strong"))?.startsWith("已停用"), "Disabled state did not survive navigation");
    await capture("06-memory-disabled");
    await click(".team-memory-list article .team-actions button:nth-child(2)");
    assert.match(await read(".team-memory-list article .team-actions button:nth-child(2)"), /确认删除/);
    await click(".team-memory-list article .team-actions button:nth-child(2)");
    await until(async () => !await has(".team-memory-list article"), "Deleted memory remained listed");
    await click(".team-return-group");
    await until(ready(".team-recipient"), "Group did not reopen after deletion");
    assertNoPrivate(await send("@数据审查 删除后复核", true));
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    console.log(JSON.stringify({ browser: "Chromium", localModelCalls: calls.length, configuredModels: 2,
      privateContinuity: true, otherRoleIsolated: true, groupDraftRestored: true, persistedAcrossReload: true,
      consentBeforeModel: true, auditSourceOpened: true, disabledMemoryExcluded: true, deletedMemoryExcluded: true }));
  },
});

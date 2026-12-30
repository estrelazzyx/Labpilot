import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_MODEL_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const calls = [];
const privateDraft = "只用于 UI 的合成草稿 MODEL-DRAFT-31";
const setting = (letter) => JSON.stringify(["local-" + letter, "fixture-" + letter]);

await runTeamBrowser({
  fixtureName: "model-readiness-ui", alternateMockRoutes: true, captures,
  async onModel(body, route) {
    const letter = body.model.slice(-1);
    assert.equal(route, "/" + letter + "/v1/chat/completions");
    const contents = body.messages.map(item => typeof item.content === "string" ? item.content : item.content?.map(part => part.text).join(""));
    if (contents.includes("Reply OK.")) {
      calls.push({ kind: "probe", model: body.model, route });
      assert.deepEqual(body.messages.map(message => message.role), ["user"]);
      assert.deepEqual(contents, ["Reply OK."]);
      assert.equal(body.max_tokens ?? body.max_completion_tokens, 8);
      if (letter === "a") return "OK";
      if (calls.filter(call => call.kind === "probe" && call.model === "fixture-b").length === 1) return { fixtureErrorStatus: 403 };
      await delay(11_000);
      return "late reply";
    }
    const role = researchPack.roles.find(member => contents[0].includes("Role: " + member.name + "\n"));
    assert.equal(role?.id, "splits");
    calls.push({ kind: "team", model: body.model, route });
    return caseDeliverables.splits;
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const draft = ".team-draft textarea";
    const opener = '[aria-label="查看本轮模型就绪"]';
    const close = '.team-model-dialog [aria-label="关闭模型检查"]';
    const row = role => '.team-model-dialog [data-model-role="' + role + '"]';
    const enableSend = ".team-compose button.primary:not(:disabled)";
    const recipient = '.team-recipient select';
    const send = async (message, expectedCalls) => {
      await input(draft, message);
      await until(ready(enableSend), "Composer unavailable: " + message);
      await click(enableSend);
      await until(async () => calls.length >= expectedCalls && await has('[data-team-active="false"]') &&
        (await read(".team-transcript"))?.includes(caseDeliverables.splits.exposure), "No model response: " + message);
    };
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not load");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Research template missing");
    await select('[aria-label="数据审查模板模型"]', setting("b"));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Created team has no group");
    await input(draft, privateDraft);
    await click(opener);
    await until(ready("dialog.team-model-dialog[open]"), "Model check dialog not open");
    assert.match(await read(row("main")), /local-a \/ fixture-a.*未测试连接/s);
    assert.match(await read(row("splits")), /local-b \/ fixture-b.*未测试连接/s);
    assert.equal(calls.length, 0);
    await capture("01-模型就绪-未测试");
    await click(row("main") + " button");
    await until(ready(row("main") + ' [data-model-probe="passed"]'), "Provider A did not pass");
    await click(row("splits") + " button");
    await until(ready(row("splits") + ' [data-model-probe="failed"]'), "Provider B rejection was not distinguished");
    assert.deepEqual(calls.map(call => [call.kind, call.model]), [["probe", "fixture-a"], ["probe", "fixture-b"]]);
    assert.doesNotMatch(await read(row("splits")), /Local mock connection rejected/);
    await capture("02-模型就绪-两家厂商结果");
    await click(row("splits") + " button");
    await until(ready(row("splits") + ' [data-model-probe="timeout"]'), "Provider B exceeded the probe deadline");
    await capture("05-显式连接测试超时");
    await click(close);
    assert.equal(await evaluate("document.querySelector('.team-draft textarea').value"), privateDraft);

    await click(opener);
    await click(".team-model-dialog footer button:nth-child(2)");
    await until(ready('.team-editor [aria-label="角色 2 模型"]'), "Team configuration link did not open");
    const roleIndex = researchPack.roles.findIndex(role => role.id === "splits");
    await select('.team-editor [aria-label="角色 ' + roleIndex + ' 模型"]', setting("a"));
    await capture("03-变更新会话模型");
    await click(".team-editor button.primary");
    await until(ready(recipient), "Group view did not return");
    assert.equal(await evaluate("document.querySelector('.team-draft textarea').value"), privateDraft);
    await select(recipient, "role/splits");
    await send("旧会话模型标记", 4);
    assert.deepEqual(calls.at(-1), { kind: "team", model: "fixture-b", route: "/b/v1/chat/completions" });
    await until(async () => (await read(".team-history-list button[aria-current=true]"))?.includes("旧会话模型标记"), "Original conversation title missing");
    await click("#team-navigation .team-side-heading button:not(:disabled)");
    await until(ready(".team-case"), "New conversation was not initialized");
    await select(recipient, "role/splits");
    await send("新会话模型标记", 5);
    assert.deepEqual(calls.at(-1), { kind: "team", model: "fixture-a", route: "/a/v1/chat/completions" });
    const oldIndex = await evaluate("Array.from(document.querySelectorAll('.team-history-list > button')).findIndex(i => i.textContent.includes('旧会话模型标记'))");
    assert.ok(oldIndex >= 0);
    await click(".team-history-list > button:nth-child(" + (oldIndex + 1) + ")");
    await until(async () => (await read(".team-transcript"))?.includes("旧会话模型标记"), "Could not return to original");
    await click(opener);
    await click(".team-model-dialog footer button:first-child");
    await until(ready(".provider-row:not(.add):nth-of-type(2)"), "Local providers not visible in settings");
    const providerB = await evaluate("Array.from(document.querySelectorAll('.provider-row')).findIndex(button => button.textContent.includes('local-b'))");
    assert.ok(providerB >= 0);
    await click(".provider-row:nth-of-type(" + (providerB + 1) + ")");
    await click('[aria-label="删除供应商"]');
    await click(".confirm-dialog .danger-action");
    await until(async () => (await evaluate("Array.from(document.querySelectorAll('.provider-row')).every(button => !button.textContent.includes('local-b'))")), "Settings did not remove the local mock provider");
    await click(".settings-back");
    await cdp("Page.reload");
    await until(ready(recipient), "Conversation snapshot did not reload");
    await select(recipient, "role/splits");
    await input(draft, "本机缺少原厂商时保留合成草稿");
    await until(ready(".team-model-blocked"), "Missing local config was not identified");
    assert.equal(await has(enableSend), false);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 760, height: 568, deviceScaleFactor: 1, mobile: false });
    await click(opener);
    assert.match(await read(row("splits")), /local-b \/ fixture-b.*未授权/s);
    assert.equal(await has(row("splits") + " button"), false);
    await capture("04-窄窗-原模型缺项");
    await click(".team-model-dialog footer button:first-child");
    await until(async () => !await has(".team-model-dialog[open]") &&
      await has(".settings-back"), "Model settings repair link did not open");
    assert.equal(await evaluate("document.querySelector('.team-draft textarea').value"), "本机缺少原厂商时保留合成草稿");
    assert.equal(calls.length, 5);
    console.log(JSON.stringify(calls));
  },
});

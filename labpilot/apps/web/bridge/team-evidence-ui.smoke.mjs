import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const excerpt = "分词词表、标准化参数和缺失值填充统计只能从训练集估计，并将同一变换作用于其他切分。";
const privateMarker = "LOCAL-PRIVATE-86";
const derivedMarker = "保留拟合数据分组清单以核对边界。";
const calls = [];

await runTeamBrowser({
  fixtureName: "evidence-ui", captures: process.env.LABPILOT_EVIDENCE_CAPTURES,
  onModel(body) {
    const system = body.messages.find(item => item.role === "system").content;
    const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
    assert.ok(role);
    assert.equal(body.model, role.id === "diagnostics" ? "fixture-b" : "fixture-a");
    const content = body.messages.find(item => item.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    calls.push({ role: role.id, model: body.model, input });
    if (system.includes("TEAM_PRIVATE_EVIDENCE")) {
      const source = input.candidates.find(candidate => candidate.excerpt.includes(excerpt));
      assert.equal(input.history, undefined);
      return { citationId: source.citationId, excerpt };
    }
    return input.privateEvidence && role.id === "splits"
      ? {
        exposure: "标准化参数应仅由训练集估计，先排查分割前的全量拟合。",
        isolation: "冻结训练集参数后，对验证和测试沿用相同变换。",
        gate: derivedMarker,
      } : caseDeliverables[role.id];
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const count = () => evaluate("document.querySelectorAll('.team-answer,.team-discussion').length");
    const draft = ".team-draft textarea";
    const inspect = ".team-chat-heading [aria-controls=desktop-team-inspector]";
    const groupChip = '[aria-label="本轮使用的团队证据"] button';
    const openMember = async () => {
      await click(inspect);
      await until(ready(".team-inspector-nav"), "Inspector did not open");
      if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
      await click('.team-open-private[aria-label="私聊 数据审查"]');
      await until(ready(".team-private-heading"), "Data reviewer private view did not load");
    };
    const send = async (text, expected = 1) => {
      const before = await count();
      await input(draft, text);
      await until(ready(".team-compose button.primary:not(:disabled)"), "Composer not ready");
      await click(".team-compose button.primary");
      await until(async () => await has('[data-team-active="false"]') && await count() >= before + expected, "Missing final response for " + text);
    };

    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="训练诊断模板模型"]'), "Role template did not open");
    await select('[aria-label="训练诊断模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Saved group did not open");
    await openMember();

    await send("帮我找海王星螺旋虫的证据。");
    assert.match(await read(".team-transcript"), /没有找到可用/);
    assert.equal(calls.length, 0);
    await send("帮我找一下标准化参数的证据，先别发到群里。");
    assert.match(await read(".team-transcript"), /仅在私聊使用/);
    assert.doesNotMatch(await read(".team-transcript"), /已自动加入团队证据/);
    await capture("01-private-only");
    const mode = ".team-evidence-compose button";
    const scope = ".team-evidence-compose input[type=checkbox]";
    await click(mode);
    await input(draft, "标准化参数的处理规范");
    await until(ready(scope + ":not(:checked):not(:disabled)"), "Privacy option did not appear");
    await click(scope);
    assert.match(await read(".team-evidence-compose"), /本轮证据不会加入团队/);
    await capture("02-private-before-send");
    await send("标准化参数的处理规范");
    await send("帮我找标准化参数的证据，要求是“只给我看”。");
    assert.equal(calls.length, 3);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.team-answer')).filter(row => row.textContent.includes('仅在私聊使用')).length"), 3);
    assert.equal(await has(".team-memory-dialog"), false);
    await cdp("Page.reload");
    await until(ready(".team-private-heading .team-identity-avatar"), "Private chat did not restore");
    await until(async () => (await read(".team-transcript"))?.includes("仅在私聊使用"), "Privacy result missing after reload");
    assert.doesNotMatch(await read(".team-transcript"), /已自动加入团队证据/);
    assert.equal(calls.length, 3);
    await capture("03-private-after-refresh");
    await click(".team-return-group");
    await until(ready(".team-recipient"), "Group did not restore after private-only request");
    await send("@数据审查 标准化参数应该从哪里估计？");
    assert.equal(calls.at(-1).input.privateEvidence, undefined);
    await openMember();

    await send("帮我找一下标准化参数的证据 " + privateMarker);
    assert.match(await read(".team-transcript"), /已自动加入团队证据/);
    assert.ok((await read(".team-transcript")).includes(excerpt));
    assert.equal(calls.length, 5);
    assert.equal(await has(".team-memory-dialog"), false);
    await capture("04-default-auto-save");

    await click(".team-return-group");
    await until(ready(".team-recipient"), "Group did not restore");
    await send("@数据审查 标准化参数应该从哪里估计？");
    const reviewed = calls.at(-1);
    assert.equal(reviewed.role, "splits");
    assert.equal(reviewed.input.privateEvidence[0].excerpt, excerpt);
    assert.match(reviewed.input.privateEvidence[0].citationId, /^L-/);
    assert.doesNotMatch(JSON.stringify(reviewed.input), /LOCAL-PRIVATE-86/);
    await until(ready(groupChip), "No group provenance badge");
    await capture("02-group-evidence-source");
    await send("@训练诊断 标准化参数也会导致问题吗？");
    assert.equal(calls.at(-1).model, "fixture-b");
    assert.equal(calls.at(-1).input.privateEvidence, undefined);

    await select(".team-recipient select", "discussion");
    const beforeDiscussion = calls.length;
    await send("请全队核对标准化参数。", 7);
    assert.deepEqual(calls.slice(beforeDiscussion).filter(call => call.input.privateEvidence).map(call => call.role), ["splits"]);
    assert.doesNotMatch(JSON.stringify(calls.slice(beforeDiscussion).filter(call => call.role !== "splits")), /保留拟合数据分组清单以核对边界|LOCAL-PRIVATE-86/);

    await click(groupChip);
    await until(ready(".team-private-heading"), "Evidence provenance could not reopen the original private chat");
    assert.match(await read(".team-transcript"), /已自动加入团队证据/);
    await click(".team-evidence-open");
    await until(ready(".team-evidence-panel article"), "Evidence manager did not load");
    await capture("03-evidence-management");
    await click(".team-evidence-panel input");
    await until(ready(".team-evidence-panel input:not(:checked):not(:disabled)"), "Role automation remained enabled");
    await click(".team-return-group");
    await until(ready(".team-recipient"), "Could not return to group");
    await send("@数据审查 停用后再核对标准化参数。");
    assert.equal(calls.at(-1).input.privateEvidence, undefined);
    console.log(JSON.stringify({ browser: "Chromium", modelCalls: calls.length, models: 2, naturalPrivateRequest: true, explicitPrivateScope: true, adoptedQuotedPrivacy: true, persistedAfterReload: true,
      scopedMention: true, scopedDiscussion: true, sourceOpened: true, disabledExcluded: true }));
  },
});

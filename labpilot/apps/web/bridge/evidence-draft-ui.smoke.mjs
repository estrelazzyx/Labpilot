import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const baseline = process.env.LABPILOT_DRAFT_BASELINE === "1";
const calls = [];
const topic = "标准化参数的处理规范";
const excerpt = "分词词表、标准化参数和缺失值填充统计只能从训练集估计，并将同一变换作用于其他切分。";
await runTeamBrowser({
  fixtureName: "evidence-draft",
  captures: process.env.LABPILOT_DRAFT_CAPTURES,
  appDist: process.env.LABPILOT_DRAFT_BASELINE_DIST,
  onModel(body) {
    const system = body.messages.find(item => item.role === "system").content;
    const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
    const content = body.messages.find(item => item.role === "user").content;
    const data = JSON.parse(typeof content === "string" ? content : content[0].text);
    calls.push({ role: role.id, evidence: system.includes("TEAM_PRIVATE_EVIDENCE"), data });
    if (system.includes("TEAM_PRIVATE_EVIDENCE")) {
      const source = data.candidates.find(item => item.excerpt.includes(excerpt));
      assert.ok(source);
      return { citationId: source.citationId, excerpt };
    }
    return caseDeliverables[role.id];
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const draft = ".team-draft textarea";
    const mode = ".team-evidence-compose button";
    const privacy = ".team-evidence-compose input:checked";
    const send = ".team-compose button.primary";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const text = () => evaluate("document.querySelector('.team-draft textarea')?.value");
    const open = async (role, waitForDraft = true) => {
      if (!await has('.team-inspector-nav')) await click(".team-inspector-toggle");
      if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
      await click('.team-open-private[aria-label="私聊 ' + role + '"]');
      await until(async () => (await read(".team-private-heading h2")) === role, "Private chat failed to open: " + role);
      if (waitForDraft) await until(() => has(mode + ":not(:disabled)"), "Draft field did not become ready");
    };
    const resume = async (name, expected) => {
      await until(async () => (await read(".team-private-heading h2")) === name && (await text()) === expected, "Draft did not restore");
    };
    const sendExpect = async marker => {
      const before = calls.length;
      await until(() => has(send + ":not(:disabled)"), "Send disabled");
      await click(send);
      await until(async () => calls.length === before + 1 && (await read(".team-transcript"))?.includes(marker) &&
        await has('[data-team-active="false"]'), "Expected answer was not saved: " + marker);
    };

    await until(() => has(".team-empty .team-template-open:not(:disabled)"), "Team home not ready");
    await click(".team-empty .team-template-open");
    await until(() => has('[aria-label="训练诊断模板模型"]'), "Template not ready");
    await select('[aria-label="训练诊断模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(() => has(".team-case"), "Group not ready");
    await open("数据审查");
    await click(mode);
    await input(draft, topic);
    await click(".team-evidence-compose input");
    await open("训练诊断");
    assert.equal(await text(), "");
    assert.equal(await has(privacy), false);
    await input(draft, "普通对话诊断草稿");
    if (!baseline) await evaluate(`(() => {
      const original = WebSocket.prototype.send;
      WebSocket.prototype.send = function (message) {
        if (typeof message === "string") {
          const command = JSON.parse(message);
          if (command.type === "desktop_draft_get" && command.privateDraft) {
            WebSocket.prototype.send = original;
            setTimeout(() => original.call(this, message), 900);
            return;
          }
        }
        return original.call(this, message);
      };
    })()`);
    await open("数据审查", baseline);
    if (!baseline) {
      assert.equal(await has(send + ":disabled"), true);
      assert.equal(await has(draft + ":disabled"), true);
      assert.equal(calls.length, 0);
    }
    await resume("数据审查", topic);
    if (baseline) {
      assert.equal(await has(mode + '[aria-pressed="true"]'), false);
      assert.equal(await has(privacy), false);
      await capture("00-baseline-scope-lost");
      await cdp("Page.reload");
      await resume("数据审查", topic);
      assert.equal(await has(privacy), false);
      console.log(JSON.stringify({ baseline: "0.25.1", textRestored: true, modeLost: true, privacyLost: true, modelCalls: calls.length }));
      return;
    }

    assert.equal(await has(mode + '[aria-pressed="true"]'), true);
    assert.equal(await has(privacy), true);
    assert.equal(calls.length, 0);
    await capture("01-scope-after-role-switch");
    await until(() => evaluate("Object.keys(sessionStorage).every(key => !key.startsWith('labpilot.privateDraft:'))"),
      "Private draft acknowledgment never reached the browser");
    await cdp("Page.reload");
    await resume("数据审查", topic);
    await until(() => has(privacy), "Privacy was lost after refresh");
    assert.equal(await has(mode + '[aria-pressed="true"]'), true);
    await capture("02-scope-after-refresh");
    assert.equal(calls.length, 0);
    await evaluate(`(() => {
      const original = WebSocket.prototype.send;
      WebSocket.prototype.send = function (message) {
        if (typeof message === "string") {
          const command = JSON.parse(message);
          if (command.type === "team_prompt") {
            WebSocket.prototype.send = original;
            return original.call(this, JSON.stringify({ ...command, evidencePrivate: false }));
          }
        }
        return original.call(this, message);
      };
    })()`);
    await click(send);
    await until(async () => (await read(".team-compose [role=alert]"))?.includes("发送未获确认"), "Expected Bridge rejection");
    assert.equal(calls.length, 0);
    assert.equal(await text(), topic);
    assert.equal(await has(privacy), true);
    await sendExpect("仅在私聊使用");
    assert.ok(calls.at(-1).evidence);
    assert.equal(await text(), "");
    assert.equal(await has(mode + '[aria-pressed="true"]'), false);
    await click(".team-evidence-open");
    await until(async () => (await read(".team-evidence-panel"))?.includes("暂无通过核对的证据"), "Private-only result entered team evidence");
    await capture("03-private-evidence-not-saved");
    await click(".team-return-group");
    await until(() => has(".team-recipient"), "Group not restored");
    await input(draft, "@数据审查 标准化参数应该从哪里估计？");
    await sendExpect("阻断条件");
    assert.equal(calls.at(-1).data.privateEvidence, undefined);
    await open("训练诊断");
    await resume("训练诊断", "普通对话诊断草稿");
    assert.equal(await has(privacy), false);
    await open("数据审查");
    await until(async () => await text() === "", "Successful send did not clear the draft");
    await click(mode);
    await input(draft, topic);
    await click(".team-evidence-compose input");
    await click(".team-compose .clear-draft");
    await cdp("Page.reload");
    await resume("数据审查", "");
    assert.equal(await has(mode + '[aria-pressed="true"]'), false);
    assert.equal(await has(privacy), false);
    await input(draft, "帮我找标准化参数的证据");
    await sendExpect("已自动加入团队证据");
    await click(".team-return-group");
    await until(() => has(".team-recipient"), "Group not restored");
    await input(draft, "@数据审查 标准化参数应该从哪里估计？");
    const before = calls.length;
    await click(send);
    await until(() => calls.length === before + 1 && !!calls.at(-1)?.data.privateEvidence, "Default automatic reuse missing");
    assert.equal(calls.at(-1).data.privateEvidence[0].excerpt, excerpt);
    console.log(JSON.stringify({ roleSwitch: true, reload: true, explicitMode: true, privateScope: true, cleared: true,
      normalOtherRoleDraft: true, privateNotReused: true, failedSendPreservedScope: true, draftLoadingBlockedSend: true, emptyTeamEvidence: true, defaultReuse: true, calls: calls.length }));
  },
});

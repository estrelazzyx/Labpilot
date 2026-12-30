import assert from "node:assert/strict";
import { leakageCase } from "../src/agent/leakage-case.ts";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { roleCards, roleSources } from "./role-deliverables.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const calls = [];
await runTeamBrowser({
  fixtureName: "role-ui", appearance: "system", captures: process.env.LABPILOT_IDENTITY_CAPTURES ?? process.env.LABPILOT_ROLE_CAPTURES,
  onModel(body) {
    const system = body.messages.find(row => row.role === "system").content;
    const name = /Role: (.+)/.exec(system)?.[1];
    const role = researchPack.roles.find(member => member.name === name);
    assert.ok(role && Object.hasOwn(caseDeliverables, role.id), system);
    const content = body.messages.find(row => row.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    assert.deepEqual(input.sources, roleSources(role.id));
    assert.equal(body.model, ["splits", "evaluation"].includes(role.id) ? "fixture-b" : "fixture-a");
    calls.push({ role: role.id, model: body.model, input });
    return input.handoff && role.id === "evaluation" ? {
      protocol: "收到数据审查的 184/200 重叠记录。先用零组重叠清单复核，再冻结训练集拟合参数。",
      metrics: "现有 0.96 仅登记为泄漏切分下的历史记录。洁净验证与独立测试分别报告 AUROC 和组级区间。[1]",
      records: "验收需附组 ID 交集报告、拟合数据摘要、切分哈希和匹配预算的对照结果。",
    } : caseDeliverables[role.id];
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const ready = selector => () => has(selector);
    const results = () => evaluate("[...document.querySelectorAll('.team-deliverable')].map(node => node.textContent)");

    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
    await click(".team-empty .team-template-open");
    await until(ready(".team-research-template fieldset:nth-child(7)"), "Seven-role template did not open");
    for (const name of ["数据审查", "评估复现"]) {
      await select('[aria-label="' + name + '模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    }
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Preset install did not open the saved conversation");
    await click(".team-case");
    assert.equal(await evaluate("document.querySelector('.team-draft textarea').value"), leakageCase);
    await click(".team-compose button.primary");
    await until(async () => (await results()).length === 7 && await has('[data-team-active="false"]'), "Seven validated results did not render");
    assert.deepEqual(new Set(await results()), new Set(Object.values(roleCards).map(card => card.title)));
    assert.equal(calls.length, 7);
    assert.deepEqual(new Set(calls.map(call => call.model)), new Set(["fixture-a", "fixture-b"]));
    assert.ok(calls.every(call => call.input.question === leakageCase));
    assert.equal(calls.at(-1).input.findings.length, 6);

    const findRow = title => evaluate(`[...document.querySelectorAll('article[data-message-id]')].find(node => node.querySelector('.team-deliverable')?.textContent === ${JSON.stringify(title)})?.id`);
    const source = "#" + await findRow("数据泄漏审计");
    const identities = await evaluate(`[...document.querySelectorAll('.team-transcript article:not(.team-report)')].map(row => ({
      name: row.querySelector('.team-message-name').textContent,
      icon: row.querySelector('header > .team-identity-avatar').dataset.icon,
      aligned: (() => {
        const avatar = row.querySelector('header > .team-identity-avatar').getBoundingClientRect();
        const card = row.getBoundingClientRect();
        return row.dataset.person === 'user' ? avatar.left > card.right : avatar.right < card.left;
      })(),
    }))`);
    assert.equal(identities.length, 8);
    assert.equal(new Set(identities.map(item => item.icon)).size, 8);
    assert.ok(identities.every(item => item.aligned));
    assert.equal(identities[0].name, "你");
    assert.deepEqual(new Set(identities.slice(1).map(item => item.name)), new Set(researchPack.roles.map(role => role.name)));
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await until(() => has('html[data-theme="light"]'), "Light theme did not apply");
    await evaluate("document.querySelector('.team-transcript').scrollTop = 0");
    await capture("01-group-light");
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await cdp("Emulation.setDeviceMetricsOverride", { width: 600, height: 825, deviceScaleFactor: 1, mobile: false });
    await until(() => has('html[data-theme="dark"]'), "Dark theme did not apply");
    assert.equal(await evaluate("innerWidth === 600 && document.documentElement.scrollWidth <= innerWidth"), true);
    await capture("02-group-dark-narrow");
    await cdp("Emulation.clearDeviceMetricsOverride");
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    const main = "#" + await findRow("研究决策摘要");
    await evaluate(`document.querySelector(${JSON.stringify(main)}).scrollIntoView({ block: "end" })`);
    if (!process.env.LABPILOT_IDENTITY_CAPTURES) await capture("01-team-deliverables");
    const papers = "#" + await findRow("论文证据卡");
    await evaluate(`document.querySelector(${JSON.stringify(papers)}).scrollIntoView({ block: "start" })`);
    if (!process.env.LABPILOT_IDENTITY_CAPTURES) await capture("01b-team-deliverables-top");
    const inspector = ".team-chat-heading [aria-controls=desktop-team-inspector]";
    await click(inspector);
    await until(ready(".team-inspector-nav"), "Team inspector did not open");
    await click('.team-inspector-nav button:nth-child(2)');
    await until(ready(".team-role-card"), "Role cards did not render in the members panel");
    assert.equal(await evaluate("document.querySelectorAll('.team-role-card').length"), 7);
    await click(".team-role-status:nth-of-type(4) .team-role-card summary");
    await capture("03-members");
    await click(inspector);
    await until(async () => !await has(".team-inspector-nav"), "Team inspector did not close");
    await click(source + " .team-reply-button:not(.team-message-toggle)");
    await until(async () => {
      const error = await evaluate("document.querySelector('.team-compose [role=alert]')?.textContent");
      assert.ok(!error, error);
      return has(".team-handoff-dialog[open]");
    }, "Handoff preview did not open");
    const preview = await evaluate("document.querySelector('.team-handoff-dialog blockquote').textContent");
    assert.match(preview, /184\/200/);
    assert.doesNotMatch(preview, /\[1\]/);
    assert.equal(calls.length, 7);
    assert.equal(await has(".team-handoff-dialog button.primary:disabled"), true);
    await select(".team-handoff-dialog select", "evaluation");
    if (!process.env.LABPILOT_IDENTITY_CAPTURES) await capture("03-handoff-preview");
    await click(".team-handoff-dialog button.primary");
    await until(async () => (await results()).length === 8 && await has('[data-team-active="false"]'), "Confirmed handoff did not finish");
    assert.equal(calls.length, 8);
    const sent = calls.at(-1);
    assert.equal(sent.role, "evaluation");
    assert.equal(sent.input.handoff.text, preview);
    assert.equal(sent.input.handoff.title, "数据泄漏审计");
    assert.equal(sent.input.history, undefined);
    assert.equal(await evaluate("document.querySelector('.team-answer.team-message:last-of-type')?.textContent.includes('收到数据审查的 184/200 重叠记录')"), true);
    assert.equal(await has('.team-answer .team-quote a[href="' + source + '"] .team-identity-avatar[data-icon=splits]'), true);
    await evaluate("document.querySelectorAll('.team-answer')[document.querySelectorAll('.team-answer').length - 1].scrollIntoView({ block: 'end' })");
    if (!process.env.LABPILOT_IDENTITY_CAPTURES) await capture("04-handoff-result");
    await click('.team-answer .team-quote a[href="' + source + '"]');
    await until(ready(source + ' .team-message-toggle[aria-expanded="true"]'), "Handoff reference did not open the original delivery");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await click(inspector);
    await until(ready(".team-inspector-nav"), "Members panel did not reopen");
    if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
    await click('.team-open-private[aria-label="私聊 数据审查"]');
    await until(ready(".team-private-heading .team-identity-avatar[data-icon=splits]"), "Private header has no role identity");
    assert.equal(await evaluate("document.querySelector('.team-private-heading h2').textContent"), "数据审查");
    assert.match(await evaluate("document.querySelector('.team-private-heading small').textContent"), /角色私聊.*深度学习实验组/);
    await input(".team-draft textarea", "请从数据审查的角度复核分组切分。");
    await click(".team-compose button.primary");
    await until(ready(".team-answer [data-icon=splits]"), "Private model reply did not display role identity");
    assert.equal(calls.length, 9);
    await capture("04-private-light");
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await cdp("Emulation.setDeviceMetricsOverride", { width: 600, height: 825, deviceScaleFactor: 1, mobile: false });
    await until(() => has('html[data-theme="dark"]'), "Private dark theme did not apply");
    assert.equal(await evaluate("innerWidth === 600 && document.documentElement.scrollWidth <= innerWidth"), true);
    await capture("05-private-dark-narrow");
    await click(".team-return-group");
    await until(ready(".team-message [data-icon=main]"), "Return did not restore the original group");
    console.log(JSON.stringify({ browser: "Chromium", roleDeliverables: 7, configuredModels: 2,
      receiverOnlyAfterConfirmation: true, previewMatchesModelInput: true, originalQuoteOpened: true, distinctIdentities: identities.length,
      dualTheme: true, narrowLayout: true, privateRoundTrip: true, localModelCalls: calls.length }));
  },
});

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_TEAM_NAV_CAPTURES;
const baseline = process.env.LABPILOT_BASELINE_DIST;
const longNames = process.env.LABPILOT_TEAM_LONG_NAMES === "1";
const emptyModels = process.env.LABPILOT_TEAM_EMPTY === "1";
if (captures) await mkdir(captures, { recursive: true });

const groupQuestion = "合成验收：验证集的参与者需要和训练集分开吗？";
const privateQuestion = "私下复核：分组清单还缺哪一项？";
const groupDraft = "下一步整理训练集和验证集的参与者清单。";
const privateDraft = "留在私聊：补记同一参与者的重复记录。";
const groupReply = "训练集和验证集按参与者分组，先检查同一参与者有没有跨组。";
const privateReply = "先补齐参与者编号，再核对是否有重复记录。";
const calls = [];
const prefix = "参与者数据分组与跨批次独立性核查研究协作";
const firstRole = prefix + "甲";
const secondRole = prefix + "乙";
const firstDraft = "核对同一参与者有没有跨组。";
const secondDraft = "私下核对参与者的批次编号。";

await runTeamBrowser({
  fixtureName: "team-navigation", appearance: "system", appDist: baseline, captures, emptyModels,
  onModel(body) {
    if (longNames) {
      const content = JSON.stringify(body.messages.at(-1).content);
      const privateInput = content.includes(secondDraft);
      assert.ok(content.includes(privateInput ? secondDraft : firstDraft));
      assert.doesNotMatch(content, new RegExp(privateInput ? firstDraft : secondDraft));
      assert.equal(body.model, privateInput ? "fixture-b" : "fixture-a");
      calls.push(privateInput ? "private" : "group");
      return privateInput ? "批次编号已核对。" : "分组边界已核对。";
    }
    const payload = body.messages.findLast(message => message.role === "user").content;
    const data = JSON.parse(typeof payload === "string" ? payload : payload[0].text);
    const privateCall = String(data.question).includes("私下复核");
    assert.equal(body.model, "fixture-a");
    calls.push(privateCall ? "private" : "group");
    assert.doesNotMatch(JSON.stringify(data), new RegExp(privateDraft));
    return { exposure: privateCall ? privateReply : groupReply,
      isolation: "用同一口径核对数据划分。", gate: "保存一份可复核的分组清单。" };
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const theme = async name => {
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: name }] });
      await until(() => evaluate("document.documentElement.dataset.theme === " + JSON.stringify(name)), "Theme not applied");
    };
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = () => evaluate('document.querySelector(".team-draft textarea")?.value');
    const ready = selector => () => has(selector);
    const send = async text => {
      await input(".team-draft textarea", text);
      await until(ready(".team-compose button.primary:not(:disabled)"), "Team composer is not ready");
      await click(".team-compose button.primary");
      const expected = text === privateQuestion ? privateReply : groupReply;
      await until(async () => (await read(".team-transcript"))?.includes(expected) &&
        await has('[data-team-active="false"]'), "Role did not answer the synthetic question");
    };
    const key = async (key, code, windowsVirtualKeyCode) => {
      const event = { key, code, windowsVirtualKeyCode };
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyDown", text: "\r" });
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    };
    const rail = ".sidebar-brand button";
    const member = '.team-member-picker [aria-label="私聊 数据审查"]';
    const inspector = ".team-chat-heading [aria-controls=desktop-team-inspector]";
    await size(1280, 800);
    await theme("light");
    if (longNames) {
      const nameField = ".team-editor fieldset input[required]";
      const fillName = async (index, value) => {
        await evaluate(`(() => {
          const fields = document.querySelectorAll(${JSON.stringify(nameField)});
          const field = fields[${index}];
          field.focus();
          field.select();
        })()`);
        await cdp("Input.insertText", { text: value });
      };
      await until(ready(".desktop-team-navigation .team-provider-links"), "Desktop team controls not loaded");
      await click(".team-provider-links summary");
      await click(".team-provider-links .team-actions button:first-child");
      await until(ready(nameField), "Team editor did not open");
      await evaluate('document.querySelector(".team-editor-grid > label input").focus()');
      await cdp("Input.insertText", { text: "合成分组核查" });
      await fillName(1, firstRole);
      await fillName(2, secondRole);
      for (const [label, provider, model] of [["主 Agent", "local-a", "fixture-a"], ["角色 1", "local-a", "fixture-a"], ["角色 2", "local-b", "fixture-b"]]) {
        await select('[aria-label="' + label + ' 模型"]', JSON.stringify([provider, model]));
      }
      await click(".team-editor button.primary:not(:disabled)");
      await until(ready(".team-side-heading [aria-label=新会话]:not(:disabled)"), "Team did not save");
      if (!await has(".team-recipient")) await click(".team-side-heading [aria-label=新会话]:not(:disabled)");
      await until(ready(".team-recipient"), "Group did not open");
      await size(760, 568);
      await until(ready(".app-sidebar.collapsed"), "Compact drawer did not settle");
      await input(".team-draft textarea", "@" + prefix);
      const matches = await evaluate('[...document.querySelectorAll(".team-mention button .team-identity-name")].map(button => button.textContent)');
      assert.deepEqual(matches, ["@" + firstRole, "@" + secondRole]);
      await evaluate('document.querySelector(".team-mention button").focus()');
      await key("Enter", "Enter", 13);
      await until(async () => (await value()) === "@" + firstRole + " ", "Keyboard did not select the full role name");
      const groupText = "@" + firstRole + " " + firstDraft;
      await cdp("Input.insertText", { text: firstDraft });
      assert.equal(await value(), groupText);
      const address = ".team-compose-address";
      assert.equal(await read(address), "团队群聊 · 点名" + firstRole);
      assert.equal(await evaluate(`(() => {
        const select = document.querySelector(".team-recipient select").getBoundingClientRect();
        const options = document.querySelector(".team-more-trigger").getBoundingClientRect();
        return select.right <= options.left || select.bottom <= options.top;
      })()`), true, "The narrowed selector overlaps the send options");
      await capture("06-long-name-group");
      const otherRole = '.desktop-team-navigation [aria-label="私聊 ' + secondRole + '"]';
      await click(rail);
      await until(ready(otherRole + ":not(:disabled)"), "Other role is missing");
      await until(() => evaluate('document.querySelector(".app-sidebar").getBoundingClientRect().width >= 250'), "Drawer did not finish opening");
      await click(otherRole);
      await until(async () => await read(address) === "角色私聊" + secondRole && await value() === "", "Other private chat received the group draft");
      await input(".team-draft textarea", secondDraft);
      await capture("07-long-name-private");
      await click(".desktop-run-trigger");
      await until(ready(".desktop-runs"), "Run Center did not open");
      await click(".desktop-runs > header button");
      assert.equal(await value(), secondDraft);
      assert.equal(await read(address), "角色私聊" + secondRole);
      assert.equal(calls.length, 0);
      await click(".team-compose button.primary:not(:disabled)");
      await until(async () => (await read(".team-transcript"))?.includes("批次编号已核对。"), "Private send did not finish");
      await click(".team-return-group");
      await until(async () => await value() === groupText && await read(address) === "团队群聊 · 点名" + firstRole, "Group draft or its selected role changed");
      assert.doesNotMatch(await read(".team-transcript"), /批次编号已核对/);
      await click(".team-compose button.primary:not(:disabled)");
      await until(async () => (await read(".team-transcript"))?.includes("分组边界已核对。"), "Group mention did not finish");
      assert.deepEqual(calls, ["private", "group"]);
      console.log(JSON.stringify({ viewport: [760, 568], fullNames: true, keyboardMention: true, draftRouting: true, runsPreservedDraft: true, modelCalls: calls }));
      return;
    }
    if (emptyModels) {
      const teamButton = '.desktop-spaces button:nth-child(2):not(:disabled)';
      await until(ready(teamButton), "Initial Bridge not ready");
      await click(teamButton);
      await until(async () => (await read(".team-empty"))?.includes("配置模型"), "The empty team did not lead to model setup");
      assert.doesNotMatch(await read(".chat-header"), /团队就绪/);
      await capture("01-no-models");
      const setup = ".team-empty button.primary";
      assert.equal(await read(setup), "配置模型");
      await click(setup);
      await until(ready(".settings-dialog[open]"), "Model settings did not open");
      assert.equal(calls.length, 0);
      console.log(JSON.stringify({ emptyModels: true, canOpenSettings: true, modelRequests: calls.length }));
      return;
    }
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Template entry did not load");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Research template did not load");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Initial group did not open");
    await send("@数据审查 " + groupQuestion);
    await input(".team-draft textarea", groupDraft);
    if (!baseline) {
      const layout = await evaluate(`(() => {
        const log = document.querySelector(".team-transcript");
        const user = log.querySelector(".team-user");
        const reply = log.querySelector('.team-message[data-person="role"]');
        const bounds = log.getBoundingClientRect();
        return {
          gap: reply.getBoundingClientRect().top - user.getBoundingClientRect().bottom,
          readable: [user, reply].every(row => {
            const text = row.querySelector("p");
            const avatar = row.querySelector("header > .team-identity-avatar").getBoundingClientRect();
            return getComputedStyle(text).fontSize === "14px" && text.scrollWidth <= text.clientWidth + 1 &&
              avatar.left >= bounds.left && avatar.right <= bounds.right;
          }),
        };
      })()`);
      assert.ok(layout.readable && layout.gap >= 10, JSON.stringify(layout));
    }
    await capture("01-group-wide-light");
    if (baseline) {
      await click(inspector);
      if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
      await click('.team-open-private[aria-label="私聊 数据审查"]');
    } else {
      assert.equal(await has(".team-heading-slot .team-chat-heading"), true);
      const menu = '.team-session-menu > button[aria-label="会话菜单"]';
      const editor = '.team-session-actions input[aria-label="会话标题"]';
      await click(menu);
      await key("Escape", "Escape", 27);
      await until(ready(menu + '[aria-expanded="false"]:focus'), "Escape did not close the session menu");
      await click(menu);
      await click(".team-session-actions button:nth-last-child(3)");
      await until(ready(editor + ":focus"), "Rename input did not receive focus");
      await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }))');
      assert.equal(await has(editor + ":focus"), true);
      await key("Escape", "Escape", 27);
      await until(ready(menu + '[aria-expanded="false"]:focus'), "Cancelling rename did not return focus");
      await click(menu);
      await click(".team-draft textarea");
      await until(ready(".team-draft textarea:focus"), "Outside click lost focus");
      assert.equal(await has(".team-session-actions"), false);
      assert.equal(await value(), groupDraft);
      assert.equal(await has(".team-conversation > .team-chat-heading"), false);
      assert.equal(await has(".team-member-picker[open] " + member.replace(".team-member-picker ", "")), true);
      assert.equal(await has(member + " .team-identity-avatar"), true);
      await until(ready(member + ":not(:disabled)"), "Role button remained disabled");
      assert.equal(await evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(member)});
        button.focus();
        return document.activeElement === button;
      })()`), true, "Role button could not receive keyboard focus");
      await key("Enter", "Enter", 13);
    }
    await until(async () => await read(".team-private-heading h2") === "数据审查", "Private role did not open");
    if (!baseline) {
      await until(ready(".team-heading-slot .team-chat-heading:focus"), "Private navigation did not focus the new conversation header");
      assert.equal(await has(member + '[aria-current="page"]'), true);
    }
    await until(ready(".team-draft textarea:not(:disabled)"), "Private draft did not load");
    assert.equal(await value(), "");
    await send(privateQuestion);
    await input(".team-draft textarea", privateDraft);
    await capture("02-private-wide-light");
    if (!baseline) {
      // The rail becomes a drawer at 850px. At 851px the header has less room, not more.
      for (const width of [1127, 1041, 1001, 980, 851, 760, 700]) {
        await size(width, 600);
        await until(() => evaluate(`(() => {
          const header = document.querySelector(".chat-header").getBoundingClientRect();
          const heading = document.querySelector(".team-chat-heading");
          const title = heading.querySelector("h2").getBoundingClientRect();
          const buttons = [...heading.querySelectorAll("button")];
          const first = buttons[0].getBoundingClientRect();
          return title.width > 40 && buttons.every(button => {
            const box = button.getBoundingClientRect();
            const x = box.left + box.width / 2;
            return Math.abs(box.top - first.top) <= 2 && box.top >= header.top && box.bottom <= header.bottom
              && button.contains(document.elementFromPoint(x, box.top + 3))
              && button.contains(document.elementFromPoint(x, box.bottom - 3));
          });
        })()`), "Private header controls not reachable at " + width);
        if (width === 1041 || width === 851) await capture("02-private-" + width);
      }
    }

    await size(760, 568);
    if (await has('.sidebar-brand button[aria-expanded="true"]')) await click(rail);
    await until(ready(".app-sidebar.collapsed"), "Compact sidebar did not close");
    await theme("dark");
    assert.equal(await value(), privateDraft);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await capture("03-private-narrow-dark");
    await click(".team-return-group");
    await until(async () => await value() === groupDraft && await has(".team-recipient"), "Return to group lost the draft");
    assert.doesNotMatch(await read(".team-transcript"), new RegExp(privateReply));
    assert.match(await read(".team-transcript"), new RegExp(groupReply));
    await capture("04-group-narrow-dark");

    if (!baseline) {
      await click(rail);
      const compactMember = ".desktop-team-navigation " + member;
      await until(() => evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(compactMember)});
        if (!button || button.disabled) return false;
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })()`), "Compact role shortcut was not available");
      await until(() => evaluate('document.querySelector(".app-sidebar").getBoundingClientRect().width >= 250'), "Drawer animation did not finish");
      await evaluate(`document.querySelector(${JSON.stringify(compactMember)}).scrollIntoView({block:"nearest"})`);
      await capture("05-compact-rail");
      await click(compactMember);
      await until(async () => await has(".app-sidebar.collapsed") && await value() === privateDraft,
        "Selecting the role from the compact rail failed to close it or restore the draft");
      await click(".team-return-group");
      await until(async () => await value() === groupDraft, "Group draft lost after compact navigation");
    }
    assert.deepEqual(calls, ["group", "private"]);
    console.log(JSON.stringify({ calls, wide: [1280, 800], narrow: [760, 568], privateIsolation: true, draftsPreserved: true, keyboardRail: !baseline }));
  },
});

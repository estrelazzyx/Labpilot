import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const ordinaryCalls = [];
const teamCalls = [];
const excerpt = "验证集应按参与者分组。";
const replyA = excerpt + " 仅源会话可见 ALPHA-TAIL-26。";
const replyB = "第二条普通会话 BETA-ONLY-26。\n" + Array.from({ length: 5 }, (_, i) =>
  "独立合成验证说明 " + (i + 1) + "。仅用于检查三行折叠、展开和会话范围。").join("\n");
const draftText = "团队已有草稿保持原文。";
const baseline = process.env.LABPILOT_BASELINE_DIST;
const fakeCredential = "refresh_token: SYNTHETIC-NONSECRET-027";
await runTeamBrowser({
  fixtureName: "ordinary-team-handoff", appDist: baseline, appearance: "system", captures: process.env.LABPILOT_HANDOFF_CAPTURES, allowOrdinaryTools: true, secondProject: true,
  onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    if (!system.includes("TEAM_ROLE_DELIVERABLE")) {
      ordinaryCalls.push(body);
      const prompt = JSON.stringify(body.messages);
      if (prompt.includes("合成凭据测试")) return fakeCredential;
      return prompt.includes("会话-C-26") ? "第二个项目的独立回复 PROJECT-C-26。" : prompt.includes("会话-B-26") ? replyB : replyA;
    }
    assert.equal(body.tools?.length ?? 0, 0);
    const role = researchPack.roles.find(item => system.includes("Role: " + item.name + "\n"));
    const content = body.messages.find(item => item.role === "user").content;
    const data = JSON.parse(typeof content === "string" ? content : content[0].text);
    teamCalls.push(data);
    assert.equal(body.model, role.id === "splits" ? "fixture-b" : "fixture-a");
    assert.equal(data.dialogueExcerpt, excerpt);
    assert.deepEqual(data.sources, []);
    assert.doesNotMatch(JSON.stringify(data), /ALPHA-TAIL|BETA-ONLY|团队已有草稿|会话-A-26|会话-B-26/);
    return Object.fromEntries(Object.entries(caseDeliverables[role.id]).map(([key, value]) => [key, value.replace(/\[\d+\]/g, "")]));
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until }) {
    const open = ".dialogue-handoff-entry";
    const dialog = ".dialogue-handoff[open]";
    const teamDraft = ".team-draft textarea";
    const ordinaryDraft = ".composer textarea";
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const ready = selector => () => has(selector);
    const palette = ".desktop-palette[open]";
    const keyboard = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      const event = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, modifiers };
      await cdp("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
      await cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    };
    const openPalette = async (query, modifiers = 2) => {
      await keyboard("k", "KeyK", 75, modifiers);
      await until(ready(palette), "Keyboard did not open the palette");
      await until(() => evaluate('document.activeElement === document.querySelector(".desktop-palette input")'),
        "Palette search did not receive focus");
      await cdp("Input.insertText", { text: query });
    };
    const light = dark => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
    const height = () => evaluate('Math.round(document.querySelector(".desktop-dialogue-surface .chat-scroll").getBoundingClientRect().height)');
    await light(false);
    const ask = async (text, eligible = true) => {
      await until(ready(".desktop-spaces button:first-child:not(:disabled)"), "Ordinary view is still navigating");
      await until(ready(ordinaryDraft), "Ordinary composer not mounted");
      await input(ordinaryDraft, text);
      const button = ".composer .send-button:not(:disabled)";
      await until(ready(button), "Ordinary composer has not accepted the prompt");
      await click(button);
      if (eligible) await until(ready(open), "Verified ordinary response was not offered for handoff");
      else await until(async () => (await read(".assistant-message"))?.includes(fakeCredential) &&
        await has('.composer .send-button[aria-label="发送消息"]'), "Synthetic ordinary response did not finish");
    };
    await size(1280, 820);
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team home did not open");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Team template did not open");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "New group did not open");
    await input(teamDraft, draftText);
    await click(".desktop-spaces button:first-child");
    await until(ready(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary space did not open");
    await ask("会话-A-26");
    assert.match(await read(".assistant-message"), /ALPHA-TAIL-26/);
    await click(open);
    await until(ready(dialog + " select option:nth-child(2)"), "Same-project team was not offered");
    await click(dialog + " footer button:first-child");
    assert.equal(teamCalls.length, 0);

    await click(".new-chat");
    await until(async () => !await has(open), "Second ordinary conversation did not open");
    await ask("会话-B-26");
    assert.match(await read(".assistant-message"), /BETA-ONLY-26/);
    if (!baseline) {
      await until(ready('.dialogue-fold[aria-expanded="false"]'), "Long ordinary reply did not default to folded");
      await click(".dialogue-fold");
      assert.equal(await has('.dialogue-fold[aria-expanded="true"]'), true);
      await click(".dialogue-fold");
      assert.equal(await has('.dialogue-fold[aria-expanded="false"]'), true);
    }
    assert.doesNotMatch(await read(".message-list"), /ALPHA-TAIL-26/);
    await until(() => evaluate("Array.from(document.querySelectorAll('.desktop-thread')).some(b => b.textContent.includes('会话-A-26'))"),
      "First conversation missing from navigation");
    if (baseline) {
      await evaluate("Array.from(document.querySelectorAll('.desktop-thread')).find(b => b.textContent.includes('会话-A-26')).click()");
    } else {
      await evaluate('document.querySelector(".composer textarea").focus()');
      await openPalette("会话-A-26");
      await until(async () => (await read(palette + ' [role=option][aria-selected=true]'))?.includes("会话-A-26"), "Chinese session title was not found");
      await capture("05-project-palette-wide");
      for (const composing of [true, false]) {
        assert.equal(await evaluate(`(() => {
          const field = document.querySelector(".desktop-palette input");
          const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, isComposing: ${composing} });
          field.dispatchEvent(event);
          return [event.isComposing, event.keyCode, document.querySelector(".desktop-palette").open];
        })()`).then(value => JSON.stringify(value)), JSON.stringify([composing, 229, true]));
        assert.match(await read(".message-list"), /BETA-ONLY-26/);
      }
      await keyboard("Enter", "Enter", 13);
    }
    await until(async () => (await read(".message-list"))?.includes("ALPHA-TAIL-26") && await has(open), "First conversation did not reopen");
    assert.doesNotMatch(await read(".message-list"), /BETA-ONLY-26/);
    if (!baseline) await until(async () => (await read(".workbench-location h1"))?.includes("会话-A-26"), "Workbench did not show the current title");
    await capture("00-wide-workbench");
    await size(760, 568);
    await light(true);
    await until(() => evaluate('document.documentElement.dataset.theme === "dark" && innerWidth === 760'), "Dark narrow workspace did not settle");
    const narrowTranscriptPx = await height();
    await capture("04-narrow-workbench-dark");
    await light(false);
    await size(1280, 820);
    if (!baseline) {
      await openPalette("运行中心", 4);
      await keyboard("Enter", "Enter", 13);
      await until(ready(".desktop-runs .run-index"), "Run Center command did not open");
      assert.equal(await evaluate(`(() => {
        const pane = document.querySelector(".desktop-runs").getBoundingClientRect();
        const chat = document.querySelector(".desktop-dialogue-surface .chat-scroll").getBoundingClientRect();
        return chat.height > 0 && chat.right <= pane.left;
      })()`), true);
      await capture("06-wide-run-drawer");
      await click(".desktop-runs > header > button");
      assert.match(await read(".message-list"), /ALPHA-TAIL-26/);
    }
    await click(open);
    await input(dialog + " textarea", excerpt);
    const choose = async selector => {
      const option = await evaluate("document.querySelector(" + JSON.stringify(selector + " option:nth-child(2)") + ")?.value");
      assert.ok(option);
      await select(selector, option);
    };
    await until(ready(dialog + " select option:nth-child(2)"), "Team list unavailable");
    await choose(dialog + " .handoff-targets label:first-child select");
    const firstTeam = await value(dialog + " .handoff-targets label:first-child select");
    await choose(dialog + " .handoff-targets label:last-child select");
    if (!baseline) {
      await input(dialog + " textarea", fakeCredential);
      assert.match(await read(dialog + " [role=alert]"), /疑似含有凭据/);
      assert.equal(await has(dialog + " .handoff-primary:disabled"), true);
      assert.equal(teamCalls.length, 0);
      await input(dialog + " textarea", excerpt);
    }
    assert.equal(await value(dialog + " textarea"), excerpt);
    assert.equal(teamCalls.length, 0);
    await capture("01-wide-preview");
    await size(760, 568);
    assert.equal(await evaluate("document.querySelector('dialog[open]').getBoundingClientRect().bottom <= innerHeight"), true);
    await capture("02-narrow-preview");
    await evaluate(`(() => {
      const original = WebSocket.prototype.send;
      WebSocket.prototype.send = function (raw) {
        const command = typeof raw === "string" ? JSON.parse(raw) : {};
        const result = original.call(this, raw);
        if (command.type === "desktop_handoff_send") {
          WebSocket.prototype.send = original;
          const onMessage = this.onmessage;
          this.onmessage = event => {
            const data = JSON.parse(event.data);
            if (data.kind === "response" && data.payload.id === command.id && data.payload.success) {
              this.close();
              return;
            }
            onMessage?.call(this, event);
          };
          original.call(this, JSON.stringify({ ...command, id: command.id + "-duplicate" }));
        }
        return result;
      };
    })()`);
    await click(dialog + " footer .handoff-primary");
    await until(ready(dialog + " [role=alert]"), "Disconnected acknowledgment path did not exercise retry");
    await until(ready(dialog + " footer .handoff-primary:not(:disabled)"), "Bridge did not reconnect for the same ticket");
    await click(dialog + " footer .handoff-primary");
    await until(ready(dialog + " .handoff-body[role=status]"), "Receipt did not appear");
    await click(dialog + " .handoff-body .handoff-primary");
    await until(async () => teamCalls.length === 7 && await has('[data-team-active="false"]'), "Team round did not settle");
    assert.equal(await value(teamDraft), draftText);
    assert.match(await read(".team-transcript"), /普通对话摘录.*验证集应按参与者分组/s);
    assert.doesNotMatch(await read(".team-transcript"), /ALPHA-TAIL|BETA-ONLY/);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.team-user')).filter(node => node.textContent.includes('普通对话摘录')).length"), 1);
    await capture("03-narrow-team-result");
    await cdp("Page.reload");
    await until(async () => (await read(".team-transcript"))?.includes("普通对话摘录"), "Team receipt did not survive refresh");
    assert.equal(teamCalls.length, 7);
    assert.equal(ordinaryCalls.length, 2);
    await until(async () => await value(teamDraft) === draftText, "Persisted team draft was not restored");
    await size(1280, 820);
    if (!baseline) {
      const previousCalls = ordinaryCalls.length + teamCalls.length;
      await openPalette("查看团队汇报");
      await keyboard("Enter", "Enter", 13);
      await until(ready(".report-workbench[open]"), "Team report command did not open");
      await keyboard("Escape", "Escape", 27);
      await until(async () => !await has(".report-workbench[open]"), "Report workbench did not close");
      await openPalette("会话-A-26");
      await keyboard("Enter", "Enter", 13);
      await until(async () => !await has(palette) && await has(".desktop-dialogue-surface:not([hidden])") &&
        (await read(".message-list"))?.includes("ALPHA-TAIL-26"), "Team-to-dialogue route failed");
      await openPalette("深度学习实验组");
      await until(ready(palette + " [role=option]"), "Team route could not be searched");
      await keyboard("Enter", "Enter", 13);
      await until(ready(".desktop-team-surface:not([hidden]) .team-transcript"), "Searched team route did not open");
      assert.equal(ordinaryCalls.length + teamCalls.length, previousCalls, "Navigation started a model request");
    }
    await click(".project-picker .workspace-name");
    await until(() => evaluate("Array.from(document.querySelectorAll('.project-results button')).some(b => b.textContent.includes('other-project'))"),
      "Second registered project was not available");
    await evaluate("Array.from(document.querySelectorAll('.project-results button')).find(b => b.textContent.includes('other-project')).click()");
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Second project's team home did not open");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Second project's template did not open");
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Second project's group did not open");
    await click(".desktop-spaces button:first-child");
    await until(ready(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Second project's dialogue did not open");
    await ask("会话-C-26");
    assert.match(await read(".assistant-message"), /PROJECT-C-26/);
    assert.doesNotMatch(await read(".message-list"), /ALPHA-TAIL-26|BETA-ONLY-26/);
    await click(open);
    await until(ready(dialog + " select option:nth-child(2)"), "Second project's team list unavailable");
    assert.match(await read(dialog + " .handoff-body small"), /other-project/);
    const secondTeam = await evaluate("Array.from(document.querySelectorAll('.handoff-targets label:first-child option')).slice(1).map(row => row.value)");
    assert.equal(secondTeam.length, 1);
    assert.notEqual(secondTeam[0], firstTeam);
    await click(dialog + " footer button:first-child");
    assert.equal(teamCalls.length, 7);
    assert.equal(ordinaryCalls.length, 3);
    if (!baseline) {
      await openPalette("会话-A-26");
      await until(async () => !await has(palette + " [role=option]"), "Another project's ordinary session appeared in results");
      await keyboard("Escape", "Escape", 27);
      await until(async () => !await has(palette), "Escape did not dismiss the project-scoped results");
      await openPalette("新建对话");
      await keyboard("Enter", "Enter", 13);
      await until(async () => !await has(open) && !await has(palette), "Credential fixture draft did not open");
      await ask("合成凭据测试", false);
      assert.equal(await has(open), false);
      assert.equal(ordinaryCalls.length, 4);
      assert.equal(teamCalls.length, 7);
      await click(".desktop-spaces button:nth-child(2)");
      await until(ready(".desktop-team-surface:not([hidden]) .team-transcript"), "Second team did not reopen");
      assert.doesNotMatch(await read(".team-transcript"), /普通对话摘录|SYNTHETIC-NONSECRET-027/);
    }
    console.log(JSON.stringify({ baseline: Boolean(baseline), narrowTranscriptPx, keyboardIme229: !baseline, credentialBlocked: !baseline,
      ordinarySessions: ordinaryCalls.length, projects: 2, teamRounds: 1, teamCalls: teamCalls.length, crossedOnlyExcerpt: true,
      duplicateIssued: true, reconnectAfterCommit: true, cancellationZero: true, draftPreserved: true, refresh: true, narrow: [760, 568] }));
  },
});

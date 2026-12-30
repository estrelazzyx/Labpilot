import assert from "node:assert/strict";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const excerpt = "验证集应按参与者分组。";
const requirements = "列出两项独立复核步骤及证据缺口。";
const groupDraft = "草稿保留 GROUP-DRAFT-028";
const calls = [];
const followUps = [];
const projectWork = process.env.LABPILOT_PROJECT_WORK === "1";
const withEvidence = process.env.LABPILOT_WORKFLOW_EVIDENCE === "1";
const evidenceName = "synthetic-approved-evidence.md";
const evidenceLine = version => "cohortanchor 对照样本按参与者隔离，合成证据 " + version + "。";
const documentText = version => "模型不可收到此行 CONTEXT-NOT-SELECTED-030\n" + evidenceLine(version);
const templateTitle = "合成分组复核模板";
const ordinaryDraft = "保留普通对话草稿 DIALOGUE-DRAFT-029";
let ordinary = 0;
await runTeamBrowser({
  fixtureName: "handoff-workflow", appearance: "system", captures: process.env.LABPILOT_HANDOFF_WORKFLOW_CAPTURES, allowOrdinaryTools: true, secondProject: projectWork,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content ?? "";
    if (projectWork && system.includes("Phase: TEAM_ROLE_DELIVERABLE")) {
      const content = body.messages.find(item => item.role === "user").content;
      const data = JSON.parse(typeof content === "string" ? content : content[0].text);
      const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
      assert.match(data.reportContext.text, /已完成分组复核步骤/);
      assert.deepEqual(data.reportContext.publicDeliverables, []);
      assert.deepEqual(data.sources, []);
      assert.doesNotMatch(JSON.stringify(body), /ORDINARY-TAIL|GROUP-DRAFT|DIALOGUE-DRAFT/);
      followUps.push(data);
      return Object.fromEntries(Object.entries(caseDeliverables[role.id]).map(([key, value]) => [key, value.replace(/\[\d+\]/g, "")]));
    }
    const phase = /Phase: (TEAM_WORKFLOW_\w+)/.exec(system)?.[1];
    if (!phase) {
      ordinary++;
      return excerpt + " 这段应留在普通对话 ORDINARY-TAIL-028。";
    }
    const input = body.messages.filter(item => item.role === "user").at(-1).content;
    const data = JSON.parse(typeof input === "string" ? input : input[0].text);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(body), /ORDINARY-TAIL-028|GROUP-DRAFT-028/);
    assert.equal(data.dialogueExcerpt, excerpt);
    assert.equal(data.requirements, requirements);
    if (withEvidence) {
      assert.deepEqual(data.sources.map(source => source.excerpt), [evidenceLine("FIXTURE-V2")]);
      assert.equal(data.sources[0].name, evidenceName);
      assert.equal(data.sources[0].from, 2);
      assert.doesNotMatch(JSON.stringify(body), /CONTEXT-NOT-SELECTED-030|FIXTURE-V1|FIXTURE-V3/);
    } else assert.deepEqual(data.sources, []);
    for (const key of ["history", "peerMessages", "privateEvidence", "webSources", "skillGuides", "files"]) assert.equal(data[key], undefined);
    const role = researchPack.roles.find(member => system.includes("Role: " + member.name + "\n"));
    assert.equal(body.model, role.id === "splits" ? "fixture-b" : "fixture-a");
    calls.push({ phase, task: data.task?.id });
    if (phase === "TEAM_WORKFLOW_PLAN") return { tasks: [
      { id: "papers", roleId: "papers", title: "列出独立复核步骤", brief: "梳理读到的分组要求。", dependsOn: [] },
      { id: "splits", roleId: "splits", title: "核对合成证据缺口", brief: "基于前一步，核对哪些证据还缺失。", dependsOn: ["papers"] },
    ] };
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (data.task.id === "papers") return "交付：列出参与者标识和切分规则。";
      assert.deepEqual(data.handoffs.map(item => item.id), ["papers"]);
      if (calls.filter(item => item.task === "splits").length === 1) return "失败样本".repeat(1501);
      return "交付：还需提供独立留出验证记录。";
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["交付边界明确。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") return { summary: "已完成分组复核步骤，缺少留出验证记录。", openIssues: ["补充独立留出验证记录。"] };
    assert.fail("Unexpected phase " + phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, seedKnowledge }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const dialog = ".dialogue-handoff[open]";
    const controls = ".team-workflow-controls";
    const panel = ".project-work[open]";
    const report = ".report-workbench[open]";
    const clickNamed = async (selector, text) => {
      const mark = await evaluate(`(() => {
        const button = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node => node.textContent.includes(${JSON.stringify(text)}));
        if (!button) return false;
        button.dataset.fixtureTarget = "true";
        return true;
      })()`);
      assert.ok(mark, text);
      await click('[data-fixture-target="true"]');
      await evaluate('document.querySelector(\'[data-fixture-target="true"]\')?.removeAttribute("data-fixture-target")');
    };
    const chooseFirst = async selector => {
      const choice = await evaluate("document.querySelector(" + JSON.stringify(selector + " option:nth-child(2)") + ")?.value");
      assert.ok(choice);
      await select(selector, choice);
    };
    await size(1280, 820);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await until(ready(".team-empty .team-template-open:not(:disabled)"), "Team workspace did not load");
    await click(".team-empty .team-template-open");
    await until(ready('[aria-label="数据审查模板模型"]'), "Role fixture did not load");
    await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
    await click(".team-research-template button[type=submit]");
    await until(ready(".team-case"), "Template group did not open");
    if (withEvidence) seedKnowledge(evidenceName, documentText("FIXTURE-V1"));
    await input(".team-draft textarea", groupDraft);
    if (projectWork) {
      await click(".project-work-trigger");
      await click(panel + " > nav button:nth-child(2)");
      await click(panel + " .create-template");
      await input(panel + " form textarea", "refresh_token: SYNTHETIC-DO-NOT-SAVE");
      assert.match(await read(panel + " [role=alert]"), /凭据/);
      assert.equal(await has(panel + " form button[type=submit]:disabled"), true);
      await evaluate('document.querySelector(".project-work form input").focus()');
      await cdp("Input.insertText", { text: templateTitle });
      await input(panel + " form textarea", "初版内容");
      await click(panel + " form button[type=submit]:not(:disabled)");
      await until(ready(panel + " form [role=status]"), "Template save was not confirmed");
      await input(panel + " form textarea", requirements);
      await click(panel + " form button[type=submit]:not(:disabled)");
      await until(ready(panel + " form [role=status]"), "Template edit was not confirmed");
      await capture("00-project-template");
      await click(panel + " > header button");
      assert.equal(calls.length + followUps.length, 0);
    }
    await click(".desktop-spaces button:first-child");
    await until(ready(".desktop-dialogue-surface:not([hidden]) .composer textarea"), "Ordinary workspace did not open");
    await input(".composer textarea", "请给出一条合成数据切分结论。");
    await until(ready(".composer .send-button:not(:disabled)"), "Ordinary fixture could not send");
    await click(".composer .send-button");
    await until(ready(".dialogue-handoff-entry"), "Safe source reply could not hand off");
    await click(".dialogue-handoff-entry");
    await until(ready(dialog + " .handoff-mode label:last-child input:not(:disabled)"), "Eligible workflow option was unavailable");
    await click(dialog + " footer button:first-child");
    assert.equal(calls.length, 0);
    await click(".dialogue-handoff-entry");
    await until(ready(dialog + " .handoff-mode label:last-child input:not(:disabled)"), "Second workflow preview unavailable");
    await click(dialog + " .handoff-mode label:last-child input");
    await input(dialog + " textarea:first-of-type", excerpt);
    await chooseFirst(dialog + " .handoff-targets label:first-child select");
    await chooseFirst(dialog + " .handoff-targets label:last-child select");
    await input(dialog + " .handoff-requirements", "refresh_token: SYNTHETIC-NOT-A-TOKEN");
    assert.match(await read(dialog + " [role=alert]"), /疑似含有凭据/);
    assert.equal(await has(dialog + " .handoff-primary:disabled"), true);
    assert.equal(calls.length, 0);
    if (projectWork) {
      await click(dialog + " .handoff-templates summary");
      await until(ready(dialog + " .handoff-template-row select option:nth-child(2)"), "Saved template could not be selected");
      await chooseFirst(dialog + " .handoff-template-row select");
      assert.equal(await has(dialog + " .handoff-template-row button:disabled"), true);
      assert.equal(await value(dialog + " .handoff-requirements"), "refresh_token: SYNTHETIC-NOT-A-TOKEN");
      await input(dialog + " .handoff-requirements", "");
      await click(dialog + " .handoff-template-row button:not(:disabled)");
      assert.equal(await value(dialog + " .handoff-template-fields input"), templateTitle);
      await click(dialog + " .handoff-templates summary");
      assert.equal(calls.length, 0);
    } else await input(dialog + " .handoff-requirements", requirements);
    assert.equal(await value(dialog + " .handoff-requirements"), requirements);
    assert.match(await read(dialog + " .handoff-scope"), /摘录和交付要求.*知识库/);
    await capture("01-workflow-preview-wide");
    await size(760, 568);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await until(() => evaluate('document.documentElement.dataset.theme === "dark" && innerWidth === 760'), "Narrow dark layout was not applied");
    assert.equal(await evaluate('document.querySelector(".dialogue-handoff").getBoundingClientRect().bottom <= innerHeight'), true);
    assert.equal(await evaluate(`(() => {
      const material = document.querySelector(".handoff-scope").getBoundingClientRect();
      const send = document.querySelector(".handoff-primary").getBoundingClientRect();
      return material.top >= 0 && material.bottom <= send.top;
    })()`), true, "The complete input scope should be visible at 760×568");
    await capture("02-workflow-preview-narrow-dark");
    if (withEvidence) {
      const picker = dialog + " .handoff-evidence-picker";
      await click(picker + " summary");
      await evaluate('document.querySelector(".handoff-evidence-search input").focus()');
      await cdp("Input.insertText", { text: "cohortanchor" });
      await click(picker + " .handoff-evidence-search button");
      await until(ready(picker + " article pre"), "Search did not return the exact evidence line");
      assert.match(await read(picker + " article pre"), /FIXTURE-V1/);
      assert.doesNotMatch(await read(picker + " article pre"), /CONTEXT-NOT-SELECTED/);
      await click(picker + " article input");
      seedKnowledge(evidenceName, documentText("FIXTURE-V2"));
      await click(dialog + " .handoff-primary:not(:disabled)");
      await until(ready(dialog + " [role=alert]"), "Replacement did not invalidate the old preview");
      assert.equal(calls.length, 0);
      assert.match(await read(dialog + " [role=alert]"), /证据已更新/);
      await click(picker + " article input:checked");
      await click(picker + " .handoff-evidence-search button");
      await until(async () => (await read(picker + " article pre"))?.includes("FIXTURE-V2"), "New version was not available to reselect");
      await click(picker + " article input");
      assert.match(await read(dialog + " .handoff-scope"), /1 段知识库证据/);
      await capture("02b-selected-evidence-narrow-dark");
    }
    await size(1280, 820);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

    await evaluate(`(() => {
      const original = WebSocket.prototype.send;
      WebSocket.prototype.send = function (raw) {
        const command = typeof raw === "string" ? JSON.parse(raw) : {};
        const result = original.call(this, raw);
        if (command.type === "desktop_handoff_send") {
          WebSocket.prototype.send = original;
          const onMessage = this.onmessage;
          this.onmessage = event => {
            const reply = JSON.parse(event.data);
            if (reply.kind === "response" && reply.payload.id === command.id && reply.payload.success) {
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
    await click(dialog + " footer .handoff-primary:not(:disabled)");
    await until(ready(dialog + " [role=alert]"), "Missing acknowledgement did not enter retry state");
    await until(ready(dialog + " footer .handoff-primary:not(:disabled)"), "Same-ticket retry did not recover");
    await click(dialog + " footer .handoff-primary");
    await until(ready(dialog + " .handoff-body[role=status]"), "Durable acknowledgement was missing");
    await click(dialog + " .handoff-body button:last-child");
    await until(ready(".dialogue-workflow-receipt"), "The original reply did not show a receipt");
    assert.equal(await has('.desktop-spaces button:first-child[aria-pressed="true"]'), true);
    await capture("03-receipt-in-ordinary-chat");
    if (projectWork) await input(".composer textarea", ordinaryDraft);
    await click(".dialogue-workflow-receipt");
    await until(ready('.team-workflow-board[data-workflow-status="failed"]'), "Receipt did not open the failed workflow");
    assert.equal(calls.length, 3);
    assert.equal(await value(".team-draft textarea"), groupDraft);
    await until(ready(controls + " button.primary:not(:disabled)"), "The failed task had no retry control");
    await click(controls + " button.primary");
    await until(ready('.team-workflow-board[data-workflow-status="completed"]'), "Retry did not complete the same workflow");
    assert.equal(calls.length, 6);
    assert.equal(calls.filter(item => item.phase === "TEAM_WORKFLOW_PLAN").length, 1);
    assert.equal(calls.filter(item => item.task === "papers").length, 1);
    const handoffRows = await evaluate('Array.from(document.querySelectorAll(".team-user")).filter(entry => entry.textContent.includes("普通对话摘录")).length');
    assert.equal(handoffRows, 1);
    if (withEvidence) {
      const refs = ".team-workflow-board .workflow-evidence";
      await until(ready(refs + " button"), "Task board lost the confirmed reference");
      await click(refs + " button");
      await until(async () => (await read(refs + " pre"))?.includes("FIXTURE-V2"), "Task board did not retrieve the original excerpt");
    }
    await capture("04-completed-task-board");
    await cdp("Page.reload");
    await until(ready(".team-report-trigger:not(:disabled)"), "Team toolbar did not restore");
    await click(".desktop-run-trigger");
    await until(ready(".desktop-runs .run-index nav button:nth-child(3)"), "Run Center did not open after refresh");
    await click(".desktop-runs .run-index nav button:nth-child(3)");
    await until(ready(".desktop-run-list li button"), "Completed handoff did not appear in Run Center");
    await click(".desktop-run-list li button");
    await until(async () => (await read(".run-progress"))?.includes("核对合成证据缺口"), "Run Center did not identify the handed-off tasks");
    await click(".desktop-runs > header button");
    await click(".team-report-trigger");
    await until(ready(".report-list .report-row"), "Persisted workflow report did not survive reload");
    await click(".report-list .report-row");
    await until(async () => (await read(".report-workbench .report-result"))?.includes("已完成分组复核步骤"), "Final report did not show");
    assert.equal(calls.length, 6);
    assert.equal(ordinary, 1);
    if (withEvidence) {
      const refs = report + " .workflow-evidence";
      await until(ready(refs + " button"), "Completed report lost the reference");
      await click(refs + " button");
      await until(async () => (await read(refs + " pre"))?.includes("FIXTURE-V2"), "Report did not retrieve the confirmed version");
      const version = await read(refs + " strong");
      await capture("05-persisted-completion-report");
      seedKnowledge(evidenceName, documentText("FIXTURE-V3"));
      await until(async () => !await has(refs + " pre") && (await read(refs))?.includes("不可用"), "Stale evidence remained readable");
      assert.equal(await read(refs + " strong"), version);
      assert.doesNotMatch(await read(refs), /FIXTURE-V[23]/);
      await until(ready(report + " .report-footer .report-primary:disabled"), "Report continuation stayed enabled after revocation");
      await capture("06-stale-report-reference");
      await click(report + " .report-icon-button");
      await click(".project-work-trigger");
      await until(ready(panel + " .project-work-list li button"), "Delivery directory did not reopen");
      await clickNamed(panel + " .project-work-list li button", "核对合成证据缺口");
      await until(ready(panel + " .workflow-evidence"), "Delivery lost its evidence provenance");
      assert.match(await read(panel + " .workflow-evidence"), /原版本不可用/);
      assert.equal(await has(panel + " .workflow-evidence pre"), false);
      assert.equal(await has(panel + " .project-work-actions button.primary:disabled"), true);
      await capture("07-delivery-stale-reference");
    } else await capture("05-persisted-completion-report");
    if (projectWork) {
      await click(report + " .report-icon-button");
      await click(".project-work-trigger");
      await until(ready(panel + " .project-work-list li:last-child"), "Saved deliverables were not listed");
      await capture("06-delivery-directory-wide");
      await chooseFirst(panel + " .project-work-filters label:first-of-type select");
      await evaluate('document.querySelector(".project-work-filters input").focus()');
      await cdp("Input.insertText", { text: "核对合成证据缺口" });
      assert.equal(await evaluate('document.querySelectorAll(".project-work-list li").length'), 1);
      await click(panel + " .project-work-list li button");
      await until(ready(panel + " .project-work-detail pre"), "Task delivery could not be read");
      assert.match(await read(panel + " .project-work-meta"), /第 2 版/);
      assert.match(await read(panel + " .project-work-origin"), new RegExp(templateTitle));
      await evaluate(`(() => {
        const create = URL.createObjectURL;
        URL.createObjectURL = blob => { window.fixtureMarkdown = blob.text(); return create.call(URL, blob); };
      })()`);
      await clickNamed(panel + " .project-work-actions button", "导出 Markdown");
      assert.match(await evaluate("window.fixtureMarkdown"), /独立留出验证记录/);
      assert.equal(await has(panel + " .project-work-actions button.primary:not(:disabled)"), true);
      await size(760, 568);
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
      await until(ready(panel + '[data-detail="true"] .project-work-back'), "Narrow detail could not return to the list");
      await capture("07-delivery-detail-narrow");
      await click(panel + " .project-work-back");
      await select(panel + " .project-work-filters label:last-of-type select", "completed");
      assert.equal(await has(panel + " .project-work-list li"), false, "State filter did not exclude the individual delivery");
      await select(panel + " .project-work-filters label:last-of-type select", "done");
      await click(panel + " .project-work-list li button");
      await until(ready(panel + " .project-work-detail pre"), "Filtered task was not available");
      await clickNamed(panel + " .project-work-actions button", "打开原任务");
      await until(async () => (await read(".team-workflow-board h3"))?.includes(templateTitle), "Delivery source did not open the original workflow");
      await click(".project-work-trigger");
      await until(ready(panel + " .project-work-list li button"), "Delivery directory did not reopen");
      await evaluate('const field = document.querySelector(".project-work-filters input"); field.focus(); field.select();');
      await cdp("Input.insertText", { text: "核对合成证据缺口" });
      await until(ready(panel + " .project-work-list li button"), "Task was not searchable");
      await click(panel + " .project-work-list li button");
      await until(ready(panel + " .project-work-actions button.primary:not(:disabled)"), "Report continuation unavailable");
      await click(panel + " .project-work-actions button.primary");
      await until(async () => (await read(report + " .report-result"))?.includes("已完成分组复核步骤"), "The exact report did not open");
      await click(report + " .report-footer .report-primary");
      await until(ready(report + " .report-question textarea"), "Continuation preview did not open");
      assert.equal(followUps.length, 0);
      await capture("08-continue-preview-narrow");
      await clickNamed(report + " .report-footer button", "取消");
      assert.equal(followUps.length, 0);
      await click(report + " .report-footer .report-primary");
      await input(report + " .report-question textarea", "请再次列出两项缺失证据。");
      await evaluate(`(() => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (raw) {
          const value = typeof raw === "string" ? JSON.parse(raw) : {};
          const result = send.call(this, raw);
          if (value.type === "team_report_action") {
            WebSocket.prototype.send = send;
            const onMessage = this.onmessage;
            this.onmessage = event => {
              const reply = JSON.parse(event.data);
              if (reply.kind === "response" && reply.payload.id === value.id && reply.payload.success) {
                this.close();
                return;
              }
              onMessage?.call(this, event);
            };
            send.call(this, JSON.stringify({ ...value, id: value.id + "-duplicate" }));
          }
          return result;
        };
      })()`);
      await click(report + " .report-footer .report-primary");
      await until(ready(report + " [role=alert]"), "Continuation reconnect did not surface the dropped receipt");
      await until(ready(report + " .report-footer .report-primary:not(:disabled)"), "Continuation could not retry the same ticket");
      assert.equal(await value(report + " .report-question textarea"), "请再次列出两项缺失证据。");
      await click(report + " .report-footer .report-primary");
      await until(async () => followUps.length === 7 && !await has('[data-team-active="true"]'), "Continuation did not settle");
      assert.equal(await value(".team-draft textarea"), groupDraft);
      await click(".desktop-spaces button:first-child");
      await until(async () => await has(".desktop-dialogue-surface:not([hidden]) .composer textarea") &&
        await value(".composer textarea") === ordinaryDraft, "Ordinary draft did not survive continuation");
      await size(1280, 820);
      await click(".project-picker .workspace-name");
      await until(ready(".project-results button:nth-child(2)"), "Second fixture project was not listed");
      await clickNamed(".project-results button", "other-project");
      await until(async () => (await read(".project-picker .workspace-name"))?.includes("other-project"), "Second project did not open");
      await until(ready(".project-work-trigger:not(:disabled)"), "Delivery entry did not restore");
      await click(".project-work-trigger");
      await until(async () => (await read(panel + " .project-work-list"))?.includes("没有匹配"), "Other project unexpectedly had deliveries");
      assert.equal(await has(panel + " .project-work-list li"), false);
      await click(panel + " > nav button:nth-child(2)");
      await until(async () => (await read(panel + " .project-work-list"))?.includes("没有任务模板"), "Template appeared in another project");
      assert.equal(followUps.length, 7);
    }
    console.log(JSON.stringify({ ordinary, workflowCalls: calls.length, rounds: 1, previewCancellationCalls: 0, blockedCredential: true,
      roleModels: 2, exactInputs: true, missingAck: true, duplicate: true, restored: true, preservedGroupDraft: true, failedStepRetried: true,
      report: true, runCenter: true, projectWork, withEvidence, continuationCalls: followUps.length, light: [1280, 820], dark: [760, 568] }));
  },
});

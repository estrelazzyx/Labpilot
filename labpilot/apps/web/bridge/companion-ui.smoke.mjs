import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { researchPack } from "./research-pack.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_COMPANION_CAPTURES;
if (captures) await mkdir(captures, { recursive: true });
const multi = process.env.LABPILOT_COMPANION_MULTI === "1";
const privateTls = process.env.LABPILOT_COMPANION_TLS === "1";
const diagnostic = process.env.LABPILOT_COMPANION_STANDARD_DIAG === "1";
const calls = [];
let releaseTask;
const heldTask = new Promise(resolve => { releaseTask = resolve; });
const requirements = "复核合成样本分组与留出边界，输出复查步骤 COMPANION-ALLOW-32。";
const draftMarker = "GROUP-DRAFT-DO-NOT-SHARE-32";
const privateMarker = "PRIVATE-SYNTHETIC-DO-NOT-SHARE-32";
const outputMarker = "DESKTOP-RESULT-ONLY-32";
const title = "留出集复查";

await runTeamBrowser({
  fixtureName: "companion-ui", companion: true, companionTls: privateTls, companionStandardPorts: diagnostic, secondProject: true, captures,
  async onModel(body) {
    const system = body.messages.find(item => item.role === "system")?.content;
    const phase = /Phase: (\w+)/.exec(system)?.[1];
    const name = /Role: ([^\n]+)/.exec(system)?.[1];
    const role = researchPack.roles.find(member => member.name === name);
    const content = body.messages.find(item => item.role === "user").content;
    const input = JSON.parse(typeof content === "string" ? content : content[0].text);
    if (!phase?.startsWith("TEAM_WORKFLOW_")) {
      assert.match(JSON.stringify(input), new RegExp(privateMarker));
      return { exposure: privateMarker, isolation: "合成隔离", gate: "本机检查" };
    }
    assert.equal(body.model, role?.id === "splits" ? "fixture-b" : "fixture-a");
    assert.doesNotMatch(JSON.stringify(body), /GROUP-DRAFT-DO-NOT-SHARE|PRIVATE-SYNTHETIC-DO-NOT-SHARE|fixture-only/);
    assert.doesNotMatch(JSON.stringify(input), /dialogueExcerpt|documents|attachments|history/);
    calls.push({ phase, role: role?.id, task: input.task?.id });
    if (phase === "TEAM_WORKFLOW_PLAN") {
      assert.equal(input.requirements, requirements);
      assert.deepEqual(input.sources, []);
      return { tasks: [
        { id: "papers", roleId: "papers", title: "检查来源", brief: "核对合成范围", dependsOn: [] },
        { id: "splits", roleId: "splits", title: "验证分组", brief: "按已检查的范围复查留出边界", dependsOn: ["papers"] },
      ] };
    }
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (input.task.id === "splits" && calls.filter(call => call.task === "splits").length === 1) await heldTask;
      return "合成任务交付：" + outputMarker;
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") return { decision: "accept", taskId: null, notes: ["交付已核对。"] };
    if (phase === "TEAM_WORKFLOW_REPORT") return { summary: "合成结果：" + outputMarker, openIssues: [] };
    assert.fail("Unexpected phase " + phase);
  },
  async exercise({ cdp, evaluate, has, click, select, input, capture, until, origin, companionAddress, openMobileContext, useDesktopPage, mobileHttp }) {
    const ready = selector => () => has(selector);
    const read = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent");
    const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.value");
    const waitText = (selector, marker, message) => until(async () => (await read(selector))?.includes(marker), message);
    const desktop = ".companion-dialog";
    const groupDraft = ".team-draft textarea";
    const zoom = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const openDesktop = async () => {
      await until(ready('.team-chat-heading [aria-label="会话菜单"]'), "Desktop session menu missing");
      await click('.team-chat-heading [aria-label="会话菜单"]');
      await click(".team-session-actions button:first-child");
      await until(ready(desktop + "[open]"), "Desktop companion dialog missing");
    };
    const fill = (selector, text) => evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const api = (data, headers = {}) => mobileHttp("/api/companion", {
      method: "POST", headers: { "content-type": "application/json", origin: companionAddress, ...headers }, body: JSON.stringify(data),
    });
    try {
      await zoom(1280, 820);
      await until(ready(".team-empty .team-template-open:not(:disabled)"), "Desktop team home missing");
      await click(".team-empty .team-template-open");
      await until(ready('[aria-label="数据审查模板模型"]'), "Research team setup missing");
      await select('[aria-label="数据审查模板模型"]', JSON.stringify(["local-b", "fixture-b"]));
      await click(".team-research-template button[type=submit]");
      await until(ready(".team-case"), "Desktop group missing");

      await click(".team-inspector-toggle");
      await until(ready(".team-inspector-nav"), "Members inspector missing");
      if (!await has(".team-open-private")) await click(".team-inspector-nav button:nth-child(2)");
      await click('.team-open-private[aria-label="私聊 数据审查"]');
      await until(ready(".team-private-heading"), "Private role view missing");
      await input(groupDraft, privateMarker);
      await until(ready(".team-compose .primary:not(:disabled)"), "Private composer not ready");
      await click(".team-compose .primary");
      await waitText(".team-answer", privateMarker, "Private mock response missing");
      await click(".team-return-group");
      await until(ready(".team-case"), "Returning from private view failed");
      await input(groupDraft, draftMarker);

      await click(".project-work-trigger");
      await until(ready(".project-work[open]"), "Project Work drawer missing");
      await click('.project-work nav button:nth-child(2)');
      await click('.project-work-list[aria-label="项目任务模板"] button:first-child');
      await fill(".project-work-detail input", title);
      await input(".project-work-detail textarea", requirements);
      await click(".project-work-detail button[type=submit]");
      await waitText(".project-work", "模板已保存", "Template not saved through desktop");
      await click('[aria-label="关闭项目交付物"]');
      await openDesktop();
      await until(ready(desktop + " select option:nth-child(2)"), "Saved template not offered");
      const template = await evaluate("document.querySelector('.companion-dialog option:nth-child(2)').value");
      await select(desktop + " select", template);
      await select(".companion-mode", privateTls ? "private_https" : "loopback");
      await fill(desktop + ' input[maxlength="180"]', companionAddress);
      if (privateTls) {
        assert.equal(await has(desktop + " button[type=submit]:not(:disabled)"), false);
        await click(".companion-notice input");
        await click(".companion-check button");
        await waitText(".companion-check", "版本已核对", "Local static version was not verified");
      }
      if (multi) await fill(desktop + ' input[maxlength="20"]', "旅途手机");
      await capture("01-桌面授权");
      await click(desktop + " button[type=submit]");
      await until(ready(".companion-pairing input"), "Pairing code not shown");
      const code = await value(".companion-pairing input");
      assert.equal(code.length, 32);
      if (diagnostic) {
        const result = spawnSync(process.execPath, ["companion/check-local.mjs"], { encoding: "utf8", timeout: 9000 });
        assert.match(result.stdout, /静态页面：已就绪，版本已核对/);
        assert.match(result.stdout, /宿主受限接口：回环接口应答/);
        console.log(result.stdout.trim());
      }
      assert.equal((await api({ op: "status" })).status, 401);
      assert.equal((await api({ op: "pair", code }, { origin: "http://127.0.0.1:9991" })).status, 403);
      assert.equal((await api({ op: "pair", code }, { origin: "null" })).status, 403);
      assert.equal((await mobileHttp("/ws")).status, 404);
      assert.equal((await mobileHttp("/?code=placeholder")).status, 404);
      assert.equal(calls.length, 0);

      const useA = multi ? await openMobileContext() : undefined;
      await zoom(390, 844);
      await cdp("Page.navigate", { url: companionAddress });
      await until(ready("#pairing:not([hidden])"), "Mobile pairing screen unavailable");
      await capture("02-手机配对");
      await fill("#code", code);
      await click("#pair-form button");
      await waitText("#connection", multi ? "旅途手机" : "已配对", "Phone pairing failed");
      assert.equal((await api({ op: "pair", code })).status, 401);
      const probe = async body => evaluate(`fetch("/api/companion", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify(${JSON.stringify(body)}) })
        .then(async response => ({ status: response.status, body: await response.json() }))`);
      const visible = await probe({ op: "status" });
      await waitText("#sync-time", "最近同步", "Mobile did not show the real status timestamp");
      if (privateTls) {
        assert.equal((await api({ op: "status" }, { host: "wrong.test" })).status, 403);
        const unpairedResponse = await api({ op: "status" });
        assert.equal(unpairedResponse.status, 401);
        assert.match(unpairedResponse.headers["cache-control"], /no-store/);
        assert.equal(await evaluate("window.isSecureContext"), true);
      }
      assert.deepEqual(Object.keys(visible.body).sort(), ["actions", "deviceAlias", "revision", "status", "syncedAt", "title"]);
      assert.equal((await probe({ op: "status", project: "/other-project" })).status, 400);
      assert.equal((await probe({ op: "preview", action: "terminal" })).status, 409);
      assert.equal((await probe({ op: "desktop_index" })).status, 400);
      assert.equal(await evaluate("document.cookie"), "");
      await fill("#command", "任意操作文本");
      await click("#ask button");
      assert.equal(calls.length, 0);

      await click("#actions button:nth-child(2)");
      await waitText("#requirements", requirements, "Exact launch scope not previewed");
      await capture("03-手机启动预览");
      await click("#cancel");
      await until(async () => !await has("#confirm[open]"), "Preview cancellation failed");
      assert.equal(calls.length, 0);
      await fill("#command", "启动任务");
      await click("#ask button");
      await until(ready("#confirm[open]"), "Mobile launch confirm did not open");
      // A local test observer records only the request object in this isolated page.
      await evaluate(`(() => {
        const send = window.fetch;
        window.fetch = (url, init) => {
          if (url === "/api/companion" && init?.body && JSON.parse(init.body).op === "confirm") window.testConfirmation = init.body;
          return send(url, init);
        };
      })()`);
      await click("#go");
      await until(() => calls.some(call => call.task === "splits"), "Workflow did not reach second role");
      const replay = await evaluate(`fetch("/api/companion", { method:"POST", headers: {"content-type":"application/json"}, body: window.testConfirmation }).then(response => response.status)`);
      assert.equal(replay, 409);
      await waitText("#state", "1/2", "Mobile progress did not reflect saved first step");
      await capture("04-手机执行进度");
      let useB;
      let pendingA;
      if (multi) {
        pendingA = (await probe({ op: "preview", action: "pause" })).body.confirmation;
        assert.ok(pendingA);
        useDesktopPage();
        await fill(".companion-add input", "家里手机");
        await click(".companion-add button[type=submit]");
        const secondCode = await until(async () => {
          const latest = await value(".companion-pairing input");
          return typeof latest === "string" && latest.length === 32 && latest !== code ? latest : undefined;
        }, "Second pairing code not minted");
        useB = await openMobileContext();
        await zoom(390, 844);
        await cdp("Page.navigate", { url: companionAddress });
        await until(ready("#pairing:not([hidden])"), "Second browser inherited the first session cookie");
        await fill("#code", secondCode);
        await click("#pair-form button");
        await waitText("#connection", "家里手机", "Phone B did not pair independently");
        await waitText("#state", "1/2", "Phone B did not see existing work");
      }
      await fill("#command", "暂停任务");
      await click("#ask button");
      await waitText("#confirm-title", "暂停任务", "Pause confirmation missing");
      await click("#go");
      await waitText("#state", "已暂停", "Workflow has not durably paused");
      releaseTask();
      const pausedCount = calls.length;
      await cdp("Page.reload");
      await waitText("#state", "已暂停", "Mobile reload lost pause state");
      assert.equal(calls.length, pausedCount);
      await capture("05-手机暂停");
      if (multi) {
        await waitText("#receipt", "暂停任务 · 已受理", "Phone B lost its own receipt");
        useDesktopPage();
        await until(async () => await has('[aria-label="撤销 旅途手机"]') && await has('[aria-label="撤销 家里手机"]'), "Desktop device list missing");
        await waitText(".companion-audit", "家里手机 · 暂停", "B pause audit missing");
        await capture("06-桌面双设备与操作记录");
        await click('[aria-label="撤销 旅途手机"]');
        await until(async () => !await has('[aria-label="撤销 旅途手机"]'), "Phone A still on desktop");
        await until(ready('[aria-label="撤销 家里手机"]'), "Single-device revoke removed B");
        useA();
        assert.equal((await probe({ op: "confirm", confirmation: pendingA })).status, 401);
        await cdp("Page.reload");
        await until(ready("#pairing:not([hidden])"), "Revoked A reconnected without a new pairing");
        useB();
        await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        await waitText("#connection", "连接中断", "Offline UI missing");
        await waitText("#sync-time", "已陈旧", "Stale status timestamp not marked");
        await capture("07-手机断线与旧回执");
        assert.equal(await has("#actions button:nth-child(2)"), false);
        assert.equal(calls.length, pausedCount);
        await cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await waitText("#connection", "家里手机", "B did not reconnect");
        assert.equal(calls.length, pausedCount);
        await waitText("#receipt", "暂停任务 · 已受理", "Phone B did not recover its own receipt");
      }
      await fill("#command", "继续任务");
      await click("#ask button");
      await waitText("#confirm-title", "继续任务", "Resume confirmation missing");
      await click("#go");
      await waitText("#state", "已完成", "Resumed workflow did not complete");
      await capture("08-完成与最近同步");
      assert.equal(calls.filter(call => call.phase === "TEAM_WORKFLOW_PLAN").length, 1);
      assert.equal(calls.filter(call => call.task === "papers").length, 1);
      assert.equal(calls.filter(call => call.task === "splits").length, 2);
      assert.doesNotMatch(await read("body"), new RegExp([privateMarker, draftMarker, outputMarker, "fixture-only"].join("|")));

      if (multi) useDesktopPage();
      else {
        await zoom(1280, 820);
        await cdp("Page.navigate", { url: origin });
      }
      await until(ready(".team-draft textarea"), "Desktop session did not return");
      await until(async () => await value(groupDraft) === draftMarker, "Desktop draft was changed");
      await waitText(".team-transcript", "手机助手 · 已授权模板", "Companion source label missing");
      if (!multi) await openDesktop();
      await until(ready(".companion-pairing .companion-stop"), "Desktop revoke missing");
      if (multi) {
        await waitText(".companion-audit", "家里手机 · 继续", "B resume audit missing");
        assert.equal(await evaluate("document.querySelectorAll('.companion-audit li').length"), 3);
        assert.match(await read(".companion-audit"), /旅途手机 · 启动/);
        assert.doesNotMatch(await read(".companion-audit"), new RegExp([privateMarker, draftMarker, outputMarker, "COMPANION-ALLOW"].join("|")));
        await click(".companion-audit li:first-child button");
        await until(ready(".team-workflow-board"), "Audit task link did not open the task board");
        await waitText(".team-workflow-board", "验证分组", "Audit did not open the accepted synthetic workflow");
        await openDesktop();
        await waitText(".companion-audit", "旅途手机 · 启动", "Audit did not survive reopening");
        await click(".companion-pairing .companion-stop");
        useB();
      } else {
        await click(".companion-pairing .companion-stop");
        await until(ready(desktop + " select"), "Desktop did not revoke");
      }
      await zoom(390, 844);
      await cdp("Page.navigate", { url: companionAddress });
      await until(ready("#pairing:not([hidden])"), "Phone retained access after desktop revoke");
      assert.equal(await has("#task:not([hidden])"), false);
      assert.equal(calls.length, 6);
      console.log(JSON.stringify({ mobile: [390, 844], bridge: "actual", trustedHttpsProxy: privateTls, uiServer: "Compose entrypoint invoked as host process", unknown: "rejected",
        crossProjectField: "rejected", crossOrigin: [403, 403], unauthenticated: 401, pairReplay: 401, confirmationReplay: 409, cancelledPreview: 0,
        independentContexts: multi, singleDeviceRevocation: multi, offlineReconnect: multi, scopedAuditRows: multi ? 3 : undefined, pausedAfterReload: true, resumed: true, oldDraft: true, revoked: true, calls }));
    } finally { releaseTask(); }
  },
});

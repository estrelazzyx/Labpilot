import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { TeamStore } from "./team-store.mjs";

const web = fileURLToPath(new URL("../", import.meta.url));
const fixture = await mkdtemp(join(tmpdir(), "labpilot-team-history-ui-"));
const project = join(fixture, "project");
const pi = join(fixture, "pi");
const storage = join(fixture, "bridge");
const profile = join(fixture, "chromium");
const staticDir = join(fixture, "web");
const token = "local-history-ui-token";
const messageCount = Number(process.env.LABPILOT_HISTORY_UI_MESSAGES ?? 101);
const smallWindow = process.env.LABPILOT_HISTORY_UI_NARROW === "1";
assert.ok([101, 1000].includes(messageCount), "Use 101 or 1000 fixture messages");
const processes = [];
let browserSocket;
let calls = 0;
let release;
const held = new Promise(resolve => { release = resolve; });

const model = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(body.tools?.length ?? 0, 0);
    assert.match(JSON.stringify(body.messages), /历史流式验收/);
    calls++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
      id: "local-team-history", object: "chat.completion.chunk", created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    frame({ role: "assistant", content: "历史验收首段" });
    await held;
    frame({ content: "，历史验收定稿" });
    frame({}, "stop");
    res.end("data: [DONE]\n\n");
  } catch (error) {
    if (!res.headersSent) res.writeHead(500);
    res.end(String(error));
  }
});

async function until(probe, description) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await probe();
    if (value) return value;
    await delay(60);
  }
  throw new Error(description);
}

let logs = "";
function launch(command, args, options) {
  const process = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  processes.push(process);
  process.on("error", error => { logs += error.message + "\n"; });
  process.stdout.on("data", chunk => { logs += chunk; });
  process.stderr.on("data", chunk => { logs += chunk; });
  return process;
}

try {
  await Promise.all([mkdir(project), mkdir(pi), mkdir(storage)]);
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const longName = "审查员·跨数据源复现实验与指标一致性独立复核负责人（第七轮）";
  const localModel = { provider: "local-history", id: "test-model" };
  const store = new TeamStore(storage);
  const teamId = store.save(project, null, { name: "历史验收团队", library: null,
    main: { id: "main", name: "主 Agent", model: localModel }, roles: [{ id: "reviewer", name: longName, model: localModel }] }).id;
  const { id: chatId } = store.newChat(project, teamId, "main");
  const other = store.newChat(project, teamId, "main");
  store.label(chatId, "rename", "团队历史搜索验收");
  store.label(other.id, "rename", "隔离会话");
  const old = store.add(chatId, "fixture", { kind: "answer", name: "审查", text: "第一条\n准备数据\n锁定版本\n核对结果\n中文折叠目标" });
  store.add(chatId, "fixture", { kind: "answer", name: "审查", text: "第二条 中文折叠目标" });
  store.add(other.id, "fixture", { kind: "answer", name: "审查", text: "另一会话专属 中文折叠目标" });
  for (let index = 3; index < messageCount; index++) {
    store.add(chatId, "fixture", index === messageCount - 1
      ? { kind: "search", name: "网页搜索", text: "系统通知：未找到可用的公开资料。" }
      : { kind: "answer", name: "审查", text: "中间记录 " + index });
  }
  const quote = store.add(chatId, "fixture", { kind: "answer", name: "审查", text: "末尾引用第一条",
    replyTo: { id: old.id, name: old.name, text: old.text } });
  store.close();
  await writeFile(join(pi, "models.json"), JSON.stringify({ providers: { [localModel.provider]: {
    baseUrl: "http://127.0.0.1:" + model.address().port + "/v1", api: "openai-completions",
    apiKey: "fixture-only", authHeader: true, models: [{ id: localModel.id, name: "Fixture", input: ["text"], contextWindow: 16384, maxTokens: 1024 }],
  } } }));
  await writeFile(join(storage, "desktop-view.json"), JSON.stringify({ kind: "team", project, teamId, chatId }));
  await cp(join(web, "dist"), staticDir, { recursive: true });
  const indexFile = join(staticDir, "index.html");
  const html = await readFile(indexFile, "utf8");
  await writeFile(indexFile, html.replace("<head>", '<head><script src="/desktop-fixture.js"></script>'));
  await writeFile(join(staticDir, "desktop-fixture.js"), "window.labpilotDesktop = { token: " + JSON.stringify(token) + ", appearance: 'light' };");
  const bridge = launch(process.execPath, ["bridge/server.mjs"], { cwd: web, env: {
    PATH: process.env.PATH, HOME: fixture, TMPDIR: fixture, PI_CODING_AGENT_DIR: pi, PI_PROJECT_ROOTS: project,
    LABPILOT_AGENT_DATA: storage, LABPILOT_STATIC_DIR: staticDir,
    LABPILOT_DESKTOP: "1", LABPILOT_DESKTOP_FIXTURE: "1", LABPILOT_AUTH_TOKEN: token, LABPILOT_AGENT_BRIDGE_PORT: "0",
    ...(process.env.LABPILOT_TEST_RPC_ENTRY ? { PI_RPC_ENTRY: process.env.LABPILOT_TEST_RPC_ENTRY } : {}),
  } });
  const port = await until(() => /LABPILOT_BRIDGE_PORT=(\d+)/.exec(logs)?.[1], "Bridge did not launch");
  assert.equal(bridge.exitCode, null);
  const origin = "http://127.0.0.1:" + port;
  launch(process.env.LABPILOT_TEST_CHROMIUM ?? "chromium", ["--headless", "--no-sandbox", "--no-first-run",
    "--disable-background-networking", "--disable-component-update", "--no-proxy-server", "--remote-debugging-port=0",
    smallWindow ? "--window-size=760,568" : "--window-size=1280,820", "--user-data-dir=" + profile, "about:blank"]);
  const debuggerPort = await until(async () =>
    /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1] ||
    (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0],
  "Chromium did not launch");
  const [page] = await fetch("http://127.0.0.1:" + debuggerPort + "/json/list").then(response => response.json());
  browserSocket = new WebSocket(page.webSocketDebuggerUrl);
  await once(browserSocket, "open");
  let sequence = 0;
  const pending = new Map();
  browserSocket.on("message", raw => {
    const result = JSON.parse(raw);
    if (result.method === "Runtime.exceptionThrown") logs += String(result.params.exceptionDetails.exception?.description) + "\n";
    if (result.method === "Network.loadingFailed") logs += result.params.errorText + "\n";
    const request = pending.get(result.id);
    if (!request) return;
    pending.delete(result.id);
    if (result.error) request.reject(new Error(result.error.message));
    else request.resolve(result.result);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    browserSocket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const response = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  await cdp("Runtime.enable");
  await cdp("Network.enable");
  const navigation = await cdp("Page.navigate", { url: origin });
  assert.equal(navigation.errorText, undefined);
  const row = id => "#team-entry-" + id;
  const has = selector => evaluate("Boolean(document.querySelector(" + JSON.stringify(selector) + "))");
  const click = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const inject = (selector, text) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const status = () => evaluate("document.querySelector('.team-find [role=status]')?.textContent");
  const clickPage = label => evaluate(`[...document.querySelectorAll(".team-history-paging button")].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  const fold = row(old.id) + ' .team-message-toggle[aria-expanded="true"]';
  const marker = row(old.id) + ' mark[data-find-current="true"]';
  try { await until(() => has(row(quote.id)), "Latest Team history did not render"); }
  catch (error) {
    logs += await evaluate("JSON.stringify({ location: location.href, desktop: Boolean(window.labpilotDesktop), body: document.body?.innerText?.slice(0,900) })");
    throw error;
  }
  assert.equal(await has(row(old.id)), false);
  assert.equal(await has(row(quote.id) + " header > [data-icon=monogram]"), true);
  assert.equal(await has(".team-search[data-person=system] [data-icon=system]"), true);
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "f", code: "KeyF", modifiers: 4 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", modifiers: 4 });
  await until(() => has(".team-find input"), "Meta+F did not open transcript search");
  await inject(".team-find input", "中文折叠目标");
  await until(async () => await status() === "1 / 2" && await has(fold) && await has(marker), "Search did not open the old folded match");
  assert.equal(await evaluate(`(() => {
    const match = document.querySelector(${JSON.stringify(marker)}).getBoundingClientRect();
    const viewport = document.querySelector(".team-transcript").getBoundingClientRect();
    return match.top >= viewport.top && match.bottom <= viewport.bottom;
  })()`), true);
  await click('[aria-label="下一个匹配"]');
  await until(async () => await status() === "2 / 2", "Global next match was not selected");
  await click('[aria-label="关闭查找"]');
  await click(".team-return-latest button");
  await until(() => has(row(quote.id)), "Return to latest did not reload the tail");
  await click(row(quote.id) + " .team-quote a");
  await until(() => has(fold), "A quote outside the window did not open its old target");
  await click(".team-return-latest button");
  await until(() => has(row(quote.id)), "Latest history was unavailable after jumping to a quote");
  const pages = Math.ceil(messageCount / 100) - 1;
  for (let index = 0; index < pages; index++) {
    const prior = await evaluate("document.querySelector('.team-transcript article').id");
    await clickPage("加载更早消息");
    await until(() => evaluate(`document.querySelector('.team-transcript article').id !== ${JSON.stringify(prior)}`), "Older page did not move");
  }
  assert.equal(await has(row(old.id)), true);
  for (let index = 0; index < pages; index++) {
    const prior = await evaluate("document.querySelector('.team-transcript article').id");
    await clickPage("加载更新消息");
    await until(() => evaluate(`document.querySelector('.team-transcript article').id !== ${JSON.stringify(prior)}`), "Newer page did not move");
  }
  assert.equal(await has(row(quote.id)), true);
  await click(".team-return-latest button");
  await inject(".team-draft textarea", "@" + longName + " 历史流式验收");
  await until(() => has(".team-compose button.primary:not(:disabled)"), "Team composer could not send");
  await click(".team-compose button.primary");
  await until(() => evaluate("document.querySelector('.team-stream')?.textContent.includes('历史验收首段')"), "Mock stream did not appear");
  const identity = selector => evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    const name = row?.querySelector('.team-message-name');
    const avatar = row?.querySelector('header > .team-identity-avatar');
    return { id: row?.id, name: name?.title, icon: avatar?.dataset.icon, tone: avatar?.dataset.tone,
      clipped: name?.scrollWidth > name?.clientWidth };
  })()`);
  const streaming = await identity(".team-stream");
  assert.equal(streaming.name, longName);
  assert.equal(streaming.icon, "monogram");
  assert.equal(streaming.clipped, true);
  if (process.env.LABPILOT_IDENTITY_CAPTURES) {
    const { data } = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(join(process.env.LABPILOT_IDENTITY_CAPTURES, "06-legacy-stream.png"), Buffer.from(data, "base64"));
  }
  await click('[aria-label="查找消息"]');
  await inject(".team-find input", "中文折叠目标");
  await until(() => has(marker), "Search could not jump during the active stream");
  release();
  await until(() => evaluate("document.querySelector('.team-return-latest [role=status]')?.textContent === '1 条新回复'"), "Final reply was not counted while reading history");
  assert.equal(await has(marker), true);
  await click(".team-return-latest button");
  await until(() => evaluate("document.querySelector('.team-transcript').textContent.includes('历史验收定稿')"), "Final reply did not appear at latest");
  assert.deepEqual(await identity("#" + streaming.id), streaming);
  assert.equal(calls, 1);
  const viewport = await evaluate("({width: innerWidth, height: innerHeight, fits: document.documentElement.scrollWidth <= innerWidth})");
  assert.equal(viewport.fits, true);
  console.log(JSON.stringify({ browser: "Chromium", messages: messageCount, viewport, scopedMatches: 2, oldQuoteExpanded: true,
    navigatedBothDirections: true, oldSearchDuringStream: true, independentFinalReplyCount: true, longNameAndLegacyFallback: true, streamIdentityStable: true, shortcut: "Meta+F", mockRequests: calls }));
} catch (error) {
  throw new Error(String(error) + "\n" + logs.slice(-2600), { cause: error });
} finally {
  release();
  browserSocket?.close();
  for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  for (const child of processes) if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([once(child, "exit"), delay(2500)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  model.closeAllConnections();
  model.close();
  await rm(fixture, { recursive: true, force: true, maxRetries: 5 });
}

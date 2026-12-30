import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, realpath, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const web = fileURLToPath(new URL("../", import.meta.url));
const rpc = process.env.LABPILOT_TEST_RPC_ENTRY ?? new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url);
await access(rpc).catch(() => { throw new Error("Pi RPC bundle is missing. See the Web workspace README."); });

const directory = await realpath(await mkdtemp(join(tmpdir(), "labpilot-flow-")));
const project = join(directory, "project");
const otherProject = join(directory, "other-project");
await mkdir(project);
await mkdir(otherProject);
const listen = async server => { server.listen(0, "127.0.0.1"); await once(server, "listening"); return server.address().port; };
const token = "local-smoke-test-token";
const question = "Smoke test: reply with two chunks.";
const answer = "LabPilot smoke passed.";
const modelId = "local-flow-model";
const calls = [];
const teamCalls = [];
const liveReplies = new Map();
const splitReplies = new Map();
const splitAttempts = new Map();
const dialogueWaitMs = Number(process.env.LABPILOT_DIALOGUE_WAIT_MS ?? 0);
assert.ok(Number.isSafeInteger(dialogueWaitMs) && dialogueWaitMs >= 0 && dialogueWaitMs <= 300000);
const longMockMs = Number(process.env.LABPILOT_LONG_SMOKE_MS ?? (process.env.LABPILOT_LONG_SMOKE === "1" ? 41000 : 100));
assert.ok(Number.isSafeInteger(longMockMs) && longMockMs >= 100 && longMockMs <= 30 * 60 * 1000, "Invalid mock delay");
let designCalls = 0;
let interruptDesign;
const reviewerMarker = "列名检查-42";
const secondModel = "local-evidence-model";
async function heldSplitReply(request, res, key, first, last) {
  splitAttempts.set(key, (splitAttempts.get(key) ?? 0) + 1);
  assert.ok(!splitReplies.has(key), "The provider received a duplicate " + key);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const sendChunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({ id: key,
    object: "chat.completion.chunk", created: 1, model: request.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
  sendChunk({ role: "assistant", content: first });
  const proceed = await new Promise(resolve => {
    splitReplies.set(key, { model: request.model, release: () => resolve(true), disconnect: () => res.destroy(), closed: false });
    res.once("close", () => { splitReplies.get(key).closed = true; resolve(false); });
  });
  if (proceed) {
    sendChunk({ content: last });
    sendChunk({}, "stop");
    res.end("data: [DONE]\n\n");
  }
}

async function teamReply(request, res) {
  const phase = JSON.stringify(request.messages).match(/Phase: (TEAM_[A-Z_]+)/)?.[1];
  if (!phase) return false;
  assert.equal(request.tools?.length ?? 0, 0);
  const content = request.messages.findLast(message => message.role === "user").content;
  const context = JSON.parse(typeof content === "string" ? content : content.map(part => part.text).join(""));
  teamCalls.push({ model: request.model, phase, context });
  if (context.question === "SPACE-TEAM-08") {
    assert.equal(phase, "TEAM_FOLLOW_UP");
    assert.doesNotMatch(JSON.stringify(context), /SPACE-DIALOGUE/);
    await heldSplitReply(request, res, "team", "TEAM-ONLY-08 初段", " TEAM-ONLY-08 尾段");
    return true;
  }
  let answer;
  if (/^流式 [AB] 验收/.test(context.question)) {
    const group = context.question.split(" ")[1];
    const key = group + "/" + phase;
    assert.ok(!liveReplies.has(key), "A streamed model call was repeated: " + key);
    if (group === "B" && phase === "TEAM_PEER_REPLY") assert.match(context.incoming.text, /B 首段.*B 尾段/);
    if (group === "B" && phase === "TEAM_FOLLOW_UP") assert.match(context.quotedMessage.text, /列名检查-42/);
    assert.equal(request.model, phase === "TEAM_PEER_REPLY" ? secondModel : modelId);
    const prefix = group + (phase === "TEAM_PEER_REPLY" ? " 接续首段" : " 首段");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({ id: key, object: "chat.completion.chunk",
      created: 1, model: request.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    chunk({ role: "assistant", content: prefix });
    const proceed = await new Promise(resolve => {
      liveReplies.set(key, { release: () => resolve(true), closed: false });
      res.once("close", () => { liveReplies.get(key).closed = true; resolve(false); });
    });
    if (proceed) {
      chunk({ content: " " + group + " 尾段" });
      chunk({}, "stop");
      res.end("data: [DONE]\n\n");
    }
    return true;
  }
  if (phase === "TEAM_WORKFLOW_PLAN") {
    answer = JSON.stringify({ tasks: [
      { id: "evidence", roleId: "papers", title: "证据核对", brief: "找关键证据", dependsOn: [] },
      { id: "design", roleId: "model-design", title: "后续设计", brief: "依据证据建对照", dependsOn: ["evidence"] },
    ] });
  } else if (phase === "TEAM_WORKFLOW_TASK" && context.task.id === "evidence") {
    await delay(longMockMs);
    answer = "持久证据-68 [1]";
  } else if (phase === "TEAM_WORKFLOW_TASK") {
    assert.equal(context.handoffs[0].result, "持久证据-68 [1]");
    designCalls++;
    if (designCalls <= 2) {
      await new Promise(resolve => {
        interruptDesign = resolve;
        res.once("close", resolve);
      });
      res.destroy();
      return true;
    }
    answer = designCalls === 3 ? "超".repeat(6001) : "设计已接续-33 [1]";
  } else if (phase === "TEAM_WORKFLOW_REVIEW") {
    answer = JSON.stringify({ decision: "accept", taskId: null, notes: ["已复核"] });
  } else if (phase === "TEAM_WORKFLOW_REPORT") {
    answer = JSON.stringify({ summary: "设计已接续-33 [1]", openIssues: ["待真实实验验证"] });
  } else if (phase === "TEAM_FOLLOW_UP" && context.quotedMessage) {
    assert.match(context.quotedMessage.text, /列名检查-42/);
    assert.equal(context.handoffTo, "证据");
    assert.equal(request.model, modelId);
    answer = "交给证据：引用探针-81。";
  } else if (phase === "TEAM_PEER_REPLY") {
    assert.equal(request.model, secondModel);
    assert.match(context.incoming.text, /引用探针-81/);
    answer = "回复审查：我已接收引用探针-81。";
  } else if (phase === "TEAM_DISCUSSION" && request.model === modelId) {
    answer = "先做" + reviewerMarker + "。";
  } else if (phase === "TEAM_DISCUSSION") {
    answer = "针对" + context.discussion[0].text.match(/列名检查-\d+/u)[0] + "增加重复列名用例。";
  } else if (phase === "TEAM_DISCUSSION_RESPONSE") {
    assert.match(context.discussion.at(-1).text, /列名检查-42.*重复列名/u);
    answer = "我采纳重复列名用例，纳入" + reviewerMarker + "。";
  } else if (phase === "TEAM_DISCUSSION_SUMMARY") {
    assert.match(context.discussion.at(-1).text, /采纳/u);
    answer = "两位成员已讨论并采纳重复列名检查 [W1] [W42]。";
  } else if (phase === "TEAM_ANSWER") {
    assert.equal(context.webSources[0].title, "Python csv");
    answer = "角色单聊使用 [W1]。";
  } else {
    assert.equal(phase, "TEAM_FOLLOW_UP");
    assert.equal(context.webSources[0].title, "Python csv");
    assert.ok(context.history.some(item => item.name === "证据" && item.model === "labpilot-evidence/" + secondModel));
    answer = "继续执行" + context.history.findLast(item => item.name === "审查").text.match(/列名检查-\d+/u)[0] + "。";
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [delta, finish_reason] of [[{ role: "assistant", content: answer }, null], [{}, "stop"]]) {
    res.write("data: " + JSON.stringify({ id: "local-team", object: "chat.completion.chunk", created: 1, model: request.model,
      choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
  return true;
}
const evidenceProvider = createServer(async (req, res) => {
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(parsed.model, secondModel);
    const dialogue = parsed.messages.findLast(message => message.role === "user")?.content;
    const text = typeof dialogue === "string" ? dialogue : dialogue?.map(part => part.text ?? "").join("");
    if (text === "SPACE-UNFILED") return await heldSplitReply(parsed, res, "unfiled", "UNFILED", " 尾段");
    if (text === "SPACE-OFFLINE-FIRST" || text === "SPACE-OFFLINE-RETRY") {
      assert.doesNotMatch(JSON.stringify(parsed.messages), /UNFILED/);
      const prefix = text.slice("SPACE-".length);
      return await heldSplitReply(parsed, res, prefix, prefix, " 尾段");
    }
    if (text === "SPACE-DIALOGUE-FIRST") return await heldSplitReply(parsed, res, "first", "DIALOGUE-FIRST", " 尾段");
    if (text === "SPACE-DIALOGUE-DRAFT-FAIL") {
      assert.doesNotMatch(JSON.stringify(parsed.messages), /DIALOGUE-FIRST/);
      return await heldSplitReply(parsed, res, "draftFail", "DIALOGUE-DRAFT-FAIL", " 尾段");
    }
    if (["SPACE-DIALOGUE-08", "SPACE-DIALOGUE-DISCONNECT-08", "SPACE-DIALOGUE-RECONNECT-08", "SPACE-DIALOGUE-COLD-09", "SPACE-DIALOGUE-PROVIDER-09"].includes(text)) {
      assert.doesNotMatch(JSON.stringify(parsed.messages), /TEAM-ONLY-08|SPACE-TEAM-08/);
      const key = text.includes("PROVIDER") ? "providerDrop" : text.includes("COLD") ? "cold" :
        text.includes("RECONNECT") ? "reconnected" : text.includes("DISCONNECT") ? "disconnectedNormal" : "normal";
      const first = { providerDrop: "DIALOGUE-PROVIDER-09", cold: "DIALOGUE-COLD-09", reconnected: "DIALOGUE-BACK-08",
        disconnectedNormal: "DIALOGUE-CUT-08", normal: "DIALOGUE-ONLY-08 初段" }[key];
      await heldSplitReply(parsed, res, key, first, " 尾段");
      return;
    }
    assert.ok(await teamReply(parsed, res));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const provider = createServer(async (req, res) => {
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(parsed.model, modelId);
    assert.equal(parsed.stream, true);
    if (await teamReply(parsed, res)) return;
    calls.push({ url: req.url, model: parsed.model, stream: parsed.stream, messages: parsed.messages, tools: parsed.tools });
    res.writeHead(200, { "content-type": "text/event-stream" });
    function chunk(delta, finish_reason = null) {
      res.write("data: " + JSON.stringify({ id: "chatcmpl-local", object: "chat.completion.chunk", created: 1, model: modelId, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    }
    chunk({ role: "assistant", content: "LabPilot " });
    await delay(60);
    chunk({ content: "smoke passed." });
    chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const searches = [];
const searchProvider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  searches.push({ method: req.method, path: req.url, body: JSON.parse(body) });
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ results: [
    { url: "https://docs.python.org/3/library/csv.html", title: "Python csv", snippet: "Read and write CSV files." },
    { url: "https://127.0.0.1/local", title: "Private", snippet: "Not a usable link." },
    { url: "https://my-station.internal/local", title: "Private DNS", snippet: "Not a usable link." },
  ] }));
});
const searchUrl = "http://127.0.0.1:" + await listen(searchProvider) + "/search";
const baseUrl = "http://127.0.0.1:" + await listen(provider) + "/v1";
const evidenceUrl = "http://127.0.0.1:" + await listen(evidenceProvider) + "/v1";
const portProbe = createServer();
const port = await listen(portProbe);
await new Promise(resolve => portProbe.close(resolve));
const address = "127.0.0.1:" + port;
const origin = "http://" + address;
let logs = "";
function startBridge() {
  const proc = spawn(process.execPath, ["bridge/server.mjs"], {
  cwd: web,
  env: {
    PATH: process.env.PATH,
    HOME: directory,
    TMPDIR: directory,
    LABPILOT_AGENT_DATA: join(directory, "bridge"),
    PI_CODING_AGENT_DIR: join(directory, "pi"),
    PI_PROJECT_ROOTS: [project, otherProject].join(";"),
    ...(process.env.LABPILOT_TEST_RPC_ENTRY ? { PI_RPC_ENTRY: process.env.LABPILOT_TEST_RPC_ENTRY } : {}),
    LABPILOT_TEAM_SEARCH_URL: searchUrl,
    LABPILOT_BIND: "127.0.0.1",
    LABPILOT_DESKTOP: "1", LABPILOT_DESKTOP_FIXTURE: "1",
    LABPILOT_AGENT_BRIDGE_PORT: String(port),
    LABPILOT_AUTH_TOKEN: token,
  },
  stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", chunk => { logs += chunk; });
  proc.stderr.on("data", chunk => { logs += chunk; });
  return proc;
}
let child = startBridge();
const sockets = [];
let sequence = 0;
async function connect(resume, observe) {
  const ws = new WebSocket("ws://" + address + "/ws", { origin });
  sockets.push(ws);
  const messages = [];
  ws.on("message", raw => messages.push(JSON.parse(raw)));
  ws.on("error", error => messages.push({ kind: "socket_error", payload: { message: error.message } }));
  await once(ws, "open", { signal: AbortSignal.timeout(5000) });
  const wait = async (predicate, label, from = 0) => {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const result = messages.slice(from).find(predicate);
      if (result) return result;
      await delay(20);
    }
    throw new Error(label + " not received: " + JSON.stringify(messages.slice(-7)));
  };
  const request = async (type, parameters = {}, expectedSuccess = true) => {
    const id = String(++sequence);
    ws.send(JSON.stringify({ id, type, ...parameters }));
    const { payload } = await wait(message => message.kind === "response" && message.payload.id === id, type);
    assert.equal(payload.success, expectedSuccess, type + ": " + payload.error);
    return payload.data;
  };
  if (resume) ws.send(JSON.stringify({ type: "auth", token, resume, observe }));
  else await request("auth", { token });
  await wait(message => message.kind === "ready", "initial ready");
  return { ws, messages, wait, request };
}
try {
  for (let count = 0; count < 60; count++) {
    const healthy = await fetch(origin + "/bridge/health").then(res => res.ok).catch(() => false);
    if (healthy) break;
    if (count === 59) throw new Error("Bridge health check timed out");
    await delay(100);
  }
  const client = await connect();
  assert.deepEqual((await client.request("get_model_settings")).providers, []);
  const { accounts } = await client.request("get_provider_accounts");
  assert.ok(accounts.some(account => account.providerId && account.loginLabel));
  let from = client.messages.length;
  await client.request("save_model_provider", { provider: {
    id: "labpilot-smoke", name: "Local Smoke", baseUrl, api: "openai-completions",
    apiKey: "mock-provider-key", authHeader: true,
    models: [{ id: modelId, name: "Local Smoke", reasoning: false, imageInput: false, contextWindow: 16384, maxTokens: 1024 }],
  } });
  await client.wait(message => message.kind === "ready", "ready after configuring model", from);
  const { models } = await client.request("get_available_models");
  assert.ok(models.some(model => model.id === modelId && model.provider === "labpilot-smoke"));
  await client.request("set_model", { provider: "labpilot-smoke", modelId });
  const state = await client.request("get_state");
  assert.equal(client.messages.find(message => message.kind === "ready").payload.desktopView.kind, "project");
  assert.equal(state.model.id, modelId);
  console.log("model configured and selected");
  from = client.messages.length;
  await client.request("prompt", { message: question });
  await client.wait(message => message.kind === "event" && message.payload.type === "agent_end", "agent_end", from);
  const deltas = client.messages.slice(from)
    .filter(message => message.kind === "event" && message.payload.type === "message_update")
    .map(message => message.payload.assistantMessageEvent)
    .filter(event => event?.type === "text_delta")
    .map(event => event.delta);
  assert.deepEqual(deltas, ["LabPilot ", "smoke passed."]);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(question)));
  console.log("prompt reaches local model; two text chunks return");
  const { sessions } = await client.request("list_sessions");
  assert.equal(sessions.length, 1);
  assert.ok(sessions[0].name.includes(question));
  const disconnected = once(client.ws, "close");
  client.ws.close();
  await disconnected;
  const reloaded = await connect();
  const afterReload = await reloaded.request("list_sessions");
  assert.equal(afterReload.sessions[0].path, sessions[0].path);
  await reloaded.request("switch_session", { sessionPath: sessions[0].path });
  const history = await reloaded.request("get_messages");
  assert.ok(history.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(question)));
  assert.ok(history.messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes(answer)));
  assert.equal(calls.length, 1);
  console.log("reload finds session, restores history without calling model again");

  const library = await reloaded.request("knowledge_create", { name: "Fixture library" });
  const libraryId = library.id;
  const document = "青铜灯塔采用潮汐储能。";
  await reloaded.request("knowledge_import", { libraryId, name: "beacon.md", content: document });
  const sources = await reloaded.request("knowledge_search", { libraryId, query: "青铜灯塔" });
  assert.equal(sources[0].excerpt, document);
  from = reloaded.messages.length;
  await reloaded.request("knowledge_open", { libraryId });
  await reloaded.wait(message => message.kind === "ready" && message.payload.library?.id === libraryId, "knowledge ready", from);
  assert.equal((await reloaded.request("list_sessions")).sessions.length, 0);
  await reloaded.request("switch_session", { sessionPath: sessions[0].path }, false);
  await reloaded.request("set_permission", { mode: "full" }, false);
  await reloaded.request("prompt", { message: "Ordinary prompt" }, false);
  const unmatched = await reloaded.request("knowledge_ask", { libraryId, question: "unmatchedzz" });
  assert.equal(unmatched.noMatches, true);
  assert.equal(calls.length, 1);
  const groundedQuestion = "青铜灯塔采用什么储能？";
  from = reloaded.messages.length;
  await reloaded.request("knowledge_ask", { libraryId, question: groundedQuestion });
  await reloaded.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "knowledge settled", from);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].tools?.length ?? 0, 0);
  assert.ok(calls[1].messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(document)));
  const groundedSessions = (await reloaded.request("list_sessions")).sessions;
  assert.equal(groundedSessions.length, 1);
  assert.equal(groundedSessions[0].name, groundedQuestion);

  const other = await realpath(otherProject);
  from = reloaded.messages.length;
  // Project switches reply with a new ready event.
  reloaded.ws.send(JSON.stringify({ id: String(++sequence), type: "set_project", path: other }));
  await reloaded.wait(message => message.kind === "ready" && message.payload.project === other, "other project ready", from);
  assert.deepEqual(await reloaded.request("knowledge_list"), []);
  await reloaded.request("knowledge_open", { libraryId }, false);
  await reloaded.request("knowledge_search", { libraryId, query: "青铜灯塔" }, false);
  await reloaded.request("switch_session", { sessionPath: groundedSessions[0].path }, false);
  assert.equal(calls.length, 2);
  console.log("grounded RPC carries only selected evidence, with no tools, no call on misses, and project/session isolation");

  from = reloaded.messages.length;
  const { providers } = await reloaded.request("save_model_provider", { provider: {
    id: "labpilot-evidence", name: "Local Evidence", baseUrl: evidenceUrl, api: "openai-completions",
    apiKey: "mock-evidence-key", authHeader: true,
    models: [{ id: secondModel, name: "Local Evidence", contextWindow: 16384, maxTokens: 1024 }],
  } });
  assert.ok(providers.some(item => item.id === "labpilot-evidence" && item.credential === "stored"));
  assert.ok(!JSON.stringify(providers).includes("mock-evidence-key"));
  await reloaded.wait(message => message.kind === "ready", "ready after configuring the second provider", from);
  const configured = (await reloaded.request("get_available_models")).models;
  const a = configured.find(item => item.provider === "labpilot-smoke" && item.id === modelId);
  const b = configured.find(item => item.provider === "labpilot-evidence" && item.id === secondModel);
  assert.ok(a && b);
  const team = await reloaded.request("team_save", { scope: other, teamId: null, config: {
    name: "Fixture team", libraryId: null, main: { name: "协调", model: a },
    roles: [{ id: "review", name: "审查", profile: "reviewer", model: a },
      { id: "evidence", name: "证据", profile: "scout", model: b }],
  } });
  const chat = await reloaded.request("team_new_chat", { scope: other, teamId: team.id, role: "main" });
  const scope = { scope: other, teamId: team.id, chatId: chat.id };
  async function settled(client, key = scope) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const history = await client.request("team_history", key);
      if (!history.active) return history;
      await delay(25);
    }
    assert.fail("Discussion did not finish");
  }
  assert.equal((await reloaded.request("team_list", { scope: other })).webSearchAvailable, true);
  const webQuery = "Python CSV 重复列名";
  await reloaded.request("team_discuss", { ...scope, text: "讨论如何校验 CSV 文件。", webQuery });
  const discussion = await settled(reloaded);
  assert.deepEqual(teamCalls.map(({ model, phase }) => [model, phase]), [
    [modelId, "TEAM_DISCUSSION"], [secondModel, "TEAM_DISCUSSION"],
    [modelId, "TEAM_DISCUSSION_RESPONSE"], [modelId, "TEAM_DISCUSSION_SUMMARY"],
  ]);
  assert.match(discussion.messages.find(item => item.name === "证据" && item.kind === "discussion").text, /列名检查-42/u);
  const discussionSummary = discussion.messages.findLast(message => message.stage === "summary" && message.kind === "answer");
  assert.match(discussionSummary.text, /\[W1\]/);
  assert.doesNotMatch(discussionSummary.text, /\[W42\]/);
  assert.equal(discussion.messages.at(-1).kind, "report");
  const persistedSources = discussion.messages.find(message => message.kind === "search").webSources;
  assert.equal(persistedSources.length, 1);
  assert.equal(persistedSources[0].url, "https://docs.python.org/3/library/csv.html");
  assert.ok(teamCalls.every(({ context }) => JSON.stringify(context.webSources) === JSON.stringify(persistedSources)));
  assert.deepEqual(searches, [{ method: "POST", path: "/search", body: { query: webQuery, limit: 5 } }]);

  const reopened = await connect();
  from = reopened.messages.length;
  reopened.ws.send(JSON.stringify({ id: String(++sequence), type: "set_project", path: other }));
  await reopened.wait(message => message.kind === "ready" && message.payload.project === other, "restored team project", from);
  assert.deepEqual((await reopened.request("team_history", scope)).messages, discussion.messages);
  await reopened.request("team_follow_up", { ...scope, recipientId: "review", text: "如何执行？", webQuery });
  const followUp = await settled(reopened);
  assert.equal(followUp.messages.findLast(item => item.kind === "user").recipient, "审查");
  assert.match(followUp.messages.at(-1).text, /列名检查-42/u);
  assert.equal(followUp.messages.at(-1).model, "labpilot-smoke/" + modelId);
  const direct = await reopened.request("team_new_chat", { scope: other, teamId: team.id, role: "evidence" });
  const directScope = { ...scope, chatId: direct.id };
  await reopened.request("team_prompt", { ...directScope, text: "给具体建议", webQuery });
  const directHistory = await settled(reopened, directScope);
  assert.equal(directHistory.messages.at(-1).name, "证据");
  assert.match(directHistory.messages.at(-1).text, /\[W1\]/);
  assert.equal(searches.length, 3);
  for (const { body } of searches) assert.deepEqual(body, { query: webQuery, limit: 5 });
  console.log("two local model providers, whole-team and direct replies, in-thread follow-up, public search and reconnect passed");

  const original = discussion.messages.find(message => message.kind === "discussion" && message.name === "审查");
  await reopened.request("team_follow_up", { ...directScope, recipientId: "review", replyTo: original.id, text: "拒绝跨会话" }, false);
  const beforePeer = teamCalls.length;
  await reopened.request("team_follow_up", { ...scope, recipientId: "review", peerId: "evidence", replyTo: original.id, text: "请核对这条建议。" });
  const thread = (await settled(reopened)).messages.slice(-5);
  const first = thread.find(message => message.kind === "answer" && message.name === "审查");
  const last = thread.at(-1);
  assert.equal(first.recipient, "证据");
  assert.equal(last.recipient, "审查");
  assert.equal(last.replyTo.id, first.id);
  assert.deepEqual(teamCalls.slice(beforePeer).map(call => call.phase), ["TEAM_FOLLOW_UP", "TEAM_PEER_REPLY"]);

  const { researchPack } = await reopened.request("team_list", { scope: other });
  const installed = await reopened.request("team_install_template", { scope: other, templateId: researchPack.id,
    models: researchPack.roles.map(role => ({ role: role.id, model: role.id === "model-design" ? b : a })) });
  const flow = { scope: other, teamId: installed.team.id, chatId: installed.chat.id };
  const started = Date.now();
  const { turn } = await reopened.request("team_workflow", { ...flow, text: "NaN 训练损失", reviewerId: "independent-review",
    workerIds: ["papers", "model-design"], skills: ["papers/paper-evidence", "model-design/model-design"] });
  const firstEvents = await reopened.request("team_workflow_events", { ...flow, turn, after: 0 });
  assert.equal(firstEvents[0].kind, "started");
  for (const ws of sockets) ws.terminate();
  const waitFor = async (predicate, ms) => {
    const limit = Date.now() + ms;
    while (!predicate() && Date.now() < limit) await delay(20);
    assert.ok(predicate());
  };
  await waitFor(() => Boolean(interruptDesign), longMockMs + 13000);
  const withoutSocketMs = Date.now() - started;
  assert.ok(withoutSocketMs >= longMockMs);
  const selectOther = async () => {
    const client = await connect();
    const seen = client.messages.length;
    client.ws.send(JSON.stringify({ id: String(++sequence), type: "set_project", path: other }));
    await client.wait(message => message.kind === "ready" && message.payload.project === other, "resume project", seen);
    return client;
  };
  const restartBridge = async () => {
    const terminated = once(child, "exit");
    child.kill("SIGKILL");
    assert.equal((await terminated)[1], "SIGKILL");
    interruptDesign();
    interruptDesign = undefined;
    child = startBridge();
    let healthy = false;
    for (let i = 0; i < 100 && !healthy; i++) {
      healthy = await fetch(origin + "/bridge/health").then(result => result.ok).catch(() => false);
      if (!healthy) await delay(40);
    }
    assert.ok(healthy, "replacement Bridge is healthy");
    return selectOther();
  };

  // All clients are still disconnected. Verify the committed step directly, before killing the Bridge.
  const db = new DatabaseSync(join(directory, "bridge", "teams", "workbench.sqlite"), { readOnly: true });
  try {
    const { data } = db.prepare("SELECT data FROM team_workflows WHERE chat=? AND turn=?").get(flow.chatId, turn);
    const persisted = JSON.parse(data);
    assert.equal(persisted.tasks[0].attempts[0].result, "持久证据-68 [1]");
    assert.equal(persisted.tasks[1].attempts[0].result, undefined);
  } finally { db.close(); }
  const recovered = await restartBridge();
  const afterCommit = (await recovered.request("team_history", flow)).workflow;
  assert.equal(afterCommit.status, "interrupted");
  assert.equal(afterCommit.tasks[0].attempts[0].result, "持久证据-68 [1]");
  const events = await recovered.request("team_workflow_events", { ...flow, turn, after: firstEvents.at(-1).seq });
  assert.ok(events.some(event => event.kind === "step_completed" && event.step === "evidence"));
  await recovered.request("team_workflow_control", { ...flow, turn, epoch: afterCommit.epoch, action: "resume" });
  await recovered.request("team_workflow_control", { ...flow, turn, epoch: afterCommit.epoch, action: "cancel" }, false);

  // Kill the second process after the independent mock saw the design call but before delivery.
  await waitFor(() => designCalls === 2 && Boolean(interruptDesign), 13000);
  const resumed = await restartBridge();
  const interrupted = (await resumed.request("team_history", flow)).workflow;
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.resumable, true);
  assert.equal(interrupted.tasks[1].attempts.length, 2);
  assert.ok(interrupted.tasks[1].attempts.every(attempt => !attempt.result && /中断/.test(attempt.issue)));
  await resumed.request("team_workflow_control", { ...flow, turn, epoch: interrupted.epoch, action: "resume" });
  const failed = (await settled(resumed, flow)).workflow;
  assert.equal(failed.status, "failed");
  assert.match(failed.stopReason, /超过 6000/);
  await resumed.request("team_workflow_control", { ...flow, turn, epoch: failed.epoch, action: "retry" });
  const completed = (await settled(resumed, flow)).workflow;
  assert.equal(completed.status, "completed");
  assert.equal(completed.tasks[1].attempts.length, 4);
  assert.match(completed.report, /设计已接续-33/);
  assert.equal(teamCalls.filter(call => call.phase === "TEAM_WORKFLOW_PLAN").length, 1);
  assert.equal(teamCalls.filter(call => call.context.task?.id === "evidence").length, 1);
  const finalEvents = await resumed.request("team_workflow_events", { ...flow, turn, after: 0 });
  for (const kind of ["interrupted", "resumed", "failed", "retry", "finished"]) assert.ok(finalEvents.some(event => event.kind === kind));
  const modelRequestCounts = { plan: teamCalls.filter(call => call.phase === "TEAM_WORKFLOW_PLAN").length,
    evidence: teamCalls.filter(call => call.context.task?.id === "evidence").length, design: designCalls,
    review: teamCalls.filter(call => call.phase === "TEAM_WORKFLOW_REVIEW").length, report: teamCalls.filter(call => call.phase === "TEAM_WORKFLOW_REPORT").length };
  assert.deepEqual(modelRequestCounts, { plan: 1, evidence: 1, design: 4, review: 1, report: 1 });
  assert.equal(finalEvents.filter(event => event.kind === "interrupted").length, 2);
  console.log(JSON.stringify({ workflowDisconnectMs: withoutSocketMs, configuredMockDelayMs: longMockMs, bridgeKills: 2,
    killedAfterCommitBeforeClientSawResult: true, killedDuringAcceptedUncommittedRequest: true, completedModelStepsReplayed: 0,
    modelRequestCounts, peerMessages: 2, activityEvents: finalEvents.length }));

  const elapsedStream = performance.now();
  const alpha = await connect();
  const home = await realpath(project);
  const alphaReady = alpha.messages.length;
  alpha.ws.send(JSON.stringify({ id: String(++sequence), type: "set_project", path: home }));
  await alpha.wait(message => message.kind === "ready" && message.payload.project === home, "stream A project", alphaReady);
  const alphaTeam = await alpha.request("team_save", { scope: home, teamId: null, config: {
    name: "Streaming Alpha", libraryId: null, main: { name: "Alpha 统筹", model: a },
    roles: [{ id: "review", name: "Alpha 审查", profile: "reviewer", model: a },
      { id: "evidence", name: "Alpha 证据", profile: "scout", model: b }],
  } });
  const alphaChat = await alpha.request("team_new_chat", { scope: home, teamId: alphaTeam.id, role: "main" });
  const alphaScope = { scope: home, teamId: alphaTeam.id, chatId: alphaChat.id };
  const alphaRun = await alpha.request("team_follow_up", { ...alphaScope, recipientId: "review", text: "流式 A 验收" });
  const betaRun = await resumed.request("team_follow_up", { ...scope, recipientId: "review", peerId: "evidence",
    replyTo: original.id, text: "流式 B 验收" });
  async function draft(client, key, expectedText) {
    for (let i = 0; i < 100; i++) {
      const state = await client.request("team_dialogue_stream", key);
      if (state?.draft?.text.includes(expectedText)) return state;
      await delay(50);
    }
    assert.fail("Missing draft " + expectedText);
  }
  const [aDraft, bDraft] = await Promise.all([draft(alpha, alphaScope, "A 首段"), draft(resumed, scope, "B 首段")]);
  assert.equal(aDraft.draft.name, "Alpha 审查");
  assert.equal(bDraft.draft.recipient, "证据");
  assert.equal(bDraft.draft.replyTo.name, "你");
  assert.equal(await resumed.request("team_dialogue_stream", { ...scope, turn: bDraft.turn, version: bDraft.version }), null);
  const runningRows = await alpha.request("desktop_run_index", { filter: "running" });
  assert.ok(runningRows.some(item => item.turn === alphaRun.turn && item.view.project === home));
  assert.ok(runningRows.some(item => item.turn === betaRun.turn && item.view.project === other));
  assert.doesNotMatch(JSON.stringify(runningRows), /首段/);
  await alpha.request("team_dialogue_stream", scope, false);

  // Switch the authenticated desktop client to the other project, then reconnect to B while its model is still paused.
  await resumed.request("desktop_open", { view: { project: home, kind: "team", teamId: alphaTeam.id, chatId: alphaChat.id } });
  resumed.ws.terminate();
  const returning = await selectOther();
  const afterReconnect = await draft(returning, scope, "B 首段");
  assert.equal(afterReconnect.draft.id, bDraft.draft.id);
  assert.equal(afterReconnect.version, bDraft.version);
  if (dialogueWaitMs) await delay(dialogueWaitMs);
  liveReplies.get("B/TEAM_FOLLOW_UP").release();
  const second = await draft(returning, scope, "B 接续首段");
  const progressive = (await returning.request("team_history", scope)).messages;
  const finalized = progressive.filter(message => message.turn === betaRun.turn && message.kind === "answer");
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].id, bDraft.draft.id);
  assert.equal(second.draft.replyTo.id, finalized[0].id);
  assert.equal(second.completed, 1);
  assert.match(finalized[0].text, /B 首段 B 尾段/);

  await alpha.request("team_cancel", { ...alphaScope, turn: betaRun.turn }, false);
  await alpha.request("team_cancel", { ...alphaScope, turn: alphaRun.turn });
  const cancelled = await settled(alpha, alphaScope);
  assert.equal(cancelled.dialogue.status, "cancelled");
  const keptA = cancelled.messages.find(message => message.id === aDraft.draft.id);
  assert.equal(keptA.kind, "partial");
  assert.equal(keptA.streamStatus, "cancelled");
  assert.equal(keptA.text, "A 首段");
  await waitFor(() => liveReplies.get("A/TEAM_FOLLOW_UP")?.closed, 5000);
  const old = once(child, "exit");
  child.kill("SIGKILL");
  assert.equal((await old)[1], "SIGKILL");
  child = startBridge();
  for (let tries = 0; tries < 100; tries++) {
    if (await fetch(origin + "/bridge/health").then(res => res.ok).catch(() => false)) break;
    await delay(40);
  }
  const fresh = await selectOther();
  const afterRestart = await fresh.request("team_history", scope);
  assert.equal(afterRestart.active, false);
  assert.equal(afterRestart.dialogue.status, "interrupted");
  assert.equal(afterRestart.dialogue.completed, 1);
  assert.equal(afterRestart.messages.filter(message => message.id === finalized[0].id).length, 1);
  const keptB = afterRestart.messages.find(message => message.id === second.draft.id);
  assert.equal(keptB.kind, "partial");
  assert.equal(keptB.streamStatus, "interrupted");
  assert.equal(keptB.text, "B 接续首段");
  assert.equal(keptB.replyTo.id, finalized[0].id);
  const attentionRows = await fresh.request("desktop_run_index", { filter: "attention" });
  assert.equal(attentionRows.find(item => item.turn === betaRun.turn).status, "interrupted");
  const endedRows = await fresh.request("desktop_run_index", { filter: "finished" });
  assert.equal(endedRows.find(item => item.turn === alphaRun.turn).status, "cancelled");
  assert.equal(liveReplies.size, 3);
  assert.equal(teamCalls.filter(call => call.context.question.startsWith("流式 ")).length, 3);
  const settings = await readFile(join(directory, "pi", "settings.json"), "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error;
    return {};
  });
  assert.notEqual(settings.retry?.enabled, false, "a read-only dialogue changed the saved retry preference");
  liveReplies.get("B/TEAM_PEER_REPLY").release();
  console.log(JSON.stringify({ streamingMs: Math.round(performance.now() - elapsedStream), dialogueWaitMs, liveDrafts: 3, modelCalls: 3,
    sameMessageIdAtFinalize: true, resumedSocketWithoutResend: true, selectedProjectChanged: true, bridgeKilledDuringPeerOutput: true,
    completedRolesPreserved: 1, retainedCancelledOutput: true, retainedInterruptedOutput: true,
    concurrentProjectRows: 2, scopeRejected: true, runCenterFilters: ["running", "attention", "finished"] }));

  const spacesStarted = performance.now();
  const prompt = (client, message, submission = randomUUID()) => client.request("prompt", { message, submission });
  const reconnectWorkspace = async (client, resume, interrupted) => {
    const closed = once(client.ws, "close");
    client.ws.terminate();
    await closed;
    const joined = await connect(resume);
    assert.equal(joined.messages.find(message => message.kind === "ready").payload.interrupted, interrupted);
    return joined;
  };
  const waitForRuns = async predicate => {
    for (let i = 0; i < 50; i++) {
      const runs = JSON.parse(await readFile(join(directory, "bridge", "desktop-ordinary-runs.json"), "utf8"));
      if (predicate(runs)) return runs;
      await delay(20);
    }
    assert.fail("Ordinary run checkpoint did not settle");
  };
  const restartOrdinary = async resume => {
    const previousBridge = once(child, "exit");
    child.kill("SIGKILL");
    assert.equal((await previousBridge)[1], "SIGKILL");
    child = startBridge();
    for (let i = 0; i < 100; i++) {
      if (await fetch(origin + "/bridge/health").then(result => result.ok).catch(() => false)) break;
      await delay(40);
    }
    return connect(resume);
  };
  const interruptOrdinary = async (client, resume, prefix) => {
    const since = client.messages.length;
    await prompt(client, "SPACE-" + prefix);
    await client.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === prefix, "cold restart first chunk", since);
    await waitForRuns(runs => runs.some(item => item.value.text === prefix));
    return restartOrdinary(resume);
  };
  const draftResume = randomUUID();
  let same = await connect(draftResume);
  await same.request("desktop_space", { space: "dialogue", project: home });
  await same.wait(message => message.kind === "ready" && message.payload.project === home, "ordinary project");
  const openBlankDraft = async client => {
    const offset = client.messages.length;
    await client.request("desktop_open", { view: { kind: "draft", project: home } });
    const ready = (await client.wait(message => message.kind === "ready", "new ordinary session", offset)).payload;
    assert.deepEqual(ready.desktopDialogue, { kind: "draft", project: home });
    assert.equal(ready.interrupted, false);
    assert.deepEqual((await client.request("get_messages")).messages, []);
    await client.request("set_model", { provider: b.provider, modelId: b.id });
  };
  await openBlankDraft(same);
  // Neither the initial reply nor a retry can rely on desktop_visit while the client is offline.
  for (const prefix of ["OFFLINE-FIRST", "OFFLINE-RETRY"]) {
    if (prefix === "OFFLINE-RETRY") {
      same = await interruptOrdinary(same, draftResume, "UNFILED");
      assert.equal((await same.request("get_messages")).interrupted?.text, "UNFILED");
      await same.request("set_model", { provider: b.provider, modelId: b.id });
    }
    const session = (await same.request("get_state")).sessionFile.split("/").at(-1);
    await prompt(same, "SPACE-" + prefix);
    await waitForRuns(runs => runs.some(item => item.value.text === prefix));
    const offline = once(same.ws, "close");
    same.ws.terminate();
    await offline;
    splitReplies.get(prefix).release();
    const settledRuns = await waitForRuns(runs => !runs.some(item => item.value.session === session));
    same = await restartOrdinary(draftResume);
    const ready = same.messages.find(message => message.kind === "ready").payload;
    assert.equal(ready.interrupted, false);
    assert.ok(!settledRuns.some(item => item.value.text === "UNFILED"));
    assert.deepEqual(ready.desktopDialogue, { kind: "session", project: home, session });
    const history = await same.request("get_messages");
    assert.equal(history.interrupted, undefined);
    assert.equal(history.messages.length, 2);
    assert.ok(JSON.stringify(history.messages.at(-1).content).includes(prefix + " 尾段"));
    assert.equal(splitAttempts.get(prefix), 1);
    await openBlankDraft(same);
  }
  const firstFile = (await same.request("get_state")).sessionFile;
  same = await interruptOrdinary(same, draftResume, "DIALOGUE-FIRST");
  await assert.rejects(access(firstFile), { code: "ENOENT" });
  assert.equal(same.messages.find(message => message.kind === "ready").payload.interrupted, true);
  const firstHistory = await same.request("get_messages");
  assert.equal(firstHistory.interrupted?.text, "DIALOGUE-FIRST");
  assert.deepEqual(firstHistory.messages, []);
  assert.equal(firstHistory.live, undefined);
  assert.equal((await same.request("get_state")).isStreaming, false);
  for (const target of [other, home]) {
    const offset = same.messages.length;
    await same.request("desktop_space", { space: target === home ? "team" : "dialogue", project: target });
    await same.wait(message => message.kind === "ready" && message.payload.project === target, "switch after first reply", offset);
    if (target === home) assert.deepEqual(await same.request("desktop_space", { space: "dialogue" }), { kind: "draft", project: home });
    assert.equal((await same.request("get_messages")).interrupted?.text, target === home ? "DIALOGUE-FIRST" : undefined);
  }
  // A failed first reply can leave a real session file. Opening another draft must not reopen it on startup.
  same = await reconnectWorkspace(same, draftResume, true);
  await same.request("set_model", { provider: b.provider, modelId: b.id });
  const draftFailure = same.messages.length;
  await prompt(same, "SPACE-DIALOGUE-DRAFT-FAIL");
  await same.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === "DIALOGUE-DRAFT-FAIL", "draft provider failure", draftFailure);
  same = await reconnectWorkspace(same, draftResume, false);
  const duringRetry = await same.request("get_messages");
  assert.equal(duringRetry.live.text, "DIALOGUE-DRAFT-FAIL");
  assert.equal(duringRetry.interrupted, undefined);
  splitReplies.get("draftFail").disconnect();
  await same.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "failed first reply");
  same = await reconnectWorkspace(same, draftResume, true);
  const failedSession = (await same.request("get_state")).sessionFile.split("/").at(-1);
  await same.request("desktop_visit", { view: { kind: "session", project: home, session: failedSession } });
  assert.equal((await same.request("get_messages")).interrupted?.text, "DIALOGUE-DRAFT-FAIL");
  const newDraft = same.messages.length;
  await same.request("desktop_open", { view: { kind: "draft", project: home } });
  await same.wait(message => message.kind === "ready", "fresh draft", newDraft);
  same = await reconnectWorkspace(same, draftResume, false);
  assert.deepEqual((await same.request("get_messages")).messages, []);
  const draftKey = ["dialogue", home, ""];
  await same.request("desktop_draft_put", { key: draftKey, text: "未发送的新草稿" });
  same.ws.terminate();
  const continuity = randomUUID();
  same = await connect(continuity);
  const freshReady = same.messages.find(message => message.kind === "ready").payload;
  assert.deepEqual(freshReady.desktopDialogue, { kind: "draft", project: home });
  assert.equal(freshReady.interrupted, false);
  assert.equal((await same.request("get_messages")).interrupted, undefined);
  assert.equal(await same.request("desktop_draft_get", { key: draftKey }), "未发送的新草稿");
  await same.request("desktop_draft_put", { key: draftKey, text: "" });
  assert.equal(splitAttempts.get("first"), 1);
  await same.request("set_model", { provider: a.provider, modelId: a.id });
  const baselineFrom = same.messages.length;
  await prompt(same, question);
  await same.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "ordinary stored baseline", baselineFrom);
  const baselineNormal = await same.request("get_state");
  const ordinaryView = { kind: "session", project: home, session: baselineNormal.sessionFile.split("/").at(-1) };
  await same.request("desktop_visit", { view: ordinaryView });
  await same.request("set_model", { provider: b.provider, modelId: b.id });
  await same.request("team_follow_up", { ...alphaScope, recipientId: "review", text: "SPACE-TEAM-08" });
  await draft(same, alphaScope, "TEAM-ONLY-08 初段");
  let since = same.messages.length;
  await prompt(same, "SPACE-DIALOGUE-08");
  await same.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === "DIALOGUE-ONLY-08 初段", "normal delta", since);
  const activeNormal = await same.request("get_state");
  assert.equal(activeNormal.model.id, b.id);
  assert.equal(activeNormal.isStreaming, true);
  assert.equal(activeNormal.sessionId, baselineNormal.sessionId);
  await same.request("desktop_open", { view: { kind: "team", project: home, teamId: alphaTeam.id, chatId: alphaChat.id } });
  assert.equal((await same.request("get_state")).sessionId, activeNormal.sessionId);
  assert.equal((await same.request("get_state")).isStreaming, true);
  assert.deepEqual(await same.request("desktop_space", { space: "dialogue" }), ordinaryView);
  await same.request("desktop_space", { space: "dialogue", project: other }, false);
  assert.equal((await same.request("get_state")).sessionId, activeNormal.sessionId);
  const cut = once(same.ws, "close");
  same.ws.terminate();
  await cut;
  same = await connect(continuity);
  const afterCut = await same.request("get_messages");
  assert.equal(afterCut.live.text, "DIALOGUE-ONLY-08 初段");
  assert.doesNotMatch(JSON.stringify(afterCut.messages), /DIALOGUE-ONLY-08 初段/);
  assert.equal(splitReplies.get("normal").closed, false);
  since = same.messages.length;
  await same.request("abort", { sessionId: activeNormal.sessionId });
  await same.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "ordinary abort", since);
  assert.equal((await same.request("team_dialogue_stream", alphaScope)).status, "running");
  assert.equal((await same.request("get_state")).isStreaming, false);
  since = same.messages.length;
  const idempotency = randomUUID();
  await prompt(same, "SPACE-DIALOGUE-DISCONNECT-08", idempotency);
  await same.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === "DIALOGUE-CUT-08", "ordinary live session before socket close", since);
  await same.request("desktop_space", { space: "team" });
  const listener = await connect(continuity, { project: home, sessionId: activeNormal.sessionId });
  assert.equal((await listener.request("get_messages")).live.text, "DIALOGUE-CUT-08");
  const outsider = new WebSocket("ws://" + address + "/ws", { origin });
  await once(outsider, "open");
  const rejectedObserver = once(outsider, "close");
  outsider.send(JSON.stringify({ type: "auth", token, resume: continuity, observe: { project: other, sessionId: activeNormal.sessionId } }));
  assert.equal((await rejectedObserver)[0], 1008);
  await listener.request("abort", {}, false);
  const hardClose = once(same.ws, "close");
  same.ws.terminate();
  await hardClose;
  const back = await connect(continuity);
  const view = (await back.wait(message => message.kind === "ready", "remember both surfaces")).payload;
  assert.equal(view.desktopView.chatId, alphaChat.id);
  assert.deepEqual(view.desktopDialogue, ordinaryView);
  const restoredOrdinary = await back.request("get_state");
  assert.equal(restoredOrdinary.sessionId, activeNormal.sessionId);
  assert.equal(restoredOrdinary.isStreaming, true);
  assert.equal((await back.request("get_messages")).live.text, "DIALOGUE-CUT-08");
  assert.equal(splitReplies.get("disconnectedNormal").closed, false);
  assert.equal((await back.request("team_dialogue_stream", alphaScope)).status, "running");
  assert.deepEqual(await back.request("desktop_space", { space: "dialogue" }), ordinaryView);
  await prompt(back, "SPACE-DIALOGUE-DISCONNECT-08", idempotency);
  const listenerFrom = listener.messages.length;
  since = back.messages.length;
  splitReplies.get("disconnectedNormal").release();
  await listener.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === " 尾段", "observer tail", listenerFrom);
  await back.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "ordinary continued and settled", since);
  assert.equal((await back.request("get_messages")).messages.filter(item => item.role === "assistant" && JSON.stringify(item).includes("DIALOGUE-CUT-08")).length, 1);
  since = back.messages.length;
  await prompt(back, "SPACE-DIALOGUE-RECONNECT-08");
  await back.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === "DIALOGUE-BACK-08", "normal delta after reconnect", since);
  splitReplies.get("reconnected").release();
  splitReplies.get("team").release();
  await back.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "normal final after reconnect", since);
  const normal = (await back.request("get_messages")).messages;
  const teamResult = await settled(back, alphaScope);
  assert.match(JSON.stringify(normal), /DIALOGUE-BACK-08/);
  assert.doesNotMatch(JSON.stringify(normal), /TEAM-ONLY-08/);
  assert.match(teamResult.messages.at(-1).text, /TEAM-ONLY-08 尾段/);
  assert.doesNotMatch(JSON.stringify(teamResult.messages), /DIALOGUE-ONLY-08|DIALOGUE-BACK-08/);
  assert.equal(splitReplies.get("normal").closed, true);
  assert.equal(splitReplies.get("team").model, modelId);
  assert.equal(splitReplies.get("reconnected").model, secondModel);
  since = back.messages.length;
  await prompt(back, "SPACE-DIALOGUE-PROVIDER-09");
  await back.wait(message => message.kind === "event" && message.payload.assistantMessageEvent?.delta === "DIALOGUE-PROVIDER-09", "provider failure first chunk", since);
  splitReplies.get("providerDrop").disconnect();
  await back.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "provider failure settled without replay", since);
  const failedProvider = await back.request("get_messages");
  assert.equal(failedProvider.interrupted?.text, "DIALOGUE-PROVIDER-09");
  assert.ok(failedProvider.messages.some(item => item.role === "assistant" && item.stopReason === "error"));
  const dialogueDraft = ["dialogue", home, ordinaryView.session];
  const teamDraft = ["team", home, alphaTeam.id, alphaChat.id];
  await back.request("desktop_draft_put", { key: dialogueDraft, text: "未发送：普通草稿" });
  await back.request("desktop_draft_put", { key: teamDraft, text: "未发送：团队草稿" });
  const privateChat = await back.request("team_new_chat", { scope: home, teamId: alphaTeam.id, role: "main", private: true });
  const privateKey = ["team", home, alphaTeam.id, privateChat.id];
  const otherPrivate = await back.request("team_new_chat", { scope: home, teamId: alphaTeam.id, role: "main", private: true });
  const legacyKey = ["team", home, alphaTeam.id, otherPrivate.id];
  const privateDraft = { version: 1, text: "标准化参数的处理规范", explicitEvidence: true, keepEvidencePrivate: true, reviewRequired: false };
  await back.request("desktop_draft_put", { key: legacyKey, text: "无范围的旧稿" });
  await back.request("desktop_draft_put", { key: privateKey, text: privateDraft.text, privateDraft });
  await back.request("desktop_draft_put", { key: privateKey, text: "旧客户端不能覆盖" }, false);
  await back.request("desktop_draft_get", { key: privateKey }, false);
  await back.request("desktop_draft_get", { key: teamDraft, privateDraft: true }, false);
  await back.request("desktop_draft_get", { key: ["team", other, alphaTeam.id, privateChat.id], privateDraft: true }, false);
  await back.request("desktop_draft_get", { key: ["dialogue", other, ""] }, false);
  let cold = await interruptOrdinary(back, continuity, "DIALOGUE-COLD-09");
  const coldReady = (await cold.wait(message => message.kind === "ready", "cold interruption")).payload;
  assert.equal(coldReady.interrupted, true);
  assert.deepEqual(coldReady.desktopDialogue, ordinaryView);
  assert.equal((await cold.request("get_state")).isStreaming, false);
  const recoveredNormal = await cold.request("get_messages");
  assert.equal(recoveredNormal.live, undefined);
  assert.equal(recoveredNormal.interrupted?.text, "DIALOGUE-COLD-09");
  since = cold.messages.length;
  await cold.request("desktop_space", { space: "dialogue", project: other });
  await cold.wait(message => message.kind === "ready" && message.payload.project === other, "other project after interruption", since);
  assert.equal((await cold.request("get_messages")).interrupted, undefined);
  since = cold.messages.length;
  assert.deepEqual(await cold.request("desktop_space", { space: "dialogue", project: home }), ordinaryView);
  const returned = await cold.wait(message => message.kind === "ready" && message.payload.project === home, "return to interrupted session", since);
  assert.equal((await cold.request("get_messages")).interrupted?.text, "DIALOGUE-COLD-09");
  assert.equal(returned.payload.interrupted, true);
  assert.equal(await cold.request("desktop_draft_get", { key: dialogueDraft }), "未发送：普通草稿");
  assert.equal(await cold.request("desktop_draft_get", { key: teamDraft }), "未发送：团队草稿");
  await cold.request("desktop_draft_put", { key: teamDraft, text: "" });
  assert.equal(await cold.request("desktop_draft_get", { key: teamDraft }), "");
  assert.equal(await cold.request("desktop_draft_get", { key: dialogueDraft }), "未发送：普通草稿");
  assert.deepEqual(await cold.request("desktop_draft_get", { key: privateKey, privateDraft: true }), privateDraft);
  assert.deepEqual(await cold.request("desktop_draft_get", { key: legacyKey, privateDraft: true }), {
    ...privateDraft, text: "无范围的旧稿", explicitEvidence: false, keepEvidencePrivate: false, reviewRequired: true,
  });
  await cold.request("desktop_draft_put", { key: privateKey, text: "", privateDraft: {
    ...privateDraft, text: "", explicitEvidence: false, keepEvidencePrivate: false,
  } });
  assert.deepEqual(await cold.request("desktop_draft_get", { key: privateKey, privateDraft: true }), {
    ...privateDraft, text: "", explicitEvidence: false, keepEvidencePrivate: false,
  });
  console.log("Scoped private draft survived a cold Bridge restart; legacy read and overwrite guarded");
  await cold.request("set_model", { provider: a.provider, modelId: a.id });
  const callsBeforeRetry = calls.length;
  const retrySubmission = randomUUID();
  since = cold.messages.length;
  await prompt(cold, question, retrySubmission);
  await cold.wait(message => message.kind === "event" && message.payload.type === "agent_settled", "retry completed", since);
  cold = await reconnectWorkspace(cold, continuity, false);
  await prompt(cold, question, retrySubmission);
  assert.equal((await cold.request("get_messages")).interrupted, undefined);
  assert.equal(calls.length, callsBeforeRetry + 1);
  assert.equal(splitReplies.size, 11);
  assert.ok([...splitAttempts.values()].every(count => count === 1));
  const terminalLease = randomUUID();
  const terminalScope = { project: home, lease: terminalLease };
  await cold.request("terminal_open", { ...terminalScope, project: directory, confirmed: true }, false);
  await cold.request("terminal_open", terminalScope, false);
  await cold.request("terminal_input", { ...terminalScope, data: "pwd\r" }, false);
  await cold.request("terminal_open", { ...terminalScope, confirmed: true });
  await cold.request("terminal_input", { ...terminalScope, lease: randomUUID(), data: "pwd\r" }, false);
  const coldSession = await cold.request("get_state");
  const terminalObserver = await connect(continuity, { project: home, sessionId: coldSession.sessionId });
  await terminalObserver.request("terminal_input", { ...terminalScope, data: "pwd\r" }, false);
  await cold.request("terminal_input", { ...terminalScope, data: "printf 'TERMINAL_SCOPE_%s\\n' OK\r" });
  const terminalOutput = client => client.messages.filter(message => message.kind === "event" &&
    message.payload.type === "terminal_output").map(message => Buffer.from(message.payload.data, "base64").toString()).join("");
  await waitFor(() => terminalOutput(cold).includes("TERMINAL_SCOPE_OK"), 4000);
  assert.equal(terminalOutput(terminalObserver), "");
  await cold.request("terminal_close", terminalScope);
  await cold.request("terminal_input", { ...terminalScope, data: "pwd\r" }, false);
  console.log(JSON.stringify({ workspaceIsolationMs: Math.round(performance.now() - spacesStarted), concurrentOnSameProject: true,
    workspaceSwitchPreservedNormalRpc: true, ordinaryCancellationDidNotAffectTeam: true, reconnectRestoredBothViews: true,
    modelsDistinct: true, ordinaryDisconnectDidNotAffectTeam: true, disconnectedNormalNotReplayed: true,
    crossProjectWhileOrdinaryRunningRejected: true, providerCalls: splitReplies.size, firstReplyRecovered: true, textContextsIsolated: true, subscriberTail: true,
    hardDisconnectContinued: true, reconnectedCancel: true, duplicateSubmissionSuppressed: true, mismatchedObserverRejected: true,
    coldRestartMarkedWithoutReplay: true, coldPartialPreserved: true, providerDropNotReplayed: true, draftScopesRestored: true }));
  console.log(JSON.stringify({ manualTerminalScope: true, unregisteredProjectDenied: true, missingConsentDenied: true,
    staleLeaseDenied: true, observerInputDenied: true, observerOutputIsolated: true }));
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  for (const ws of sockets) ws.terminate();
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, "exit");
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 3000);
    await stopped;
    clearTimeout(force);
  }
  for (const server of [provider, evidenceProvider, searchProvider]) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(directory, { recursive: true, force: true });
}

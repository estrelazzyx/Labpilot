import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { askKnowledgeAgent } from "./bot-agent.mjs";
import { createBotService, createBotWebhookServer } from "./bot-service.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { ModelSettingsStore } from "./model-settings.mjs";
import { decodeKnowledgeQuestion } from "../src/agent/knowledge-wire.ts";

const now = 1_800_000_000_000;
const telegram = { id: "tg", platform: "telegram", secret: "local_secret", token: "123:mock-token", channel: "-42", senders: ["8", "9"] };
const slack = { id: "sl", platform: "slack", secret: "mock-slack-secret", token: "xoxb-mock", channel: "C1", teamId: "T1", appId: "A1" };
const telegramHeaders = { "x-telegram-bot-api-secret-token": "local_secret" };
const body = value => Buffer.from(JSON.stringify(value));

function tg(id, text = "beacon", sender = 8, channel = -42, thread = 7, date = now / 1000) {
  return body({ update_id: id, message: { text, chat: { id: channel }, from: { id: sender }, message_id: id, message_thread_id: thread, date } });
}

function sl(id, text = "beacon", channel = "C1", team = "T1") {
  return body({ event_id: id, type: "event_callback", team_id: team, api_app_id: "A1", event: { type: "app_mention", user: "U8", text: "<@UBOT> " + text, channel, ts: "1800000000.000010", thread_ts: "1800000000.000001" } });
}

function signed(raw, timestamp = String(now / 1000)) {
  return {
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": "v0=" + createHmac("sha256", slack.secret).update("v0:" + timestamp + ":").update(raw).digest("hex"),
  };
}

async function directory(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "labpilot-bot-")));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("rejects forged and stale webhooks, isolates sessions, and deduplicates after restart", async t => {
  const storage = await directory(t);
  const routes = [{ ...telegram, project: "/a", libraryId: "library-a" }, { ...slack, project: "/b", libraryId: "library-b" }];
  const asked = [];
  const deliveries = [];
  const errors = [];
  const options = {
    routes, storage, clock: () => now,
    ask: async request => { asked.push(request); return "mock response"; },
    fetcher: async (url, options) => {
      deliveries.push({ url, body: JSON.parse(options.body), auth: options.headers.authorization });
      return Response.json({ ok: true });
    },
    onFailure: error => errors.push(error),
  };
  const service = createBotService(options);
  try {
    assert.equal(service.accept("tg", {}, tg(1)).status, 401);
    assert.equal(service.accept("tg", telegramHeaders, tg(1, "old", 8, -42, 7, now / 1000 - 86401)).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(1, "wrong user", 10)).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(1, "wrong chat", 8, -43)).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(1, "first")).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(1, "duplicate")).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(2, "second")).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(3, "different sender", 9)).status, 200);
    assert.equal(service.accept("tg", telegramHeaders, tg(4, "different topic", 8, -42, 11)).status, 200);
    const message = sl("Ev1", "slack beacon");
    assert.equal(service.accept("sl", signed(message), sl("Ev1", "altered")).status, 401);
    assert.equal(service.accept("sl", signed(message, String(now / 1000 - 301)), message).status, 401);
    const wrongTeam = sl("Ev1", "wrong team", "C1", "T2");
    assert.equal(service.accept("sl", signed(wrongTeam), wrongTeam).status, 200);
    const check = body({ type: "url_verification", challenge: "fixture" });
    assert.deepEqual(service.accept("sl", signed(check), check), { status: 200, body: { challenge: "fixture" } });
    assert.equal(service.accept("sl", signed(message), message).status, 200);
  } finally {
    await service.close();
  }
  assert.equal(asked.length, 5);
  assert.deepEqual(errors, []);
  const sessions = new Map(asked.map(request => [request.question, request.sessionDir]));
  assert.equal(sessions.get("first"), sessions.get("second"));
  assert.equal(new Set(sessions.values()).size, 4);
  assert.deepEqual(asked.find(request => request.question === "slack beacon").libraryId, "library-b");
  const sentTelegram = deliveries.find(delivery => delivery.body?.reply_parameters?.message_id === 1);
  assert.equal(sentTelegram.body.chat_id, "-42");
  assert.equal(sentTelegram.body.message_thread_id, 7);
  const sentSlack = deliveries.find(delivery => delivery.url.includes("slack.com"));
  assert.equal(sentSlack.body.thread_ts, "1800000000.000001");
  assert.equal(sentSlack.auth, "Bearer xoxb-mock");
  const restarted = createBotService(options);
  restarted.accept("tg", telegramHeaders, tg(1));
  await restarted.close();
  assert.equal(asked.length, 5);
});

test("Telegram and Slack dispatch through real Pi RPC with the same local RAG and isolated history", { timeout: 45000 }, async t => {
  const storage = await directory(t);
  const project = join(storage, "project");
  const pi = join(storage, "pi");
  await mkdir(project);
  const knowledge = new KnowledgeStore(storage);
  t.after(() => knowledge.close());
  const libraryId = knowledge.create(project, "Lighthouse").id;
  const otherId = knowledge.create(project, "Windmill").id;
  knowledge.import(project, libraryId, "beacon.txt", "The beacon uses amber batteries.");
  knowledge.import(project, otherId, "windmill.txt", "The windmill uses manual brakes.");

  const modelCalls = [];
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    modelCalls.push(request);
    const delta = { role: "assistant", content: "See [1] and [99]." };
    const response = { id: "local", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta, finish_reason: "stop" }] };
    res.writeHead(200, { "content-type": "text/event-stream" }).end("data: " + JSON.stringify(response) + "\n\ndata: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
  });
  await new ModelSettingsStore(pi).upsert({
    id: "local", name: "Local", api: "openai-completions", apiKey: "mock", authHeader: true,
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    models: [{ id: "mock", name: "Mock", contextWindow: 16384, maxTokens: 1024 }],
  });
  await writeFile(join(project, "AGENTS.md"), "UNSELECTED_PROJECT_FIXTURE");
  await writeFile(join(pi, "APPEND_SYSTEM.md"), "UNSELECTED_GLOBAL_FIXTURE");
  const env = { PATH: process.env.PATH, HOME: storage, TMPDIR: storage, PI_CODING_AGENT_DIR: pi };
  const rpcEntry = fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url));
  const delivered = [];
  const failures = [];
  const service = createBotService({
    routes: [
      { ...telegram, project, libraryId, modelProvider: "local", modelId: "mock" },
      { ...slack, project, libraryId: otherId, modelProvider: "local", modelId: "mock" },
    ],
    storage, clock: () => now, onFailure: id => failures.push(id),
    ask: input => askKnowledgeAgent({ ...input, knowledge, rpcEntry, env }),
    fetcher: async (url, options) => { delivered.push({ url, body: JSON.parse(options.body) }); return Response.json({ ok: true }); },
  });
  const gateway = createBotWebhookServer(service);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const post = (route, headers, body) => fetch("http://127.0.0.1:" + gateway.address().port + "/bots/" + route, { method: "POST", headers, body });
  try {
    assert.equal((await post("tg", {}, tg(11))).status, 401);
    assert.equal((await post("tg", telegramHeaders, tg(11, "beacon first"))).status, 200);
    assert.equal((await post("tg", telegramHeaders, tg(12, "beacon second"))).status, 200);
    const message = sl("Ev2", "windmill");
    assert.equal((await post("sl", signed(message), message)).status, 200);
    const noMatch = sl("Ev3", "unknownzz");
    assert.equal((await post("sl", signed(noMatch), noMatch)).status, 200);
  } finally {
    await new Promise(resolve => gateway.close(resolve));
    await service.close();
  }
  assert.deepEqual(failures, []);
  assert.equal(modelCalls.length, 3);
  assert.ok(modelCalls.every(call => (call.tools?.length ?? 0) === 0));
  assert.doesNotMatch(JSON.stringify(modelCalls), /UNSELECTED_(?:PROJECT|GLOBAL)_FIXTURE/);
  const conversations = modelCalls.map(call => call.messages.filter(msg => msg.role === "user").map(msg => {
    const text = typeof msg.content === "string" ? msg.content : msg.content.find(item => item.type === "text").text;
    return decodeKnowledgeQuestion(text);
  }));
  const second = conversations.find(items => items.at(-1)?.question === "beacon second");
  assert.deepEqual(second?.map(item => item.question), ["beacon first", "beacon second"]);
  assert.ok(second.every(item => item.sources[0].name === "beacon.txt"));
  const other = conversations.find(items => items.at(-1)?.question === "windmill");
  assert.deepEqual(other?.map(item => item.sources[0].name), ["windmill.txt"]);
  assert.equal(delivered.length, 4);
  assert.ok(delivered.some(item => item.body.text === "知识库中没有匹配资料。"));
  assert.ok(delivered.some(item => item.body.text.includes("[1] windmill.txt")));
  assert.ok(delivered.every(item => !item.body.text.includes("[99]")));
});

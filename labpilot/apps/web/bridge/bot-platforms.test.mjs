import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { askKnowledgeAgent } from "./bot-agent.mjs";
import { createBotService, createBotWebhookServer } from "./bot-service.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
import { ModelSettingsStore } from "./model-settings.mjs";

const now = 1_800_000_000_000;
const seconds = String(now / 1000);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const discord = {
  id: "discord-test", platform: "discord", appId: "111", guildId: "222", channel: "333", senders: ["444", "445"],
  publicKey: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
  project: "/discord-project", libraryId: "discord-library",
};
const feishu = {
  id: "feishu-test", platform: "feishu", appId: "cli_fixture", tenantKey: "tenant_fixture", channel: "oc_fixture",
  botOpenId: "ou_bot", senders: ["ou_alice"], secret: "local-feishu-encryption", verificationToken: "local-verification",
  token: "local-feishu-app-secret", project: "/feishu-project", libraryId: "feishu-library",
};
const wecom = {
  id: "wecom-test", platform: "wecom", corpId: "wwfixture", agentId: "1000002", channel: "1000002",
  senders: ["alice", "bob"], secret: "LocalCallbackToken", token: "local-corp-secret",
  encodingAESKey: Buffer.alloc(32, 5).toString("base64").slice(0, -1), project: "/wecom-project", libraryId: "wecom-library",
};

function discordMessage(id, overrides = {}) {
  return {
    type: 2, id, application_id: discord.appId, guild_id: discord.guildId, channel_id: discord.channel,
    member: { user: { id: "444" } }, token: "local-interaction-" + id,
    data: { type: 1, name: "labpilot", options: [{ name: "question", type: 3, value: "beacon discord" }] },
    ...overrides,
  };
}

function discordRequest(value, timestamp = seconds) {
  const body = JSON.stringify(value);
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
  return { body, headers: { "x-signature-timestamp": timestamp, "x-signature-ed25519": signature } };
}

function feishuMessage(id, { eventId = "event-1", rootId = "om_root", user = "ou_alice", chat = feishu.channel, tenant = feishu.tenantKey,
  chatType = "group", mentioned = feishu.botOpenId, created = now, text = "beacon feishu" } = {}) {
  return {
    schema: "2.0",
    header: { event_id: eventId, event_type: "im.message.receive_v1", token: feishu.verificationToken, app_id: feishu.appId, tenant_key: tenant },
    event: {
      sender: { sender_type: "user", sender_id: { open_id: user }, tenant_key: tenant },
      message: { message_id: id, root_id: rootId, chat_id: chat, chat_type: chatType, message_type: "text", create_time: String(created),
        content: JSON.stringify({ text: chatType === "group" ? "@_user_1 " + text : text }),
        mentions: [{ key: "@_user_1", id: { open_id: mentioned } }],
      },
    },
  };
}

function feishuRequest(value, timestamp = seconds) {
  const iv = Buffer.alloc(16, 7);
  const nonce = "fnonce";
  const cipher = createCipheriv("aes-256-cbc", createHash("sha256").update(feishu.secret).digest(), iv);
  const encrypt = Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final()]).toString("base64");
  const body = JSON.stringify({ encrypt });
  const signature = createHash("sha256").update(timestamp + nonce + feishu.secret + body).digest("hex");
  return { body, headers: { "x-lark-request-timestamp": timestamp, "x-lark-request-nonce": nonce, "x-lark-signature": signature } };
}

function wecomMessage(id, { user = "alice", agent = wecom.agentId, extra = "", made = seconds } = {}) {
  return "<xml><ToUserName><![CDATA[" + wecom.corpId + "]]></ToUserName><FromUserName><![CDATA[" + user
    + "]]></FromUserName><CreateTime>" + made + "</CreateTime><MsgType><![CDATA[text]]></MsgType>"
    + "<Content><![CDATA[beacon wecom & <text>]]></Content><MsgId>" + id + "</MsgId><AgentID>" + agent + "</AgentID>" + extra + "</xml>";
}

function wecomRequest(text, { timestamp = seconds, corp = wecom.corpId, handshake = false, invalidPadding = false } = {}) {
  const message = Buffer.from(text);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);
  const data = Buffer.concat([Buffer.alloc(16, 11), length, message, Buffer.from(corp)]);
  const padding = 32 - data.length % 32;
  const key = Buffer.from(wecom.encodingAESKey + "=", "base64");
  const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const encoded = Buffer.concat([data, Buffer.alloc(padding, padding)]);
  if (invalidPadding) encoded[encoded.length - 1] = 0;
  const encrypt = Buffer.concat([cipher.update(encoded), cipher.final()]).toString("base64");
  const nonce = "wnonce";
  const sig = createHash("sha1").update([wecom.secret, timestamp, nonce, encrypt].sort().join("")).digest("hex");
  const query = new URLSearchParams({ msg_signature: sig, timestamp, nonce, ...(handshake ? { echostr: encrypt } : {}) });
  return {
    query: "?" + query,
    ...(handshake ? { method: "GET" } : { body: "<xml><Encrypt><![CDATA[" + encrypt + "]]></Encrypt><ToUserName><![CDATA[outer]]></ToUserName></xml>" }),
  };
}

async function temporary(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "labpilot-platforms-")));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function startGateway(service) {
  const server = createBotWebhookServer(service);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    async send(route, { method = "POST", query = "", ...request }) {
      return fetch("http://127.0.0.1:" + server.address().port + "/bots/" + route.id + query, { method, ...request });
    },
    async close() {
      await new Promise(resolve => server.close(resolve));
      await service.close();
    },
  };
}

test("authenticates Discord and Feishu handshakes and encrypted WeCom URL verification", async t => {
  const storage = await temporary(t);
  let calls = 0;
  const service = createBotService({
    storage, routes: [discord, feishu, wecom], clock: () => now,
    ask: async () => { calls++; return "unexpected"; },
    fetcher: () => { calls++; return Response.json({}); },
  });
  const gateway = await startGateway(service);
  try {
    const ping = discordRequest({ type: 1 });
    assert.deepEqual(await (await gateway.send(discord, ping)).json(), { type: 1 });
    assert.equal((await gateway.send(discord, { ...ping, body: ping.body + " " })).status, 401);
    assert.equal((await gateway.send(discord, discordRequest({ type: 1 }, String(now / 1000 - 301)))).status, 401);
    assert.equal((await gateway.send(discord, { method: "GET" })).status, 404);

    const challenge = { type: "url_verification", token: feishu.verificationToken, challenge: "feishu-challenge" };
    assert.deepEqual(await (await gateway.send(feishu, { body: feishuRequest(challenge).body })).json(), { challenge: "feishu-challenge" });
    assert.equal((await gateway.send(feishu, feishuRequest({ ...challenge, token: "wrong" }))).status, 401);
    assert.equal((await gateway.send(feishu, { body: JSON.stringify(challenge) })).status, 401);
    assert.equal((await gateway.send(feishu, { body: feishuRequest(feishuMessage("om_1")).body })).status, 401);

    const echo = wecomRequest("wecom-écho", { handshake: true });
    const verified = await gateway.send(wecom, echo);
    assert.match(verified.headers.get("content-type"), /^text\/plain/);
    assert.equal(await verified.text(), "wecom-écho");
    assert.equal((await gateway.send(wecom, { ...echo, query: echo.query + "&timestamp=" + seconds })).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest("wrong", { handshake: true, corp: "wwother" }))).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest("wrong", { handshake: true, invalidPadding: true }))).status, 401);
  } finally {
    await gateway.close();
  }
  assert.equal(calls, 0);
});

test("rejects invalid senders, tenants and callbacks, and keeps valid deliveries isolated and idempotent", async t => {
  const storage = await temporary(t);
  const jobs = [];
  const deliveries = [];
  const errors = [];
  const options = {
    storage, routes: [discord, feishu, wecom], clock: () => now, onFailure: id => errors.push(id),
    ask: async input => { jobs.push(input); return "mock response [1]"; },
    fetcher: async (url, init) => {
      const request = { url: String(url), method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) };
      deliveries.push(request);
      if (request.url.includes("accounts.feishu.cn")) return Response.json({ code: 0, access_token: "feishu-test-token", expires_in: 7200 });
      if (request.url.includes("/gettoken")) return Response.json({ errcode: 0, access_token: "wecom-test-token", expires_in: 7200 });
      return Response.json({ code: 0, errcode: 0 });
    },
  };
  const gateway = await startGateway(createBotService(options));
  try {
    const forbidden = await gateway.send(discord, discordRequest(discordMessage("1", { guild_id: "999" })));
    assert.equal((await forbidden.json()).data.flags, 64);
    assert.equal((await (await gateway.send(discord, discordRequest(discordMessage("1", { channel_id: "999" })))).json()).type, 4);
    assert.equal((await (await gateway.send(discord, discordRequest(discordMessage("1", { member: { user: { id: "999" } } })))).json()).type, 4);
    assert.equal((await gateway.send(discord, discordRequest(discordMessage("1", { application_id: "999" })))).status, 401);
    const request = discordRequest(discordMessage("1"));
    assert.deepEqual(await (await gateway.send(discord, request)).json(), { type: 5, data: { flags: 64 } });
    assert.equal((await (await gateway.send(discord, request)).json()).type, 5);
    await gateway.send(discord, discordRequest(discordMessage("2", { member: { user: { id: "445" } } })));

    const valid = feishuRequest(feishuMessage("om_1"));
    assert.equal((await gateway.send(feishu, { ...valid, body: valid.body + " " })).status, 401);
    assert.equal((await gateway.send(feishu, feishuRequest(feishuMessage("om_1"), String(now / 1000 - 301)))).status, 401);
    assert.equal((await gateway.send(feishu, feishuRequest(feishuMessage("om_1", { tenant: "bad_tenant" })))).status, 401);
    assert.deepEqual(await (await gateway.send(feishu, feishuRequest(feishuMessage("om_1", { chat: "oc_other" })))).json(), {});
    assert.deepEqual(await (await gateway.send(feishu, feishuRequest(feishuMessage("om_1", { user: "ou_other" })))).json(), {});
    assert.deepEqual(await (await gateway.send(feishu, feishuRequest(feishuMessage("om_1", { mentioned: "ou_other" })))).json(), {});
    assert.deepEqual(await (await gateway.send(feishu, valid)).json(), {});
    await gateway.send(feishu, feishuRequest(feishuMessage("om_1", { eventId: "retry-event-id" })));
    await gateway.send(feishu, feishuRequest(feishuMessage("om_2", { rootId: "om_other", chatType: "p2p" })));

    const work = wecomRequest(wecomMessage("1"));
    assert.equal((await gateway.send(wecom, { ...work, query: work.query.replace(/msg_signature=[^&]+/, "msg_signature=bad") })).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest(wecomMessage("1"), { timestamp: String(now / 1000 - 301) }))).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest(wecomMessage("1", { agent: "999" })))).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest(wecomMessage("1"), { corp: "wwother" }))).status, 401);
    assert.equal((await gateway.send(wecom, wecomRequest(wecomMessage("1", { extra: "<MsgId>2</MsgId>" })))).status, 401);
    assert.equal(await (await gateway.send(wecom, wecomRequest(wecomMessage("1", { user: "unknown" })))).text(), "success");
    assert.equal(await (await gateway.send(wecom, wecomRequest(wecomMessage("1", { extra: "<ChatId>group</ChatId>" })))).text(), "success");
    assert.equal(await (await gateway.send(wecom, work)).text(), "success");
    await gateway.send(wecom, work);
    await gateway.send(wecom, wecomRequest(wecomMessage("2", { user: "bob" })));
  } finally {
    await gateway.close();
  }
  assert.deepEqual(errors, []);
  assert.equal(jobs.length, 6);
  assert.equal(new Set(jobs.map(job => job.sessionDir)).size, 6);
  for (const config of options.routes) {
    assert.equal(jobs.filter(job => job.project === config.project && job.libraryId === config.libraryId).length, 2);
  }

  const edits = deliveries.filter(request => request.method === "PATCH");
  assert.equal(edits.length, 2);
  assert.ok(edits.some(request => request.url.endsWith("/local-interaction-1/messages/@original")));
  assert.ok(edits.every(request => request.headers["user-agent"].startsWith("DiscordBot ") && !request.headers.authorization));
  assert.deepEqual(edits[0].body.allowed_mentions, { parse: [] });
  assert.equal(deliveries.filter(request => request.url.includes("accounts.feishu.cn")).length, 1);
  const feishuGroupReply = deliveries.find(request => request.url.endsWith("/om_1/reply"));
  const feishuPrivateReply = deliveries.find(request => request.url.endsWith("/om_2/reply"));
  assert.deepEqual(JSON.parse(feishuGroupReply.body.content), { text: "mock response [1]" });
  assert.equal(feishuGroupReply.body.reply_in_thread, true);
  assert.equal(feishuPrivateReply.body.reply_in_thread, false);
  assert.equal(feishuGroupReply.headers.authorization, "Bearer feishu-test-token");
  assert.equal(deliveries.filter(request => request.url.includes("/gettoken")).length, 1);
  const wecomReplies = deliveries.filter(request => request.url.includes("/message/send"));
  assert.deepEqual(wecomReplies.map(request => request.body.touser).sort(), ["alice", "bob"]);
  assert.ok(wecomReplies.every(request => request.body.agentid === 1000002 && request.url.includes("access_token=wecom-test-token")));

  const restarted = await startGateway(createBotService(options));
  try {
    await restarted.send(discord, discordRequest(discordMessage("1")));
    await restarted.send(feishu, feishuRequest(feishuMessage("om_1", { eventId: "later-retry" })));
    await restarted.send(wecom, wecomRequest(wecomMessage("1")));
  } finally {
    await restarted.close();
  }
  assert.equal(jobs.length, 6);
});

test("Discord uses its deferred response to report an overlong queue without starting another agent", async t => {
  const storage = await temporary(t);
  const firstStarted = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  let time = now;
  let calls = 0;
  const edits = new Map();
  const gateway = await startGateway(createBotService({
    storage, routes: [discord], clock: () => time,
    ask: async () => {
      calls++;
      firstStarted.resolve();
      await releaseFirst.promise;
      return "ready";
    },
    fetcher: async (url, init) => { edits.set(String(url), JSON.parse(init.body).content); return Response.json({}); },
  }));
  try {
    const first = await gateway.send(discord, discordRequest(discordMessage("41")));
    assert.equal((await first.json()).type, 5);
    const second = await gateway.send(discord, discordRequest(discordMessage("42")));
    assert.equal((await second.json()).type, 5);
    await firstStarted.promise;
    time += 13 * 60 * 1000;
  } finally {
    releaseFirst.resolve();
    await gateway.close();
  }
  assert.equal(calls, 1);
  assert.equal(edits.get("https://discord.com/api/v10/webhooks/111/local-interaction-41/messages/@original"), "ready");
  assert.match(edits.get("https://discord.com/api/v10/webhooks/111/local-interaction-42/messages/@original"), /排队超时/);
});

test("standalone gateway loads the three platform bindings from config and environment", { timeout: 12000 }, async t => {
  const storage = await temporary(t);
  const project = join(storage, "project");
  await mkdir(project);
  const knowledge = new KnowledgeStore(storage);
  const libraryId = knowledge.create(project, "Fixture").id;
  knowledge.close();
  const common = { project, libraryId, modelProvider: "mock", modelId: "mock" };
  const config = join(storage, "bots.json");
  await writeFile(config, JSON.stringify([
    { ...common, platform: "discord", id: discord.id, appId: discord.appId, guildId: discord.guildId,
      channel: discord.channel, publicKey: discord.publicKey },
    { ...common, platform: "feishu", id: feishu.id, appId: feishu.appId, tenantKey: feishu.tenantKey, channel: feishu.channel,
      secretEnv: "BOT_TEST_FEISHU_KEY", tokenEnv: "BOT_TEST_FEISHU_SECRET", verificationTokenEnv: "BOT_TEST_FEISHU_VERIFY" },
    { ...common, platform: "wecom", id: wecom.id, corpId: wecom.corpId, agentId: wecom.agentId, channel: wecom.channel,
      senders: wecom.senders, secretEnv: "BOT_TEST_WECOM_TOKEN", tokenEnv: "BOT_TEST_WECOM_SECRET", encodingAESKeyEnv: "BOT_TEST_WECOM_KEY" },
  ]));
  const child = spawn(process.execPath, [fileURLToPath(new URL("./bot-server.mjs", import.meta.url))], {
    env: {
      PATH: process.env.PATH, HOME: storage, TMPDIR: storage, LABPILOT_AGENT_DATA: storage, PI_PROJECT_ROOTS: project,
      LABPILOT_BOT_CONFIG: config, LABPILOT_BOT_PORT: "0",
      BOT_TEST_FEISHU_KEY: feishu.secret, BOT_TEST_FEISHU_SECRET: feishu.token, BOT_TEST_FEISHU_VERIFY: feishu.verificationToken,
      BOT_TEST_WECOM_TOKEN: wecom.secret, BOT_TEST_WECOM_SECRET: wecom.token, BOT_TEST_WECOM_KEY: wecom.encodingAESKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stopped = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  try {
    const [startup] = await once(lines, "line", { signal: AbortSignal.timeout(6000) });
    const address = startup.match(/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(address);
    const send = (route, { query = "", ...request }) => fetch("http://" + address + "/bots/" + route.id + query, request);
    const current = String(Math.floor(Date.now() / 1000));
    assert.deepEqual(await (await send(discord, { method: "POST", ...discordRequest({ type: 1 }, current) })).json(), { type: 1 });
    const challenge = { type: "url_verification", challenge: "from-child", token: feishu.verificationToken };
    assert.deepEqual(await (await send(feishu, { method: "POST", ...feishuRequest(challenge, current) })).json(), { challenge: "from-child" });
    assert.equal(await (await send(wecom, wecomRequest("from-child", { handshake: true, timestamp: current }))).text(), "from-child");
  } finally {
    lines.close();
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 1500);
    await stopped;
    clearTimeout(force);
  }
});

test("new platforms acknowledge before model completion and share the read-only RAG agent", { timeout: 45000 }, async t => {
  const storage = await temporary(t);
  const knowledge = new KnowledgeStore(storage);
  t.after(() => knowledge.close());
  const routes = [];
  for (const config of [discord, feishu, wecom]) {
    const project = join(storage, config.platform);
    await mkdir(project);
    const libraryId = knowledge.create(project, "Fixture").id;
    knowledge.import(project, libraryId, config.platform + ".txt", "The beacon is from " + config.platform + ".");
    routes.push({ ...config, project, libraryId, modelProvider: "local", modelId: "mock" });
  }
  const modelCalls = [];
  const allowResponse = Promise.withResolvers();
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    modelCalls.push(JSON.parse(raw));
    await allowResponse.promise;
    const result = { id: "local", object: "chat.completion.chunk", created: 1, model: "mock",
      choices: [{ index: 0, delta: { role: "assistant", content: "Answer [1] [99]." }, finish_reason: "stop" }] };
    res.writeHead(200, { "content-type": "text/event-stream" }).end("data: " + JSON.stringify(result) + "\n\ndata: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
  });
  const pi = join(storage, "pi");
  await new ModelSettingsStore(pi).upsert({
    id: "local", name: "Local", api: "openai-completions", apiKey: "mock", authHeader: true,
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1", models: [{ id: "mock", name: "Mock", contextWindow: 16384, maxTokens: 1024 }],
  });
  const env = { PATH: process.env.PATH, HOME: storage, TMPDIR: storage, PI_CODING_AGENT_DIR: pi };
  const rpcEntry = fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url));
  const failures = [];
  const replies = [];
  const gateway = await startGateway(createBotService({
    storage, routes, clock: () => now, onFailure: value => failures.push(value),
    ask: input => askKnowledgeAgent({ ...input, knowledge, rpcEntry, env }),
    fetcher: async (url, init) => {
      if (String(url).includes("accounts.feishu.cn")) return Response.json({ code: 0, access_token: "feishu-mock", expires_in: 7200 });
      if (String(url).includes("/gettoken")) return Response.json({ errcode: 0, access_token: "wecom-mock", expires_in: 7200 });
      replies.push({ url: String(url), body: JSON.parse(init.body) });
      return Response.json({ code: 0, errcode: 0 });
    },
  }));
  try {
    const [a, b, c] = await Promise.all([
      gateway.send(discord, discordRequest(discordMessage("101"))),
      gateway.send(feishu, feishuRequest(feishuMessage("om_model"))),
      gateway.send(wecom, wecomRequest(wecomMessage("101"))),
    ]);
    assert.deepEqual(await a.json(), { type: 5, data: { flags: 64 } });
    assert.deepEqual(await b.json(), {});
    assert.equal(await c.text(), "success");
    assert.equal(replies.length, 0);
  } finally {
    allowResponse.resolve();
    await gateway.close();
  }
  assert.deepEqual(failures, []);
  assert.equal(modelCalls.length, 3);
  for (const { platform } of routes) {
    const matchingCalls = modelCalls.filter(call => JSON.stringify(call).includes(platform + ".txt"));
    assert.equal(matchingCalls.length, 1);
    assert.equal(matchingCalls[0].tools?.length ?? 0, 0);
    const text = JSON.stringify(matchingCalls[0]);
    for (const other of routes.filter(route => route.platform !== platform)) assert.ok(!text.includes(other.platform + ".txt"));
    assert.ok(replies.some(reply => JSON.stringify(reply.body).includes("[1] " + platform + ".txt")));
  }
  assert.ok(replies.every(reply => !JSON.stringify(reply.body).includes("[99]")));
});

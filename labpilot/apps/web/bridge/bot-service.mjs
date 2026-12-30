import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { botAdapters } from "./bot-adapters.mjs";
import { textId } from "./bot-platform-http.mjs";

const maxQueued = 32;
const maxActive = 4;
const key = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function createBotService({ routes, storage, ask, adapters = botAdapters, fetcher = fetch, clock = Date.now, onFailure = () => {} }) {
  const integrations = new Map();
  const bindings = new Set();
  for (const config of routes) {
    const adapter = adapters.get(config.platform);
    const binding = key([config.platform, ...(adapter?.bindingKey?.(config) ?? [config.secret, config.channel])]);
    if (!adapter || typeof config.id !== "string" || !/^[\w-]{1,64}$/.test(config.id)
      || typeof config.channel !== "string" || !config.channel.length
      || typeof config.project !== "string" || typeof config.libraryId !== "string"
      || (config.senders !== undefined && (!Array.isArray(config.senders) || !config.senders.length || !config.senders.every(textId)))
      || !adapter.validateConfig(config) || integrations.has(config.id) || bindings.has(binding)) throw new Error("Invalid or ambiguous bot integration configuration.");
    integrations.set(config.id, { config: { ...config }, adapter });
    bindings.add(binding);
  }

  const directory = join(storage, "bot");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "inbox.sqlite");
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`
    PRAGMA busy_timeout = 250;
    CREATE TABLE IF NOT EXISTS deliveries (
      event TEXT PRIMARY KEY, accepted_at INTEGER NOT NULL
    );
  `);
  const processed = db.prepare("SELECT 1 FROM deliveries WHERE event = ?");
  const claim = db.prepare("INSERT OR IGNORE INTO deliveries VALUES (?, ?)");
  const expire = db.prepare("DELETE FROM deliveries WHERE accepted_at < ?");
  const pending = new Set();
  const queues = new Map();
  const slots = [];
  let active = 0;

  function accept(id, headers, rawBody, request = {}) {
    const integration = integrations.get(id);
    if (!integration) return { status: 404 };
    const { adapter, config } = integration;
    const { method = "POST", query = new URLSearchParams() } = request;
    if (method !== "POST" && !(method === "GET" && adapter.acceptsGet)) return { status: 404 };
    if (query.size && !adapter.acceptsGet) return { status: 404 };
    if (rawBody.length > 64 * 1024) return { status: 413 };
    const now = clock();
    let payload;
    let deadline;
    if (adapter.decode) {
      const decoded = adapter.decode({ method, query, headers, rawBody }, config, now);
      if (!decoded) return { status: 401 };
      if (decoded.response) return decoded.response;
      ({ payload, deadline } = decoded);
    } else {
      if (!adapter.verify(headers, rawBody, config.secret, now)) return { status: 401 };
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return { status: 400 };
      }
      const challenge = adapter.challenge?.(payload);
      if (challenge) return { status: 200, body: challenge };
    }
    const acknowledge = adapter.acknowledge?.() ?? { status: 200 };
    const message = adapter.normalize(payload, config, now);
    const question = message?.text.trim();
    if (!message || config.channel !== message.channel || !question || question.length > 2000
      || (config.senders && !config.senders.includes(message.sender))) return adapter.reject?.(payload, "scope") ?? acknowledge;
    const event = key([config.platform, config.id, message.event]);
    if (processed.get(event)) return acknowledge;
    if (pending.size >= maxQueued) return adapter.reject?.(payload, "busy") ?? { status: 503 };
    expire.run(now - 7 * 24 * 60 * 60 * 1000);
    if (!claim.run(event, now).changes) return acknowledge;
    const conversation = key([config.platform, config.id, message.channel, message.thread, message.sender, config.project, config.libraryId]);
    const task = (queues.get(conversation) ?? Promise.resolve()).then(async () => {
      if (active < maxActive) active++;
      else await new Promise(resolve => slots.push(resolve));
      try {
        if (deadline && clock() >= deadline) throw new Error("Interaction expired.");
        let answer;
        if (deadline && deadline - clock() < 105000) {
          answer = "LabPilot 排队超时，请重新提交。";
        } else {
          try {
            answer = await ask({
              project: config.project, libraryId: config.libraryId, question,
              modelProvider: config.modelProvider, modelId: config.modelId,
              sessionDir: join(directory, "sessions", conversation),
            });
          } catch (error) {
            if (!deadline) throw error;
            onFailure(config.id);
            answer = "LabPilot 暂时无法完成回答，请稍后重试。";
          }
        }
        if (deadline && clock() >= deadline) throw new Error("Interaction expired.");
        await adapter.deliver(fetcher, config, message, answer);
      } catch {
        onFailure(config.id);
      } finally {
        const next = slots.shift();
        if (next) next();
        else active--;
      }
    }).finally(() => {
      pending.delete(task);
      if (queues.get(conversation) === task) queues.delete(conversation);
    });
    queues.set(conversation, task);
    pending.add(task);
    return acknowledge;
  }

  return {
    accept,
    async close() {
      await Promise.allSettled(pending);
      db.close();
    },
  };
}

export function createBotWebhookServer(service) {
  const server = createServer(async (req, res) => {
    const match = /^\/bots\/([\w-]{1,64})(?:\?([^#]*))?$/.exec(req.url ?? "");
    if (!match || !["GET", "POST"].includes(req.method)) { res.writeHead(404).end(); return; }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 64 * 1024) { res.writeHead(413, { connection: "close" }).end(); return; }
        chunks.push(chunk);
      }
      const result = service.accept(match[1], req.headers, Buffer.concat(chunks, size), {
        method: req.method, query: new URLSearchParams(match[2]),
      });
      if (typeof result.body === "string") {
        res.writeHead(result.status, { "content-type": "text/plain; charset=utf-8" }).end(result.body);
      } else if (result.body !== undefined) {
        res.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.body));
      } else {
        res.writeHead(result.status).end();
      }
    } catch {
      res.writeHead(500).end();
    }
  });
  server.requestTimeout = 10000;
  return server;
}

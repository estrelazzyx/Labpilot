import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { handoffWorkflowRoles } from "./team-workflow.mjs";
import { cleanWorkText } from "./project-work.mjs";
import { fetchCompanionAsset, companionAssets } from "./companion-static.mjs";

const pairWindow = 5 * 60_000;
const sessionWindow = 8 * 60 * 60_000;
const confirmationWindow = 60_000;
const maxDevices = 4;
const pairAttempts = 8;
const apiRequests = 45;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const secret = () => randomBytes(24).toString("base64url");
const digest = value => createHash("sha256").update(value).digest("hex");
const secretPattern = /^[A-Za-z0-9_-]{32}$/;
const hasKeys = (value, ...keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const cookieKey = grant => grant.mode === "loopback" ? "labpilot_companion" : "__Host-labpilot_companion";
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const tailscaleHost = /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/;

class CompanionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new CompanionError(status, message); };
const forbidden = "此请求不属于当前配对范围。";
const unavailable = "任务或配置已变更，请回电脑核对。";

function checkedOrigin(input, port, requested, privateConfirmed) {
  try {
    const url = new URL(input);
    if (url.origin !== input) throw new Error();
    const mode = requested ?? (input === "http://127.0.0.1:" + port ? "loopback" : "tailscale");
    if (mode === "loopback" && input === "http://127.0.0.1:" + port) return { origin: url, mode };
    if (url.protocol !== "https:") throw new Error();
    if (mode === "tailscale" && !url.port && tailscaleHost.test(url.hostname)) return { origin: url, mode };
    const labels = url.hostname.split(".");
    if (mode === "private_https" && privateConfirmed === true && labels.length >= 2 &&
        labels.every(label => dnsLabel.test(label)) && /[a-z]/.test(labels.at(-1)) &&
        !["localhost", "localdomain"].includes(labels.at(-1))) return { origin: url, mode };
  } catch { /* Invalid input is handled below. */ }
  throw new Error("请输入与连接方式匹配的完整地址。自有私网需要已授权的 HTTPS 主机名，并确认仅私网可达。");
}

function withinQuota(record, limit, now) {
  if (!record.rate || now - record.rate.started >= 60_000) record.rate = { started: now, count: 0 };
  if (record.rate.count >= limit) return false;
  record.rate.count++;
  return true;
}

async function readRequest(req) {
  if (req.headers["content-type"] !== "application/json") fail(415, "需要 JSON 请求。");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) fail(413, "请求过长。");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)); }
  catch { fail(400, "请求格式无效。"); }
}

function writeJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export class Companion {
  constructor({ getService, getModels, allowedProject, hostPort = 8799, uiPort = 8789, now = Date.now }) {
    this.getService = getService;
    this.getModels = getModels;
    this.allowedProject = allowedProject;
    this.hostPort = hostPort;
    this.uiPort = uiPort;
    this.now = now;
    this.grantVersion = 0;
    this.http = createServer({ requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 4096, connectionsCheckingInterval: 1000 },
      (req, res) => { void this.handle(req, res); });
  }

  devices(grant) {
    return [...grant.devices.values()].map(({ id, alias, pairedAt, lastSeen, expires }) => ({
      id, alias, pairedAt, lastSeen, expires, state: expires > this.now() ? "active" : "expired",
    }));
  }

  view(project, teamId, chatId, grant) {
    const audit = this.getService().store.companionAudit.list(project, teamId, chatId, this.now());
    if (!grant) return { active: false, occupied: !!this.grant, devices: [], audit };
    return { active: true, origin: grant.origin.origin, mode: grant.mode, pairExpiry: grant.pair?.expires,
      paired: this.devices(grant).some(device => device.state === "active"), devices: this.devices(grant), audit };
  }

  issueCode(grant, alias) {
    if (this.devices(grant).filter(device => device.state === "active").length >= maxDevices) {
      throw new Error("最多配对四台手机，请先撤销一台。");
    }
    // Retain a bounded list of expired sessions in memory for desktop inspection.
    for (const [key, device] of grant.devices) if (device.expires <= this.now() && grant.devices.size >= 8) grant.devices.delete(key);
    const label = alias === undefined || alias === "" ? "手机 " + (++grant.sequence) : cleanWorkText(alias, 20);
    if (!/^\p{L}[\p{L}\p{N} _-]{0,19}$/u.test(label)) throw new Error("请用 1–20 个汉字、英文字母或数字取设备别名，首字符用文字。");
    const code = secret();
    grant.pair = { digest: digest(code), alias: label, expires: this.now() + pairWindow };
    return { ...this.view(grant.project, grant.teamId, grant.chatId, grant), code, pairAlias: label };
  }

  async desktop(project, command) {
    if (!this.allowedProject(project) || command.scope !== project) throw new Error(forbidden);
    const { type, teamId, chatId } = command;
    const keys = ["type", "id", "scope", "teamId", "chatId"];
    if (type === "desktop_companion_enable") keys.push("templateId", "revision", "origin", "alias", "mode", "privateConfirmed");
    if (type === "desktop_companion_pair_code") keys.push("alias");
    if (type === "desktop_companion_revoke_device") keys.push("deviceId");
    if (!teamId || !chatId || Object.keys(command).some(key => !keys.includes(key))) throw new Error(forbidden);
    const chatAccess = this.getService().store.chat(project, teamId, chatId);
    if (type === "desktop_companion_diagnostic" && !chatAccess.private && chatAccess.role === "main") {
      return { staticReady: await this.checkStatic(), listenerReady: this.http.listening };
    }
    if (chatAccess.private || chatAccess.role !== "main") throw new Error(forbidden);
    const active = this.grant;
    const mine = active?.project === project && active.chatId === chatId && active.teamId === teamId;
    if (type === "desktop_companion_status") return this.view(project, teamId, chatId, mine ? active : undefined);
    if (type === "desktop_companion_revoke") {
      if (mine) { this.grant = undefined; this.grantVersion++; }
      return this.view(project, teamId, chatId, undefined);
    }
    if (type === "desktop_companion_revoke_device") {
      if (!mine || typeof command.deviceId !== "string" || !uuid.test(command.deviceId)) throw new Error(forbidden);
      const entry = [...active.devices].find(([, device]) => device.id === command.deviceId);
      if (!entry) throw new Error("此设备已经失效。");
      active.devices.delete(entry[0]);
      return this.view(project, teamId, chatId, active);
    }
    if (type === "desktop_companion_pair_code") {
      if (!mine) throw new Error(forbidden);
      this.resolve(active);
      return this.issueCode(active, command.alias);
    }
    if (type !== "desktop_companion_enable" || this.enabling || (active && !mine)) throw new Error(forbidden);
    this.enabling = true;
    const version = this.grantVersion;
    try {
      const binding = { project, chatId, teamId,
        templateId: command.templateId, revision: command.revision, ...checkedOrigin(command.origin, this.hostPort, command.mode, command.privateConfirmed) };
      const { chat } = this.resolve(binding);
      if (active) {
        if (active.templateId !== binding.templateId || active.revision !== binding.revision || active.origin.origin !== binding.origin.origin || active.mode !== binding.mode) {
          throw new Error("请先在原群聊停用授权，再绑定新模板或地址。");
        }
        return this.issueCode(active, command.alias);
      }
      const participants = handoffWorkflowRoles(chat, await this.getModels());
      if (!participants) throw new Error("请先为主 Agent、独立审查员和执行角色配置可用模型。");
      if (!await this.checkStatic()) throw new Error("手机页面未就绪或与此版本不匹配。请用同版本 Compose 重新构建。");
      if (!this.http.listening) await new Promise((resolve, reject) => {
        this.http.once("error", reject);
        this.http.listen(this.hostPort, "127.0.0.1", () => {
          this.http.removeListener("error", reject);
          resolve();
        });
      }).catch(() => { throw new Error("Companion 本机端口被占用。"); });
      if (version !== this.grantVersion) throw new Error("配对授权已变更。");
      this.resolve(binding);
      const grant = { ...binding, participants, devices: new Map(), sequence: 0 };
      const result = this.issueCode(grant, command.alias);
      this.lastHost = binding.origin.host;
      this.grant = grant;
      return result;
    } finally {
      this.enabling = false;
    }
  }

  async checkStatic() {
    try {
      await Promise.all([...companionAssets.keys()].map(path => fetchCompanionAsset(this.uiPort, path)));
      return true;
    } catch { return false; }
  }

  resolve(binding) {
    const service = this.getService();
    if (!this.allowedProject(binding.project) || !uuid.test(binding.templateId ?? "") || !Number.isSafeInteger(binding.revision)) fail(409, unavailable);
    const chat = service.store.chat(binding.project, binding.teamId, binding.chatId);
    const template = service.store.projectWork.templates(binding.project).find(row => row.id === binding.templateId && row.revision === binding.revision);
    if (!template || chat.private || chat.archived || chat.role !== "main") fail(409, unavailable);
    return { service, chat, template: { ...template, title: cleanWorkText(template.title, 80), requirements: cleanWorkText(template.requirements, 600) } };
  }

  taskSummary(service, chat, grant) {
    const run = service.workflow(chat.id);
    if (service.dialogue?.(chat.id)?.status === "running") return { status: "desktop_busy", actions: [], turn: run?.turn, epoch: run?.epoch };
    if (!run) return { status: "idle", actions: ["start"] };
    if (run.handoff?.companion !== grant.templateId || run.handoff?.companionRevision !== grant.revision) {
      return { status: run.executing || run.resumable ? "desktop_busy" : "idle",
        actions: run.executing || run.resumable ? [] : ["start"], turn: run.turn, epoch: run.epoch };
    }
    const status = run.status;
    const actions = run.executing ? ["pause"] : ["paused", "interrupted"].includes(status) ? ["resume"]
      : run.resumable ? [] : ["start"];
    const count = state => run.tasks.filter(task => task.status === state).length;
    return { status, actions, progress: { done: count("done"), total: run.tasks.length, waiting: count("waiting") },
      turn: run.turn, epoch: run.epoch };
  }

  sessionCookie(value, grant) {
    const secure = grant.mode !== "loopback";
    return cookieKey(grant) + "=" + value + "; HttpOnly; SameSite=Strict; Path=" + (secure ? "/" : "/api/") +
      "; Max-Age=" + sessionWindow / 1000 + (secure ? "; Secure" : "");
  }

  isActive(grant, session, device) {
    return grant === this.grant && grant.devices.get(session) === device && device.expires > this.now();
  }

  matchesApproval(summary, approval) {
    return approval.expires > this.now() && summary.status === approval.status &&
      summary.turn === approval.turn && summary.epoch === approval.epoch && summary.actions.includes(approval.action);
  }

  async act(req, res, body, grant) {
    if (grant !== this.grant) fail(401, "请重新配对。");
    if (hasKeys(body, "op", "code") && body.op === "pair") {
      const now = this.now();
      const pair = grant.pair;
      if (!pair || pair.expires <= now) fail(401, "配对码无效、已使用或已过期。");
      if (!withinQuota(pair, pairAttempts, now)) {
        res.setHeader("retry-after", String(Math.ceil((60_000 - (now - pair.rate.started)) / 1000)));
        fail(429, "配对尝试太多，请等片刻或回电脑生成新码。");
      }
      if (typeof body.code !== "string" || !secretPattern.test(body.code) || digest(body.code) !== pair.digest) fail(401, "配对码无效、已使用或已过期。");
      if (this.devices(grant).filter(device => device.state === "active").length >= maxDevices) fail(409, "配对设备已满。");
      this.resolve(grant);
      const session = secret();
      grant.pair = undefined;
      grant.devices.set(digest(session), { id: randomUUID(), alias: pair.alias, pairedAt: now, lastSeen: now,
        expires: now + sessionWindow, preview: undefined });
      res.setHeader("set-cookie", this.sessionCookie(session, grant));
      return { paired: true };
    }
    const cookieName = cookieKey(grant);
    const matches = (req.headers.cookie ?? "").split(";").map(value => value.trim())
      .filter(value => value.startsWith(cookieName + "=")).map(value => value.slice(cookieName.length + 1));
    const session = matches.length === 1 && secretPattern.test(matches[0]) ? digest(matches[0]) : undefined;
    const device = session && grant.devices.get(session);
    if (!device || !this.isActive(grant, session, device)) fail(401, "配对已失效，请在电脑重新配对。");

    if (!withinQuota(device, apiRequests, this.now())) {
      res.setHeader("retry-after", String(Math.ceil((60_000 - (this.now() - device.rate.started)) / 1000)));
      fail(429, "请求太频繁，请稍后再试。");
    }
    let binding;
    try { binding = this.resolve(grant); }
    catch {
      if (this.grant === grant) { this.grant = undefined; this.grantVersion++; }
      fail(401, "模板或群聊授权已变更，请回电脑重新配对。");
    }
    device.lastSeen = this.now();
    const { service, chat, template } = binding;
    const summary = this.taskSummary(service, chat, grant);
    const summaryView = { status: summary.status, actions: summary.actions, progress: summary.progress,
      title: template.title, revision: template.revision };
    if (hasKeys(body, "op") && body.op === "status") {
      return { ...summaryView, syncedAt: this.now(), deviceAlias: device.alias, receipt: service.store.companionAudit.last(chat.id, device.id, this.now()) };
    }
    if (hasKeys(body, "op", "action") && body.op === "preview") {
      if (!summary.actions.includes(body.action)) fail(409, "当前任务状态不允许此操作。");
      const next = secret();
      device.preview = { hash: digest(next), expires: this.now() + confirmationWindow, id: randomUUID(), action: body.action,
        status: summary.status, turn: summary.turn, epoch: summary.epoch };
      return { ...summaryView, confirmation: next, action: body.action, requirements: body.action === "start" ? template.requirements : undefined };
    }
    if (!hasKeys(body, "op", "confirmation") || !["confirm", "cancel_preview"].includes(body.op) ||
        typeof body.confirmation !== "string" || !secretPattern.test(body.confirmation)) fail(400, "仅支持任务状态、启动、暂停和继续。");
    const approval = device.preview;
    const hasApproval = approval?.hash === digest(body.confirmation);
    if (body.op === "cancel_preview") {
      if (hasApproval) device.preview = undefined;
      return { discarded: hasApproval };
    }
    if (!hasApproval) fail(409, "确认已使用或已过期。请重新预览。");
    device.preview = undefined;
    const { action, turn, epoch } = approval;
    const audit = { id: approval.id, device: device.id, alias: device.alias, at: this.now(), action };
    try {
      if (!this.matchesApproval(summary, approval)) fail(409, unavailable);
      if (action === "start" || action === "resume") {
        const models = await this.getModels();
        if (!this.isActive(grant, session, device)) fail(401, "配对已失效，请在电脑重新配对。");
        if (res.destroyed) fail(409, "连接已断开。请刷新任务状态。");
        this.resolve(grant);
        if (!this.matchesApproval(this.taskSummary(service, chat, grant), approval)) fail(409, unavailable);
        const roster = [chat.snapshot.main, ...chat.snapshot.roles];
        const roles = [chat.snapshot.main.id, grant.participants.reviewerId, ...grant.participants.workerIds];
        if (roles.some(id => {
          const role = roster.find(member => member.id === id);
          return !role || !models.some(model => model.id === role.model.id && model.provider === role.model.provider);
        })) fail(409, "会话快照缺少原厂商或模型。请回电脑核对。");
      }
      if (action === "start") {
        service.startWorkflow(grant.project, chat, { text: template.requirements, ...grant.participants, skills: [] }, {
          handoff: { title: template.title, requirements: template.requirements, excerpt: "", companion: grant.templateId, companionRevision: grant.revision }, audit,
        });
      } else {
        service.controlWorkflow(grant.project, chat, { action, turn, epoch }, audit);
      }
    } catch (error) {
      if (this.isActive(grant, session, device)) service.store.companionAudit.reject(chat.id, audit, action !== "start" ? turn : null);
      throw error;
    }
    return { accepted: true, receipt: { action, at: audit.at, outcome: "accepted" } };
  }

  async handle(req, res) {
    res.setHeader("cache-control", "no-store, private, max-age=0");
    res.setHeader("pragma", "no-cache");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const grant = this.grant;
      const localhost = "127.0.0.1:" + this.hostPort;
      const asset = companionAssets.get(req.url);
      if (req.method === "GET" && req.url === "/health" && req.headers.host === localhost) { res.writeHead(204).end(); return; }
      // Keep the page loadable after revocation. Only the exact configured origin may call the API.
      if (req.method === "GET" && asset && (req.headers.host === localhost || req.headers.host === grant?.origin.host || req.headers.host === this.lastHost)) {
        const body = await fetchCompanionAsset(this.uiPort, req.url).catch(() => fail(503, "手机页面未就绪或版本不匹配。"));
        res.writeHead(200, { "content-type": asset.type + "; charset=utf-8" });
        res.end(body);
        return;
      }
      if (req.method !== "POST" || req.url !== "/api/companion") fail(404, "此路径不可用。");
      if (!grant) fail(401, "配对已撤销，请回电脑重新配对。");
      const hostAllowed = req.headers.host === grant.origin.host || (grant.mode === "tailscale" && req.headers.host === localhost);
      if (!hostAllowed || req.headers.origin !== grant.origin.origin) fail(403, forbidden);
      const body = await readRequest(req);
      writeJson(res, 200, await this.act(req, res, body, grant));
    } catch (error) {
      if (!res.headersSent) writeJson(res, error instanceof CompanionError ? error.status : 409,
        { error: error instanceof CompanionError ? error.message : "暂无法处理，请查看电脑上的运行中心。" });
      else res.end();
    }
  }

  close() {
    this.grant = undefined;
    this.grantVersion++;
    this.http.close();
  }
}

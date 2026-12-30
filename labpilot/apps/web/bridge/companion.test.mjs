import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { TeamStore } from "./team-store.mjs";
import { Companion } from "./companion.mjs";

const project = "/project-32";
const other = "/other-project-32";
const teamId = "team-1";
const chatId = "chat-1";
const templateId = "00112233-4455-6677-8899-aabbccddeeff";
const role = (id, profile) => ({ id, profile, model: { provider: "local", id } });

test("companion pairing, HTTP origin, grant expiration, scoped previews and revocation", async t => {
  let time = 600_000;
  let revision = 1;
  let calls = 0;
  let delayCatalog;
  const rejected = [];
  let tampered = false;
  const staticFiles = new Map(await Promise.all([["/", "index.html"], ["/companion.js", "companion.js"], ["/companion.css", "companion.css"]]
    .map(async ([path, file]) => [path, await readFile(new URL("../companion/" + file, import.meta.url))])));
  const ui = createServer((req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    const body = staticFiles.get(req.url);
    res.writeHead(body ? 200 : 404).end(tampered && req.url === "/companion.js" ? Buffer.from("synthetic different asset") : body);
  });
  const reserve = createServer();
  ui.listen(0, "127.0.0.1");
  reserve.listen(0, "127.0.0.1");
  await Promise.all([once(ui, "listening"), once(reserve, "listening")]);
  const hostPort = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const snapshot = { main: role("main"), roles: [role("worker"), role("reviewer", "independent-reviewer")] };
  const template = () => ({ id: templateId, title: "合成模板", requirements: "只读核对", revision });
  const svc = { store: {
    chat(scope, team, chat) {
      assert.equal(scope, project);
      assert.equal(team, teamId);
      return { id: chat, role: "main", snapshot, private: chat !== chatId };
    },
    companionAudit: { list: () => [], last: () => undefined, reject: (_chat, audit) => rejected.push(audit) },
    projectWork: { templates: scope => scope === project ? [template()] : [] },
  }, workflow: () => null, startWorkflow: () => { calls++; } };
  const companion = new Companion({ getService: () => svc, getModels: async () => {
      if (delayCatalog) await delayCatalog();
      return [snapshot.main, ...snapshot.roles].map(member => member.model);
    },
    hostPort, uiPort: ui.address().port, allowedProject: scope => scope === project || scope === other, now: () => time });
  t.after(() => { companion.close(); ui.close(); });
  const origin = "https://desktop.synthetic.ts.net";
  const endpoint = "127.0.0.1:" + hostPort;
  const enable = { type: "desktop_companion_enable", scope: project, teamId, chatId, templateId, revision: 1, origin };
  const post = (data, { cookie, site = origin, host = endpoint, path = "/api/companion" } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: hostPort, path, method: "POST",
      headers: { host, origin: site, "content-type": "application/json", ...(cookie ? { cookie } : {}) } }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, cookie: res.headers["set-cookie"]?.[0], data: JSON.parse(Buffer.concat(chunks)) }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(data));
  });

  await assert.rejects(companion.desktop(other, enable), /范围/);
  await assert.rejects(companion.desktop(project, { ...enable, chatId: "private" }), /范围/);
  await assert.rejects(companion.desktop(project, { ...enable, origin: "https://example.invalid" }), /连接方式/);
  await assert.rejects(companion.desktop(project, { ...enable, mode: "private_https", origin: "https://desk.home.arpa" }), /私网/);
  await assert.rejects(companion.desktop(project, { ...enable, mode: "private_https", privateConfirmed: true, origin: "http://desk.home.arpa" }), /私网/);
  await assert.rejects(companion.desktop(project, { ...enable, mode: "private_https", privateConfirmed: true, origin: "https://desk.home.arpa/api" }), /地址/);
  tampered = true;
  await assert.rejects(companion.desktop(project, enable), /版本不匹配/);
  tampered = false;
  const expiring = await companion.desktop(project, enable);
  time += 300_001;
  assert.equal((await post({ op: "pair", code: expiring.code })).status, 401);
  const fresh = await companion.desktop(project, enable);
  assert.equal((await post({ op: "pair", code: fresh.code }, { site: "https://different.synthetic.ts.net" })).status, 403);
  assert.equal((await post({ op: "pair", code: fresh.code }, { host: "invalid.synthetic.ts.net" })).status, 403);
  for (let attempt = 0; attempt < 8; attempt++) assert.equal((await post({ op: "pair", code: "invalid synthetic" })).status, 401);
  assert.equal((await post({ op: "pair", code: fresh.code })).status, 429);
  time += 60_001;
  const paired = await post({ op: "pair", code: fresh.code }, { host: "desktop.synthetic.ts.net" });
  assert.equal(paired.status, 200);
  assert.match(paired.cookie, /^__Host-labpilot_companion=.*; HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure$/);
  assert.equal((await post({ op: "pair", code: fresh.code })).status, 401);
  const auth = { cookie: paired.cookie.split(";")[0] };
  assert.equal((await post({ op: "status" }, auth)).status, 200);
  assert.equal((await post({ op: "status", teamId: "outside" }, auth)).status, 400);
  assert.equal((await post({ op: "preview", action: "start", requirements: "different" }, auth)).status, 400);
  const preview = await post({ op: "preview", action: "start" }, auth);
  assert.equal(preview.data.requirements, template().requirements);
  assert.equal(calls, 0);
  time += 60_001;
  assert.equal((await post({ op: "confirm", confirmation: preview.data.confirmation }, auth)).status, 409);
  const cancel = await post({ op: "preview", action: "start" }, auth);
  assert.equal((await post({ op: "cancel_preview", confirmation: cancel.data.confirmation }, auth)).data.discarded, true);
  assert.equal((await post({ op: "confirm", confirmation: cancel.data.confirmation }, auth)).status, 409);
  assert.equal(calls, 0);
  const stale = await post({ op: "preview", action: "start" }, auth);
  revision++;
  assert.equal((await post({ op: "confirm", confirmation: stale.data.confirmation }, auth)).status, 401);
  assert.equal(calls, 0);
  const reissued = await companion.desktop(project, { ...enable, revision });
  const pair2 = await post({ op: "pair", code: reissued.code });
  const cookie2 = { cookie: pair2.cookie.split(";")[0] };
  const group = { scope: project, teamId, chatId };
  const pairCommand = { type: "desktop_companion_pair_code", ...group, alias: "电话 B" };
  const newCode = await companion.desktop(project, pairCommand);
  const pairedB = await post({ op: "pair", code: newCode.code });
  const authB = { cookie: pairedB.cookie.split(";")[0] };
  const statusCommand = { ...group, type: "desktop_companion_status" };
  const roster = await companion.desktop(project, statusCommand);
  const firstDevice = roster.devices[0];
  // Delay only the catalog read after confirmation. Move the injected clock beyond the deadline.
  const expireDuringCheck = await post({ op: "preview", action: "start" }, cookie2);
  let beganExpiry, endExpiry;
  const beganExpiredCheck = new Promise(resolve => { beganExpiry = resolve; });
  const holdExpiry = new Promise(resolve => { endExpiry = resolve; });
  delayCatalog = () => { beganExpiry(); return holdExpiry; };
  const tooLate = post({ op: "confirm", confirmation: expireDuringCheck.data.confirmation }, cookie2);
  await beganExpiredCheck;
  time += 60_001;
  endExpiry();
  assert.equal((await tooLate).status, 409);
  assert.equal(calls, 0);
  assert.equal(rejected.length, 2);
  const action = await post({ op: "preview", action: "start" }, cookie2);
  let enter, release;
  const began = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  delayCatalog = () => { enter(); return held; };
  const queued = post({ op: "confirm", confirmation: action.data.confirmation }, cookie2);
  await began;
  await companion.desktop(project, { ...group, type: "desktop_companion_revoke_device", deviceId: firstDevice.id });
  release();
  assert.equal((await queued).status, 401);
  assert.equal(calls, 0);
  assert.equal(rejected.length, 2, "Revoked pending confirmation must not write an audit entry");
  assert.equal((await post({ op: "status" }, authB)).data.deviceAlias, "电话 B");
  const another = await companion.desktop(project, pairCommand);
  for (let attempt = 0; attempt < 8; attempt++) assert.equal((await post({ op: "pair", code: "invalid synthetic" })).status, 401);
  assert.equal((await post({ op: "pair", code: another.code })).status, 429);
  assert.equal((await post({ op: "status" }, authB)).data.deviceAlias, "电话 B");
  time += 8 * 60 * 60_000 + 1;
  assert.equal((await post({ op: "status" }, authB)).status, 401);
  const revoke = { type: "desktop_companion_revoke", scope: project, teamId, chatId };
  await assert.rejects(companion.desktop(other, revoke), /范围/);
  await companion.desktop(project, revoke);
  assert.equal((await post({ op: "status" }, authB)).status, 401);
});


test("audit stores bounded metadata by project and chat and survives database reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "labpilot-audit-"));
  const config = { name: "合成团队", main: { id: "main", name: "协调", model: { provider: "local", id: "fixture" } }, roles: [] };
  const audit = { device: randomUUID(), alias: "设备甲", action: "start" };
  const now = 40 * 24 * 60 * 60_000;
  let store = new TeamStore(dir);
  try {
    const team = store.save(project, null, config);
    const chat = store.newChat(project, team.id, "main");
    const otherChat = store.newChat(project, team.id, "main");
    const turn = randomUUID();
    store.saveWorkflow(chat.id, { turn });
    const first = { ...audit, id: randomUUID(), at: now };
    store.companionAudit.add(chat.id, first, "accepted", turn);
    store.companionAudit.reject(chat.id, first, turn);
    assert.equal(store.companionAudit.list(project, team.id, chat.id, now).length, 1);
    assert.deepEqual(store.companionAudit.list(other, team.id, chat.id, now), []);
    assert.deepEqual(store.companionAudit.list(project, team.id, otherChat.id, now), []);
    store.close();
    store = new TeamStore(dir);
    // Use the real clock after reopen; constructor also purges old records.
    assert.deepEqual(store.companionAudit.list(project, team.id, chat.id, Date.now()), []);
    const current = Date.now();
    for (let i = 0; i < 51; i++) store.companionAudit.add(chat.id, { ...audit, id: randomUUID(), at: current - 100 + i }, "accepted", turn);
    assert.equal(store.companionAudit.list(project, team.id, chat.id, current).length, 50);
    store.close();
    store = new TeamStore(dir);
    const rows = store.companionAudit.list(project, team.id, chat.id, current);
    assert.equal(rows.length, 50);
    assert.equal(rows[0].turn, turn);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["action", "alias", "at", "device", "id", "outcome", "turn"]);
    assert.deepEqual(store.companionAudit.list(project, team.id, chat.id, current + 31 * 24 * 60 * 60_000), []);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

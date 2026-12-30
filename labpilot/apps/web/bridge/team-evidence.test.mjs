import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { evidenceScore, evidenceTerms, isEvidenceRequest, isPrivateEvidence } from "../src/agent/evidence-wire.ts";
import { KnowledgeStore } from "./knowledge.mjs";
import { caseDeliverables } from "./role-case.fixture.mjs";
import { researchPack } from "./research-pack.mjs";
import { TeamService } from "./team-service.mjs";

const quote = "分词词表、标准化参数和缺失值填充统计只能从训练集估计，并将同一变换作用于其他切分。";
const synthetic = "在虚构的柚子折叠实验中，留出的四组样本没有参与训练拟合。";
const removed = "虚构的海盐折叠实验在固定留出集上只试验了一轮。STALE-LOCAL-42";
const changed = "虚构的山茶折叠实验原记录采用五组留出。REPLACED-LOCAL-29";
const exposed = "EVIDENCE-DERIVED-75";
const models = [{ provider: "local-a", id: "fixture-a" }, { provider: "local-b", id: "fixture-b" }];

test("recognizes imperative Chinese evidence prompts and skips casual or negative wording", () => {
  for (const text of ["请找证据", "帮我找一下标准化参数的证据", "给我找几篇论文", "麻烦收集一下验证集的出处"]) assert.ok(isEvidenceRequest(text), text);
  for (const text of ["你好，聊天找证据", "不需要帮我找证据", "我已经找证据了", "你有什么想法？", "请找证据，这句话只是转述。", "帮我找一张海报，图上写着证据", "「帮我找证据」是别人说的话"]) assert.ok(!isEvidenceRequest(text), text);
});

test("private-only wording and generic topic words do not authorize reuse", () => {
  for (const text of ["仅在私聊用", "不要带入群聊", "不需要保存。", "请别引用团队证据"]) assert.ok(isPrivateEvidence(text), text);
  assert.equal(evidenceScore(evidenceTerms("这个实验的结果怎么写"), "另一个实验的结果是三组"), 0);
  assert.ok(evidenceScore(evidenceTerms("请核对标准化参数"), quote) > 0);
});

test("recognizes direct privacy restrictions and adopted quotes, not a quoted subject or someone else's wording", () => {
  const evidence = "帮我找标准化参数的证据";
  for (const clause of ["别发群里", "先别发到群里", "别往群里发", "只给我看", "只给我一个人看", "仅此私聊",
    "要求是『不要带入群聊』", "要求是“不要带入群聊”", "我的隐私要求如下：「别发群里」", '保密要求："只给我看"', "不要带入群聊"]) {
    const text = evidence + "，" + clause + "。";
    assert.equal(isEvidenceRequest(text), true, text);
    assert.equal(isPrivateEvidence(text), true, text);
  }
  for (const text of ["帮我找关于“不要带入群聊”的证据", evidence + "，同事的要求是『不要带入群聊』。",
    evidence + "，检索主题是‘只给我看’。", evidence + "。", evidence + "，只给我看看两篇论文。"]) {
    assert.equal(isEvidenceRequest(text), true, text);
    assert.equal(isPrivateEvidence(text), false, text);
  }
});

test("private evidence commits with the final message and reaches only the eligible group role", async t => {
  const storage = await mkdtemp(join(tmpdir(), "labpilot-evidence-"));
  const knowledge = new KnowledgeStore(storage);
  const calls = [];
  let started;
  const options = { storage, knowledge, availableModels: async () => models, run: async request => {
    const system = request.agentArgs[request.agentArgs.indexOf("--system-prompt") + 1];
    const name = /Role: (.+)/.exec(system)[1];
    const member = researchPack.roles.find(role => role.name === name);
    const input = JSON.parse(request.message);
    calls.push({ input, role: member?.id ?? name, model: request.modelId });
    if (system.includes("TEAM_PRIVATE_EVIDENCE")) {
      if (input.question.includes("取消")) { started(); await delay(250, undefined, { signal: request.signal }); }
      if (input.question.includes("失败")) throw new Error("模拟失败");
      for (const [topic, excerpt] of [["柚子折叠", synthetic], ["海盐折叠", removed], ["山茶折叠", changed]]) {
        if (input.question.includes(topic)) {
          const source = input.candidates.find(item => item.excerpt.includes(excerpt));
          return JSON.stringify(source ? { citationId: source.citationId, excerpt } : {});
        }
      }
      const source = input.candidates.find(item => item.excerpt.includes(quote));
      if (input.question.includes("伪造")) return JSON.stringify({ citationId: "L-bad", excerpt: quote });
      if (input.question.includes("改词")) return JSON.stringify({ citationId: source.citationId, excerpt: quote.replace("只能", "不能") });
      return JSON.stringify({ citationId: source.citationId, excerpt: quote });
    }
    if (system.includes("TEAM_ROLE_")) {
      const deliverable = caseDeliverables[member.id];
      return JSON.stringify(input.privateEvidence ? { ...deliverable, gate: exposed } : deliverable);
    }
    return system.includes("TEAM_FOLLOW_UP") ? "普通团队公开回复 PUBLIC-REPLY-77" : "普通团队回复";
  } };
  let service = new TeamService(options);
  t.after(async () => { service.store.close(); knowledge.close(); await rm(storage, { recursive: true, force: true }); });
  const project = "/fixture";
  const outside = "/different-project";
  const send = (command, scope = project) => service.command(scope, { scope, ...command });
  const { researchPack: pack } = await send({ type: "team_list" });
  const install = (scope, templateId = pack.id) => send({ type: "team_install_template", templateId,
    models: pack.roles.map(role => ({ role: role.id, model: role.id === "splits" ? models[0] : models[1] })) }, scope);
  const { team, chat: group } = await install(project);
  const external = await install(outside);
  const legacy = await install(project, "deep-learning-lab-v2");
  const dm = (role, teamId = team.id, scope = project) => send({ type: "team_new_chat", teamId, role, private: true }, scope);
  const a = await dm("splits");
  const b = await dm("diagnostics");
  const outsideDM = await dm("splits", external.team.id, outside);
  const otherTeamDM = await dm("splits", legacy.team.id);
  const command = (chat, cmd, scope = project) => send({ teamId: chat.teamId, chatId: chat.id, ...cmd }, scope);
  const list = (chat = a, scope) => command(chat, { type: "team_evidence_list" }, scope);
  const idle = async (chat, turn) => {
    for (let i = 0; i < 200; i++) {
      const state = await command(chat, { type: "team_history" });
      if (!state.active) return state.messages.filter(row => row.turn === turn);
      await delay(10);
    }
    assert.fail("dialogue still running");
  };
  const run = async (chat, request) => idle(chat, (await command(chat, request)).turn);
  const ask = (text, chat = a) => run(chat, { type: "team_prompt", text });
  const mention = (recipientId, text = "标准化参数应该从哪里估计？", chat = group) =>
    run(chat, { type: "team_follow_up", recipientId, text });
  await ask("聊聊标准化参数 PRIVATE-NOEXPORT-93");
  const only = await ask("帮我找标准化参数的证据，但不要带入群聊。");
  assert.equal(only.find(row => row.kind === "answer").evidenceState, "private");
  assert.deepEqual((await list()).notes, []);
  for (const clause of ["别发群里", "先别发到群里", "只给我看", "要求是『不要带入群聊』", "要求是“不要带入群聊”"]) {
    const text = "帮我找标准化参数的证据，" + clause;
    const rows = await ask(text);
    assert.equal(rows.find(row => row.kind === "user").evidencePrivate, true, clause);
    const privateAnswer = rows.find(row => row.kind === "answer");
    assert.equal(privateAnswer.evidenceState, "private", clause);
    await assert.rejects(command(a, { type: "team_memory_preview", messageId: privateAnswer.id, text: "标准化参数" }), /只在私聊/);
  }
  const optedOut = await run(a, { type: "team_prompt", text: "标准化参数", evidence: true, evidencePrivate: true });
  assert.equal(optedOut.find(row => row.kind === "answer").evidenceState, "private");
  const explicitQuoted = await run(a, { type: "team_prompt", text: "标准化参数。要求是“只给我看”", evidence: true });
  assert.equal(explicitQuoted.find(row => row.kind === "answer").evidenceState, "private");
  await assert.rejects(command(group, { type: "team_prompt", text: "标准化参数", evidencePrivate: true }), /只用于私聊找证据/);
  await assert.rejects(command(a, { type: "team_prompt", text: "聊聊标准化参数", evidencePrivate: true }), /只用于私聊找证据/);
  await ask("请找标准化参数的证据，这句话只是转述。");
  assert.deepEqual((await list()).notes, []);
  const none = await ask("帮我找一下海王星螺旋虫证据");
  assert.equal(none.find(row => row.kind === "answer").evidenceState, "none");
  for (const prompt of ["伪造", "改词", "失败"]) await ask("帮我找标准化参数证据：" + prompt);
  const waiting = new Promise(resolve => { started = resolve; });
  const cancel = await command(a, { type: "team_prompt", text: "帮我找标准化参数证据：取消" });
  await waiting;
  await command(a, { type: "team_cancel" });
  await idle(a, cancel.turn);
  assert.deepEqual((await list()).notes, []);
  await mention("splits");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);

  const rows = await ask("帮我找一下标准化参数的证据 PRIVATE-NOEXPORT-93");
  const answer = rows.find(row => row.kind === "answer");
  assert.equal(answer.evidenceState, "saved");
  assert.equal(calls.at(-1).input.history, undefined);
  const [{ citation, id: evidenceId }] = (await list()).notes;
  assert.equal(citation.excerpt, quote);
  assert.equal(citation.from, 4);
  assert.equal(answer.evidenceCitation, citation.citationId);
  assert.equal((await list(b)).notes.length, 0);
  assert.equal((await list(otherTeamDM)).notes.length, 0);
  assert.equal((await list(outsideDM, outside)).notes.length, 0);
  await assert.rejects(command(b, { type: "team_evidence_change", evidenceId, action: "delete" }), /没有该条/);
  await assert.rejects(command(group, { type: "team_evidence_list" }), /私聊/);

  service.store.close();
  service = new TeamService(options);
  assert.equal((await list()).notes.length, 1);
  const used = await mention("splits");
  const usedAnswer = used.find(row => row.kind === "answer");
  assert.deepEqual(calls.at(-1).input.privateEvidence, [citation]);
  assert.equal(calls.at(-1).model, "fixture-a");
  assert.doesNotMatch(JSON.stringify(calls.at(-1).input), /PRIVATE-NOEXPORT-93/);
  assert.deepEqual(usedAnswer.evidenceSources, [{ id: evidenceId, sourceChatId: a.id, sourceMessageId: answer.id, citationId: citation.citationId }]);
  assert.match((await command(group, { type: "team_history" })).messages.find(row => row.id === usedAnswer.id).text, /EVIDENCE-DERIVED-75/);
  await assert.rejects(command(group, { type: "team_handoff_preview", messageId: usedAnswer.id }), /本会话/);
  await mention("splits", "请核对标准化参数，这次不要引用团队证据。");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  await mention("diagnostics");
  assert.equal(calls.at(-1).model, "fixture-b");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  await mention("splits", "海王星螺旋虫有哪些？");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  await mention("splits", "标准化参数应该从哪里估计？", legacy.chat);
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  const full = calls.length;
  await run(group, { type: "team_discuss", text: "全队请核对标准化参数。" });
  assert.deepEqual(calls.slice(full).filter(call => call.input.privateEvidence).map(call => call.role), ["splits"]);
  assert.doesNotMatch(JSON.stringify(calls.slice(full).filter(call => call.role !== "splits")), /EVIDENCE-DERIVED-75/);

  await command(a, { type: "team_evidence_settings", enabled: false });
  await mention("splits");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  assert.equal((await ask("帮我找标准化参数的证据。")).find(row => row.kind === "answer").evidenceState, "disabled");
  assert.equal((await list()).notes.length, 1);
  await command(a, { type: "team_evidence_settings", enabled: true });
  await command(a, { type: "team_evidence_change", evidenceId, action: "disable" });
  await mention("splits");
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  await command(a, { type: "team_evidence_change", evidenceId, action: "delete" });
  assert.equal((await list()).notes.length, 0);

  // Seed records that the previous build could have saved. Keep the original messages and rows unchanged.
  const snapshotMember = team.roles.find(role => role.id === "splits");
  const originalRequests = ["帮我找标准化参数的证据，别发群里", "帮我找标准化参数的证据，要求是“不要带入群聊”"];
  const seeded = [];
  for (const text of originalRequests) {
    const turn = randomUUID();
    const origin = service.store.add(a.id, turn, { kind: "user", text, name: "你", evidenceRequest: true });
    const oldAnswer = service.store.add(a.id, turn, { kind: "answer", text: quote, name: "数据审查", roleId: "splits", evidenceState: "saved" });
    service.evidence.save(a, snapshotMember, "preset:" + pack.id, oldAnswer, citation);
    seeded.push({ origin, oldAnswer });
  }
  service.store.db.prepare("INSERT INTO team_role_memory (id,team,role,profile,source_chat,source_message,text,created) VALUES (?,?,?,?,?,?,?,?)")
    .run(randomUUID(), team.id, snapshotMember.id, snapshotMember.profile, a.id, seeded[0].oldAnswer.id, "LEGACY-PRIVATE-FIXTURE", Date.now());
  service.store.close();
  service = new TeamService(options);
  const oldNotes = (await list()).notes;
  assert.equal(oldNotes.length, 2);
  assert.ok(oldNotes.every(note => !note.current && note.enabled));
  for (const { origin, oldAnswer } of seeded) {
    assert.deepEqual(service.store.message(a.id, origin.id), origin);
    assert.deepEqual(service.store.message(a.id, oldAnswer.id), oldAnswer);
  }
  const oldUse = await run(group, { type: "team_follow_up", recipientId: "splits", text: "请核对标准化参数", useRoleMemory: true });
  assert.ok(oldUse.every(row => !row.evidenceSources && !row.memorySources));
  assert.equal(calls.at(-1).input.privateEvidence, undefined);
  assert.equal(calls.at(-1).input.roleMemory, undefined);

  knowledge.import(project, legacy.team.library.id, "synthetic-research.txt", "# 合成测试资料\n" + synthetic);
  const legacyAnswers = await ask("请帮我找柚子折叠的证据。", otherTeamDM);
  assert.equal(legacyAnswers.find(row => row.kind === "answer").evidenceState, "saved");
  assert.equal((await list(otherTeamDM)).notes[0].citation.excerpt, synthetic);
  const legacyUse = await mention("splits", "柚子折叠实验用了几组留出样本？", legacy.chat);
  assert.equal(calls.at(-1).input.privateEvidence[0].excerpt, synthetic);
  await assert.rejects(command(legacy.chat, { type: "team_follow_up", recipientId: "diagnostics",
    replyTo: legacyUse.find(row => row.kind === "answer").id, text: "请接续解读。" }), /本会话/);
  const beforePeer = calls.length;
  await run(legacy.chat, { type: "team_follow_up", recipientId: "splits", peerId: "diagnostics", text: "QUEUE-REVIEW-123" });
  const peers = calls.slice(beforePeer);
  assert.equal(peers.length, 2);
  assert.ok(peers.every(call => call.input.privateEvidence === undefined));
  assert.match(peers[1].input.incoming.text, /PUBLIC-REPLY-77/);
  assert.ok(!JSON.stringify(peers[1].input).includes(synthetic));
  assert.doesNotMatch(JSON.stringify(peers[1].input), /PRIVATE-NOEXPORT-93/);
  await mention("diagnostics", "柚子折叠实验用了几组留出样本？", legacy.chat);
  assert.equal(calls.at(-1).input.privateEvidence, undefined);

  const priorEvidence = (await list(otherTeamDM)).notes[0];
  await command(otherTeamDM, { type: "team_evidence_change", evidenceId: priorEvidence.id, action: "delete" });
  const filename = "source-under-review.txt";
  const library = legacy.team.library.id;
  const { id: removedId } = knowledge.import(project, library, filename, "# 模拟资料\n" + removed);
  assert.equal((await ask("帮我找海盐折叠实验的证据。", otherTeamDM)).find(row => row.kind === "answer").evidenceState, "saved");
  // The storage maintenance fixture removes the source before its first group use.
  knowledge.db.prepare("DELETE FROM excerpt_tokens WHERE rowid IN (SELECT id FROM excerpts WHERE document=?)").run(removedId);
  knowledge.db.prepare("DELETE FROM excerpts WHERE document=?").run(removedId);
  knowledge.db.prepare("DELETE FROM documents WHERE id=?").run(removedId);
  const callsBeforeMissing = calls.length;
  const missing = await mention("splits", "海盐折叠实验的留出是什么？", legacy.chat);
  assert.ok(missing.every(row => !row.evidenceSources));
  assert.equal((await list(otherTeamDM)).notes.find(note => note.citation.excerpt === removed).current, false);
  assert.doesNotMatch(JSON.stringify(calls.slice(callsBeforeMissing)), /STALE-LOCAL-42/);

  knowledge.import(project, library, filename, "# 模拟资料\n" + changed);
  assert.equal((await ask("帮我找山茶折叠实验的证据。", otherTeamDM)).find(row => row.kind === "answer").evidenceState, "saved");
  // Keep the older revision installed, as ordinary imports allow, and change the same document.
  knowledge.import(project, library, filename, "# 模拟资料\n虚构的山茶折叠实验现记录采用六组留出。");
  const callsBeforeChange = calls.length;
  const updated = await mention("splits", "山茶折叠实验的留出是什么？", legacy.chat);
  assert.ok(updated.every(row => !row.evidenceSources));
  assert.equal((await list(otherTeamDM)).notes.find(note => note.citation.excerpt === changed).current, false);
  assert.doesNotMatch(JSON.stringify(calls.slice(callsBeforeChange)), /REPLACED-LOCAL-29/);

  knowledge.import(project, library, filename, "# 模拟资料\n" + removed);
  assert.equal((await ask("帮我找海盐折叠实验的证据。", otherTeamDM)).find(row => row.kind === "answer").evidenceState, "saved");
  const newLibrary = knowledge.create(project, "当前空白资料库");
  await send({ type: "team_save", teamId: legacy.team.id, config: {
    name: legacy.team.name, main: legacy.team.main, roles: legacy.team.roles, libraryId: newLibrary.id,
  } });
  const callsBeforeRevocation = calls.length;
  const revoked = await mention("splits", "海盐折叠实验的留出是什么？", legacy.chat);
  assert.ok(revoked.every(row => !row.evidenceSources));
  assert.doesNotMatch(JSON.stringify(calls.slice(callsBeforeRevocation)), /STALE-LOCAL-42/);
});

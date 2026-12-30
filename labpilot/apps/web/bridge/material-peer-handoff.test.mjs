import assert from "node:assert/strict";
import test from "node:test";
import { peerHandoff } from "./material-peer-handoff.mjs";

const observation = { metric: "score", unit: "rate", scope: "A", window: "Q1", numerator: 72, denominator: 90, causal: false };
const { causal, ...sourceRecord } = observation;
const excerpts = [{ excerpt: "@labpilot-metric " + JSON.stringify(sourceRecord) }];
const target = { id: "draft", roleId: "B", name: "B", status: "done", dependsOn: [], attempts: [{
  dispatchId: "current", result: "原始交付", refs: [1],
  inspection: { observation: { ...observation, numerator: 81 }, check: { state: "wrong_value" } },
}] };
const source = { id: "check", roleId: "A", name: "A", dependsOn: ["draft"] };
const proposal = { targetRoleId: "B", taskId: "draft", dispatchId: "current", version: 1, question: "核对实测准确率",
  requestedChange: "用原文给出的分子分母", ref: 1, quote: '"numerator":72', observation };
const choose = (item = proposal, from = source, tasks = [target, source], approved = excerpts) =>
  peerHandoff({ tasks, turn: "turn" }, from, item, approved, text => text);

test("pointed correction is tied to the exact dependency delivery and its approved evidence", () => {
  const item = choose();
  assert.equal(item.sourceRoleId, "A");
  assert.equal(item.targetRoleId, "B");
  assert.equal(item.objection.replyTo, "current");
  assert.equal(item.original.version, 1);
  assert.equal(choose({ ...proposal, requestedChange: "改为可靠分子和分母" }).key, item.key);
});

test("ignores unavailable, stale, forged, self, reverse and non-incremental mentions", () => {
  for (const change of [
    { version: 2 }, { dispatchId: "foreign-run" }, { targetRoleId: "unknown" }, { targetRoleId: "A" },
    { evidence: "untrusted raw field" }, { observation: { ...observation, scope: "B" } },
    { quote: '"numerator":81' }, { question: " " }, { ref: 2 },
  ]) assert.equal(choose({ ...proposal, ...change }), undefined);
  assert.equal(choose(proposal, { ...source, dependsOn: [] }), undefined);
  assert.equal(choose({ ...proposal, taskId: "check", targetRoleId: "A" }, target), undefined);
  const later = { ...target, attempts: [...target.attempts, { ...target.attempts[0], dispatchId: "newer" }] };
  assert.equal(choose(proposal, source, [later, source]), undefined);
  const correct = { ...target, attempts: [{ ...target.attempts[0], inspection: { observation, check: { state: "fields_match" } } }] };
  assert.equal(choose(proposal, source, [correct, source]), undefined);
  assert.equal(choose(proposal, source, [target, source], []), undefined);
});

test("verification is bound to the original question author, exact versions, and correct citation", async () => {
  const { validatePeerReceipt } = await import("./material-peer-handoff.mjs");
  const issue = choose();
  const binding = { issueId: issue.objection.id, taskId: "draft", reviewerId: "A",
    v1Id: "current", v1Version: 1, v2Id: "revision", v2Version: 2 };
  const revision = { result: "已更正", refs: [1], dispatchId: "revision", previousDispatchId: "current", issueId: binding.issueId,
    inspection: { observation } };
  const task = { ...target, attempts: [...target.attempts, revision] };
  const response = { binding, verdict: "resolved", reason: "已核对原文改动", refs: [1] };
  const check = options => validatePeerReceipt({ response, binding, issue, task, roleId: "A", excerpts, clean: text => text, ...options });
  assert.equal(check()?.verdict, "resolved");
  assert.equal(check({ roleId: "C" }), undefined);
  assert.equal(check({ response: { ...response, binding: { ...binding, v2Id: "old-or-foreign" } } }), undefined);
  assert.equal(check({ response: { ...response, refs: [] } }), undefined);
  assert.equal(check({ task: { ...task, attempts: [...target.attempts, { ...revision, refs: [2] }] } }), undefined);
  const wrongContext = [{ excerpt: excerpts[0].excerpt.replace('"scope":"A"', '"scope":"B"') }, excerpts[0]];
  assert.equal(check({ excerpts: wrongContext }), undefined);
  assert.equal(check({ excerpts: [] }), undefined);
  assert.equal(check({ response: { ...response, verdict: "unresolved", refs: [] } })?.verdict, "unresolved");
});

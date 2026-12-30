import assert from "node:assert/strict";
import test from "node:test";
import { applyLockedRepair, lockedConclusions, lockedDecision, lockedReportRows } from "./material-locked-repair.mjs";

const a = { metric: "rate", unit: "rate", scope: "A", window: "Q1", numerator: 72, denominator: 90, causal: false };
const b = { ...a, scope: "B", numerator: 81 };
const wrong = { ...a, numerator: 81 };
const make = ({ causal, ...row }) => ({ excerpt: "@labpilot-metric " + JSON.stringify(row) });
const excerpts = [make(a), make(b)];
const evidence = [{ documentId: "one", version: "v1", from: 1, to: 1 }, { documentId: "one", version: "v1", from: 2, to: 2 }];
const run = { handoff: { evidence } };
const draft = (before = wrong) => ({ dispatchId: "v1-dispatch",
  conclusions: lockedConclusions("v1-dispatch", [before, b].map(observation => ({ observation })), excerpts) });
const proposal = (observation = wrong) => ({ version: 1, ref: 1, observation });

test("reviewer expectation cannot override same-scope evidence; conflicts are unconfirmed", () => {
  const valid = lockedDecision(run, draft(a), proposal(), excerpts);
  assert.equal(valid.disposition, "rejected");
  assert.equal(valid.observation.numerator, 72);
  assert.equal(valid.expected.numerator, 81);
  assert.equal(valid.lock.conclusionId, draft(a).conclusions[0].id);
  assert.equal(lockedDecision(run, draft(a), proposal(), [...excerpts, make(wrong)]).disposition, "unconfirmed");
  assert.equal(lockedDecision(run, draft(a), proposal(), [make(b)]).disposition, "unconfirmed");
  assert.equal(lockedDecision(run, draft(a), proposal({ ...wrong, window: "Q2" }), excerpts), undefined);
});

test("v2 replaces only the locked entry and its own citations, and the report retains sibling fields", () => {
  const original = draft();
  const { lock, observation, ref } = lockedDecision(run, original, proposal(), excerpts);
  const exchange = { lock, objection: { id: "question-a", observation, ref } };
  const edit = { conclusionId: lock.conclusionId, observation: a, refs: [1] };
  const patch = { replyTo: "question-a", edits: [edit, { conclusionId: original.conclusions[1].id, observation: { ...b, numerator: 27 }, refs: [1] }] };
  const result = applyLockedRepair(run, original, exchange, patch, excerpts);
  assert.equal(result.ignoredEdits, 1);
  assert.deepEqual(result.conclusions[0].observation, a);
  assert.deepEqual(result.conclusions[0].refs, [1]);
  assert.deepEqual(result.conclusions[1], original.conclusions[1]);
  const saved = lockedReportRows({ peerIssues: [{ lock, taskId: "draft" }],
    tasks: [{ id: "draft", attempts: [{ conclusions: result.conclusions }] }] }, excerpts);
  assert.match([...saved.values()][1].claim, /B.*90%/);
  assert.deepEqual([...saved.values()][1].refs, [2]);
  for (const edits of [[{ ...edit, observation: { ...a, window: "Q2" } }], [{ ...edit, refs: [2] }], [edit, edit]]) {
    assert.equal(applyLockedRepair(run, original, exchange, { ...patch, edits }, excerpts), undefined);
  }
  assert.equal(applyLockedRepair({ handoff: { evidence: [...evidence].reverse() } }, original, exchange, patch, excerpts), undefined);
});

test("approved explicit dependencies invalidate only matching custom totals", async () => {
  const { aggregateNeedsReview } = await import("./material-locked-repair.mjs");
  const first = { metric: "accuracy", unit: "rate", scope: "a", window: "Q1", numerator: 72, denominator: 90 };
  const group = { ...first, scope: "pilot_rollup", numerator: 144, denominator: 180 };
  const sample = (scope, window = "Q1") => ({ excerpt: "@labpilot-metric " + JSON.stringify({ ...first, scope, window }) });
  const declared = (scope, window, components) => ({ excerpt: "@labpilot-dep " + JSON.stringify({ metric: first.metric, unit: first.unit, scope, window, components }) });
  const approved = [sample("a"), sample("b"), sample("c"), sample("d"), declared("pilot_rollup", "Q1", ["a","b"]),
    declared("all", "Q1", ["c","d"])];
  assert.equal(aggregateNeedsReview(group, [first], approved), true);
  assert.equal(aggregateNeedsReview({ ...group, window: "Q2" }, [first], approved), false);
  assert.equal(aggregateNeedsReview({ ...group, scope: "all" }, [first], approved), false);
  assert.equal(aggregateNeedsReview(group, [first], [sample("a"), declared("pilot_rollup", "Q1", ["a","b"])]), false);
  assert.equal(aggregateNeedsReview({ ...group, scope: "total" }, [first], []), true);
});

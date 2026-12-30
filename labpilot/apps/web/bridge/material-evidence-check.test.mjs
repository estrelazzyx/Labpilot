import assert from "node:assert/strict";
import test from "node:test";
import { inspectMaterialClaim } from "./material-evidence-check.mjs";
const fields = { metric: "pass", unit: "rate", scope: "heldout", window: "2025q1", numerator: 16, denominator: 20 };
const observed = (...changes) => changes.map(change => ({ excerpt: "@labpilot-metric " + JSON.stringify({ ...fields, ...change }) }));
const compare = (updates, sources = observed({}), refs = [1]) => inspectMaterialClaim({ quotes: [], cautions: [],
  observation: { ...fields, causal: false, ...updates } }, refs, sources).check;

test("typed fields catch mismatched denominator, cohort, time, numerical value, and causal overreach", () => {
  for (const [updates, state] of [[{}, "fields_match"], [{ scope: "all" }, "sample_scope"], [{ window: "2025q2" }, "time_window"],
    [{ denominator: 30 }, "wrong_denominator"], [{ numerator: 15 }, "wrong_value"], [{ causal: true }, "no_causal_basis"],
    [{ metric: "runtime" }, "not_recorded"]]) assert.equal(compare(updates).state, state);
  const { state, refs } = compare({}, observed({}, { numerator: 14 }));
  assert.equal(state, "source_conflict");
  assert.deepEqual(refs, [1, 2], "Inspect the conflicting approved record even if the model omitted it");
  assert.equal(compare({}, [{ excerpt: "The held-out rate is 16/20." }]).state, "not_recorded");
});

test("exact unique quotation is persisted only as offsets; paraphrases and duplicates do not highlight", () => {
  const sources = [{ excerpt: "独立验证的通过数是16项。训练部分另计。" }];
  const inspection = text => inspectMaterialClaim({ quotes: [{ ref: 1, text }], cautions: ["sample"], observation: null }, [1], sources);
  const verified = inspection("通过数是16项");
  assert.equal(verified.highlights.length, 1);
  const { start, end } = verified.highlights[0];
  assert.equal(sources[0].excerpt.slice(start, end), "通过数是16项");
  assert.doesNotMatch(JSON.stringify(verified), /通过数/);
  assert.deepEqual(inspection("合成错误摘录").highlights, []);
  assert.throws(() => inspectMaterialClaim({ quotes: [{ ref: 2, text: "通过数是16项" }], cautions: [], observation: null },
    [1], sources), /索引/);
});

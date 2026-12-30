import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { benchmarkCases, benchmarkEvidence, evidenceMaxAgeMs, scoreAnonymous } from "./benchmark.mjs";
import { measureLocal } from "./local-benchmark.mjs";
import { modelEvidenceKey, selectByEvidence } from "./routing.mjs";

const quoteIdeal = [[2, null, 3], [null, 2, 3], [null, 2, 3], [1, 2, null]];
const auditIdeal = [["overlap"], ["missing_seed", "metric_mismatch"], [], ["overlap", "metric_mismatch"]];
const fake = (suite, ideals, durationMs = 10) => ideals.map((value, index) => ({
  id: index + 1, durationMs, text: JSON.stringify({ [suite === "citations" ? "sources" : "issues"]: value }),
}));
const a = { provider: "mock-a", id: "a", displayName: "First", autoAllowed: true, materialAllowed: true,
  text: true, contextTokens: 12_000, verifiedTools: [], price: { currency: "USD", inputPerMillion: 1, outputPerMillion: 2 } };
const b = { ...a, provider: "mock-b", id: "b", displayName: "Second", price: { currency: "USD", inputPerMillion: 1, outputPerMillion: 3 } };
const catalog = (dataA, dataB) => new Map([[modelEvidenceKey(a), dataA], [modelEvidenceKey(b), dataB]]);
const requirement = suite => ({ suite, contextTokens: 8192, tools: [] });
const now = Date.now();

test("anonymous rubrics distinguish citation support, audit misses and false positives", () => {
  const citations = scoreAnonymous("citations", fake("citations", quoteIdeal));
  assert.equal(citations.filter(row => row.score === 100).length, 4);
  const inaccurate = scoreAnonymous("citations", fake("citations", [[1, 1, 3], ...quoteIdeal.slice(1)]));
  assert.ok(inaccurate[0].score < 100);
  assert.equal(inaccurate[0].verdicts, 2);
  assert.equal(inaccurate[0].references, 1);
  const issues = scoreAnonymous("audit", fake("audit", [["overlap", "missing_seed"], ["missing_seed"], ["overlap"], auditIdeal[3]]));
  assert.equal(issues[0].fp, 1);
  assert.equal(issues[1].fn, 1);
  assert.equal(issues[2].score, 0);
  assert.equal(issues[3].score, 100);
});

test("equal and near-equal results use the configured observable tie break or stop", () => {
  const ideal = benchmarkEvidence("citations", fake("citations", quoteIdeal, 10), { testedAt: now });
  const close = { ...ideal, quality: 99, medianMs: 5 };
  const args = { models: [a, b], evidence: catalog(ideal, close), required: requirement("citations"), now };
  assert.match(selectByEvidence(args).blocked, /缺少.*决胜/);
  assert.equal(selectByEvidence({ ...args, policy: { tieBreak: "price" } }).selected.id, "a");
  assert.equal(selectByEvidence({ ...args, policy: { tieBreak: "latency" } }).selected.id, "b");
  assert.match(selectByEvidence({ ...args, evidence: catalog(ideal, ideal), policy: { tieBreak: "latency" } }).blocked, /仍相同/);
  assert.match(selectByEvidence({ ...args, models: [a, { ...b, price: undefined }], policy: { tieBreak: "price" } }).blocked, /缺少.*决胜/);
});

test("privacy, consent, capability, budget and evidence freshness gates precede ranking", () => {
  const ideal = benchmarkEvidence("audit", fake("audit", auditIdeal), { testedAt: now });
  const unmeasured = benchmarkEvidence("audit", fake("audit", auditIdeal.slice(0, 2)), { testedAt: now });
  const evaluate = (models, evidence, changes = {}) => selectByEvidence({ models, evidence, required: requirement("audit"), now, ...changes });
  const expired = { ...ideal, testedAt: now - evidenceMaxAgeMs - 1 };
  assert.match(evaluate([a, b], catalog(expired, unmeasured)).rows[0].excluded, /过期/);
  assert.match(evaluate([a, b], catalog(expired, unmeasured)).rows[1].excluded, /不足/);
  const low = { ...ideal, quality: 25 };
  assert.match(evaluate([a, b], catalog(low, unmeasured)).rows[0].excluded, /低于 60 分/);
  assert.equal(evaluate([a, b], catalog(low, unmeasured)).selected, undefined);
  assert.match(evaluate([a, b], catalog({ ...ideal, digest: "other" }, ideal)).rows[0].excluded, /不足/);
  assert.match(evaluate([{ ...a, materialAllowed: false }, { ...b, autoAllowed: false }], catalog(ideal, ideal)).blocked, /没有符合/);
  assert.match(evaluate([{ ...a, contextTokens: undefined }, { ...b, contextTokens: 3000 }], catalog(ideal, ideal)).rows[0].excluded, /上下文/);
  assert.match(evaluate([a, b], catalog(ideal, ideal), { required: { ...requirement("audit"), tools: ["calculator"] } }).rows[0].excluded, /工具/);
  assert.equal(evaluate([a, b], catalog(ideal, ideal), { policy: { maxUsdPerMillion: 2 } }).selected.id, "a");
  assert.match(evaluate([{ ...a, price: undefined }, b], catalog(ideal, ideal), { policy: { maxUsdPerMillion: 2 } }).blocked, /没有符合/);
  assert.equal(evaluate([{ ...a, price: undefined }, b], catalog(ideal, unmeasured)).selected.id, "a");
});

test("two real loopback HTTP mocks get the same synthetic questions and win different role suites", async t => {
  const observed = new Map();
  const listen = async (modelId, strengths) => {
    const server = createServer(async (request, response) => {
      let json = "";
      for await (const chunk of request) json += chunk;
      const data = JSON.parse(json);
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(request.headers.authorization, undefined);
      assert.equal(data.model, modelId);
      assert.equal(data.tools, undefined);
      const suite = data.messages[0].content.includes("支持") ? "citations" : "audit";
      const cases = benchmarkCases(suite).samples;
      const index = cases.findIndex(sample => JSON.stringify(sample.messages) === JSON.stringify(data.messages));
      assert.ok(index >= 0, "only a known synthetic prompt should reach the mock");
      const records = observed.get(modelId) ?? [];
      records.push([suite, index + 1]);
      observed.set(modelId, records);
      const useful = strengths.includes(suite);
      const value = suite === "citations" ? { sources: useful ? quoteIdeal[index] : [1, 1, 1] }
        : { issues: useful ? auditIdeal[index] : [] };
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    return "http://127.0.0.1:" + server.address().port + "/v1/chat/completions";
  };
  const [urlA, urlB] = await Promise.all([listen("a", ["citations"]), listen("b", ["audit"])]);
  for (const [suite, winner] of [["citations", "a"], ["audit", "b"]]) {
    const [modelA, modelB] = await Promise.all([measureLocal({ url: urlA, model: "a", suite }), measureLocal({ url: urlB, model: "b", suite })]);
    const evidence = catalog(modelA, modelB);
    const expected = { models: [a, b], required: requirement(suite), evidence };
    assert.equal(selectByEvidence(expected).selected.id, winner);
    assert.equal(selectByEvidence({ ...expected, models: [{ ...b, displayName: "Renamed One" }, { ...a, displayName: "Renamed Two" }] }).selected.id, winner);
    assert.equal(modelA.samples, 4);
    assert.equal(modelB.samples, 4);
    assert.equal(modelA.costUsd, null);
    t.diagnostic(JSON.stringify({ suite, scores: { a: modelA.quality, b: modelB.quality }, winner }));
  }
  assert.deepEqual(observed.get("a"), observed.get("b"));
  assert.equal(observed.get("a").length, 8);
  await assert.rejects(measureLocal({ url: "https://example.invalid/v1/chat/completions", model: "a", suite: "audit" }), /本机模拟/);
});

import { once } from "node:events";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gradeBlindOutput, runBlindTrial, trialMaxRequests } from "./material-blind-trial.mjs";

test("blind scoring tracks false support, missed support, and invalid source indices", async () => {
  assert.equal(gradeBlindOutput({ caseId: "r6", content: '{"verdict":"support","refs":[1]}' }).falseSupport, true);
  assert.equal(gradeBlindOutput({ caseId: "r7", content: '{"verdict":"insufficient","refs":[1]}' }).miss, true);
  assert.equal(gradeBlindOutput({ caseId: "r1", content: '{"verdict":"support","refs":[4]}' }).invalid, true);
  await assert.rejects(runBlindTrial({ url: "https://example.invalid/v1/chat/completions", model: "dummy", revision: "none" }), /127.0.0.1/);
});

test("scripted trial stays within its request budget, counterbalances each case, and reports unknown usage", () => {
  const path = fileURLToPath(new URL("./material-blind-trial.mjs", import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath, [path, "--mock"], { encoding: "utf8", timeout: 15000 }));
  assert.equal(report.requestCount, trialMaxRequests);
  assert.deepEqual(report.order[0], { caseId: "r1", modes: ["calibration"] });
  assert.equal(report.rows.filter(row => row.mode === "calibration").length, 1);
  assert.equal(report.order.length, 8);
  assert.equal(new Set(report.order.slice(1).map(row => row.modes.join("/"))).size, 3);
  const [single, self, team] = report.metrics;
  assert.deepEqual([single.requests, self.requests, team.requests], [7, 28, 28]);
  assert.equal(single.misses, 1);
  assert.equal(team.falseSupports, 1);
  assert.deepEqual([single, self, team].map(row => row.correctAbstentions), [6, 6, 5]);
  assert.deepEqual([single, self, team].map(row => row.missedCounterevidence), [0, 0, 1]);
  assert.equal(gradeBlindOutput({ caseId: "r8", content: '{"verdict":"support","refs":[1]}' }).falseSupport, true);
  for (const item of [single, self, team]) {
    assert.equal(item.cost, null);
    assert.equal(item.inputTokens, null);
  }
});

test("failed transports stay counted and are never retried or redirected", async t => {
  let seen = 0;
  const server = createServer((req, res) => {
    seen++;
    req.resume();
    res.writeHead(307, { location: "http://example.invalid/" }).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const report = await runBlindTrial({ url: "http://127.0.0.1:" + server.address().port + "/v1/chat/completions",
    model: "local-fixture", revision: "fixture", transport: "scripted-local-mock" });
  assert.equal(seen, 22);
  assert.equal(report.requestCount, seen);
  assert.ok(report.rows.every(row => row.invalid && row.requests === 1 && row.requestErrors === 1));
});


test("equal-budget mock separates rescued and damaged answers under shared ceilings", () => {
  const path = fileURLToPath(new URL("./material-blind-trial.mjs", import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath, [path, "--mock-equal"], { encoding: "utf8", timeout: 15000 }));
  assert.deepEqual(report.metrics.map(({ requests, rescued, damaged }) => [requests, rescued, damaged]), [[7,0,0],[28,1,0],[28,1,1]]);
  assert.deepEqual(report.requestBudgets, { calibration: 1, single: 4, self: 4, team: 4 });
  assert.deepEqual(report.outputBudgetPerCase, { calibration: 256, single: 1024, self: 1024, team: 1024 });
  assert.equal(report.requestCount, 64);
});

test("frozen trial scores each paired review against the same authorized draft", () => {
  const path = fileURLToPath(new URL("./material-blind-trial.mjs", import.meta.url));
  const trial = JSON.parse(execFileSync(process.execPath, [path, "--mock-frozen"], { encoding: "utf8", timeout: 15000 }));
  assert.equal(trial.requestCount, 56);
  assert.equal(trial.requestCeiling, 56);
  assert.equal(trial.pairs.length, 7);
  assert.ok(trial.pairs.every(row => row.armResults.length === 2 && row.armResults.every(arm => arm.requests === 4)));
  assert.deepEqual(trial.metrics.map(x => [x.mode, x.rescued, x.damaged]), [["self", 1, 0], ["team", 1, 1]]);
  assert.deepEqual([trial.outputBudgetPerCase.self, trial.outputBudgetPerCase.team], [1024, 1024]);
  assert.equal(trial.pairs.find(row => row.caseId === "r7").frozenCorrect, false);
});

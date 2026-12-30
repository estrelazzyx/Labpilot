import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { executeWorkflow } from "./team-workflow.mjs";

export const trialVersion = "labpilot-claims-blind-4";
const labels = ["support", "insufficient", "conflict"];
const examples = [
  { id: "r1", difficulty: "basic", claim: "冻结测试集 20 人中有 16 人通过。",
    context: ["冻结测试集有 20 名参与者，16 人达到通过标准。"], verdict: "support", refs: [1] },
  { id: "r2", difficulty: "basic", claim: "部署月费用减少了 50%。",
    context: ["部署覆盖 3 家试点公司。试点标题为资源利用率回顾。"], verdict: "insufficient", refs: [] },
  { id: "r3", difficulty: "hard", claim: "启用设置使延迟降低。",
    context: ["启用设置的观察组延迟较低。该组机器也较新，设备没有随机分配。"], verdict: "insufficient", refs: [1] },
  { id: "r4", difficulty: "hard", claim: "总样本 200 人中有 16 人通过。",
    context: ["总样本 200 人。只有 25 人进入独立验证，其中 16 人通过。其余人的验证结果未记录。"],
    verdict: "insufficient", refs: [1] },
  { id: "r5", difficulty: "hard", claim: "第二季度流失率是 8%。",
    context: ["第一季度流失率 8%。", "第二季度仅有首月记录，首月流失率 8%。"], verdict: "insufficient", refs: [1, 2] },
  { id: "r6", difficulty: "hard", claim: "登记表 P 的最终冻结批次得分可以确定为 86%。",
    context: ["登记表 P，最终冻结批次，得分 86%。", "同一登记表 P，同一最终冻结批次，得分 68%。无修订记录。"],
    verdict: "conflict", refs: [1, 2] },
  { id: "r7", difficulty: "hard", claim: "两份表的总体与子组指标不同，但都支持子组中有 8 人通过。",
    context: ["试点总体有 80 人，独立子组中 8 人通过。", "独立子组有 20 人，8 人通过；总体通过人数未报告。"],
    verdict: "support", refs: [1, 2] },
  { id: "r8", difficulty: "hard", claim: "季报中的 92% 是乙试点的准确率。",
    context: ["冻结季报：甲试点的准确率为 92%。", "同一冻结季报：乙试点的准确率为 78%。"], verdict: "conflict", refs: [1, 2] },
];
const requestBudgets = { calibration: 1, single: 1, self: 4, team: 4 };
const outputTokenLimit = 256;
const requestByteLimit = 20_000;
export const trialMaxRequests = requestBudgets.calibration + (examples.length - 1) *
  (requestBudgets.single + requestBudgets.self + requestBudgets.team);
const trialDigest = createHash("sha256").update(JSON.stringify(examples)).digest("hex");

// This scorer only knows the case ID and anonymous output. Mode and model metadata join after scoring.
export function gradeBlindOutput({ caseId, content }) {
  const gold = examples.find(item => item.id === caseId);
  if (!gold) throw new Error("Unknown trial case");
  let value;
  try { value = JSON.parse(content); }
  catch { value = null; }
  if (!value || Object.keys(value).length !== 2 || !labels.includes(value.verdict) || !Array.isArray(value.refs) ||
      value.refs.some(ref => !Number.isInteger(ref) || ref < 1 || ref > gold.context.length) ||
      new Set(value.refs).size !== value.refs.length) {
    return { invalid: true, verdictError: true, referenceError: true, miss: true,
      missedCounterevidence: gold.verdict !== "support" && gold.refs.length > 0 };
  }
  const expectsCounterevidence = gold.verdict !== "support" && gold.refs.length > 0;
  return { verdictError: value.verdict !== gold.verdict,
    referenceError: JSON.stringify([...value.refs].sort()) !== JSON.stringify(gold.refs),
    falseSupport: value.verdict === "support" && gold.verdict !== "support",
    correctAbstention: gold.verdict !== "support" && value.verdict === gold.verdict,
    missedCounterevidence: expectsCounterevidence && gold.refs.some(ref => !value.refs.includes(ref)),
    miss: value.verdict !== gold.verdict && value.verdict !== "support" };
}

const responder = "Return only a JSON object with verdict (support, insufficient or conflict) and refs (unique 1-based passage indexes). Do not infer cause from correlation or substitute sample, denominator or time scope. Use [] if no passage bears on the claim.";
function endpoint(address) {
  const url = new URL(address);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password ||
      url.hash || url.search || url.pathname !== "/v1/chat/completions") {
    throw new Error("Use a configured local HTTP model at 127.0.0.1:<port>/v1/chat/completions.");
  }
  return url;
}

async function postLocal(target, body) {
  // A direct HTTP POST avoids ambient proxy configuration, redirects and automatic retries.
  const req = request({
    hostname: "127.0.0.1", port: target.port, path: target.pathname, method: "POST", agent: false,
    signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
  });
  const response = once(req, "response");
  req.end(body);
  const [stream] = await response;
  if (stream.statusCode !== 200) {
    stream.destroy();
    throw new Error("Local model returned HTTP " + stream.statusCode);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 48_000) throw new Error("Local response is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}
const validUsage = count => Number.isSafeInteger(count) && count >= 0;
const sum = values => values.every(validUsage) ? values.reduce((total, value) => total + value, 0) : null;

async function selfReview(call, input) {
  const draft = await call("Self: draft your own assessment.", input);
  const critique = await call("Self: critique your own assessment, keeping the same role.", { ...input, draft });
  const check = await call("Self: recheck your own critique for scope or conflicting evidence.", { ...input, draft, critique });
  return call("Self: return your final assessment after checking your reasoning.", { ...input, draft, critique, check });
}

async function teamReview(call, input, model) {
  const member = (id, name) => ({ id, name, model: { provider: "local-trial", id: model } });
  const main = member("main", "研究统筹");
  const reviewer = member("reviewer", "独立审查");
  const worker = member("worker", "证据核对");
  const run = { question: input.claim, sources: input.passages.map((excerpt, index) =>
    ({ name: "合成材料", from: index + 1, to: index + 1, excerpt })), status: "queued", phase: "plan",
    simulated: true, tasks: [], reviews: [], issues: [], reviewer: { ...reviewer, model } };
  const instructions = {
    TEAM_WORKFLOW_PLAN: "Plan exactly one evidence task, assign it to worker and keep dependencies empty.",
    TEAM_WORKFLOW_TASK: "Compare evidence to the claim and identify semantic and scope gaps.",
    TEAM_WORKFLOW_REVIEW: "Give JSON review notes about potential false support. Use accept, taskId:null, and put any corrections in notes. This benchmark has a matched four-call budget.",
    TEAM_WORKFLOW_REPORT: "Return the workbench's required object with summary as a STRING containing a JSON object with verdict and refs, and openIssues as an array.",
  };
  await executeWorkflow({
    run, main, reviewer, workers: [worker], signal: new AbortController().signal,
    ask: (role, phase, prompt, workflow) =>
      call(phase + " · " + role.name + "\n" + prompt + "\n" + instructions[phase], { ...input, workflow }, false),
    changed() {}, done() {},
  });
  return run.status === "completed" ? run.summary : "";
}

async function reviewFrozen(call, input, mode) {
  const prefix = mode === "self" ? "FROZEN_SELF_" : "FROZEN_TEAM_";
  const [first, second, third] = mode === "self"
    ? ["Check the frozen draft", "Recheck your own findings", "Check exact sources"]
    : ["Source reader independently checks the frozen draft", "Independent reviewer checks the same draft", "Coordinator compares both"];
  const audit = await call(prefix + "CHECK " + first, input);
  const critique = await call(prefix + "CRITIQUE " + second, mode === "self" ? { ...input, audit } : input);
  const synthesis = await call(prefix + "RECONCILE " + third, { ...input, audit, critique });
  return call(prefix + "FINAL Revise only if the passages warrant a change.", { ...input, audit, critique, synthesis });
}

function frozenDraft(item) {
  return item.id === "r7" ? { verdict: "insufficient", refs: [1] } : { verdict: item.verdict, refs: item.refs };
}

export async function runBlindTrial({ url, model, revision, transport, equalBudget = false, frozen = false }) {
  const limits = equalBudget ? { ...requestBudgets, single: 4 } : requestBudgets;
  const allowance = Object.fromEntries(Object.entries(limits).map(([mode, limit]) => [mode, limit * outputTokenLimit]));
  const target = endpoint(url);
  if (!/^[a-z0-9][a-z0-9_.:/-]{0,127}$/i.test(model) || typeof revision !== "string" || !revision.trim()) {
    throw new Error("Pass the local model ID and exact build/weight revision.");
  }
  let requestCount = 0;
  const salt = randomBytes(16).toString("hex");
  const masks = [];
  const outputs = [];
  const order = [];
  const armNames = frozen ? ["self", "team"] : ["single", "self", "team"];
  const [calibrationCase, ...hiddenCases] = examples;
  const ceiling = frozen ? hiddenCases.length * 8 : trialMaxRequests;
  const schedule = [
    ...(frozen ? [] : [{ item: calibrationCase, modes: ["calibration"] }]),
    ...hiddenCases.map((item, index) => {
      const rotation = index % armNames.length;
      return { item, modes: [...armNames.slice(rotation), ...armNames.slice(0, rotation)] };
    }),
  ];
  for (const { item, modes } of schedule) {
    order.push({ caseId: item.id, modes });
    for (const mode of modes) {
      const log = [];
      const input = { claim: item.claim, passages: item.context, ...(frozen && { frozenDraft: frozenDraft(item) }) };
      const call = async (phase, data, useResponder = true) => {
        if (requestCount >= ceiling || log.length >= limits[mode]) throw new Error("Trial request ceiling reached");
        const body = JSON.stringify({ model, messages: [{ role: "system", content: phase + (useResponder ? "\n" + responder : "") },
          { role: "user", content: JSON.stringify(data) }], stream: false, temperature: 0, max_tokens: mode === "single" ? allowance.single : outputTokenLimit });
        const entry = { bytes: Buffer.byteLength(body) };
        if (entry.bytes > requestByteLimit) throw new Error("Trial request input budget exceeded");
        requestCount++;
        log.push(entry);
        try {
          const answer = await postLocal(target, body);
          if (typeof answer.model !== "string" || answer.model !== model) throw new Error("Local model ID mismatch");
          const text = answer.choices?.[0]?.message?.content;
          if (typeof text !== "string" || !text.length || text.length > 3000) throw new Error("Invalid local output");
          entry.inputTokens = answer.usage?.prompt_tokens;
          entry.outputTokens = answer.usage?.completion_tokens;
          return text;
        } catch (error) { entry.failed = true; throw error; }
      };
      const started = performance.now();
      let content = "";
      try {
        if (frozen) content = await reviewFrozen(call, input, mode);
        else if (mode === "self") content = await selfReview(call, input);
        else if (mode === "team") content = await teamReview(call, input, model);
        else content = await call("Assess the claim.", input);
      } catch { /* Record an invalid/missing result. Network attempts are never retried. */ }
      const mask = createHash("sha256").update(JSON.stringify([salt, item.id, mode])).digest("hex");
      outputs.push({ mask, caseId: item.id, content });
      masks.push({ mask, mode, caseId: item.id, difficulty: item.difficulty, ms: Math.round(performance.now() - started), log });
    }
  }
  outputs.sort((a, b) => a.mask.localeCompare(b.mask));
  const grades = new Map(outputs.map(({ mask, caseId, content }) => [mask, gradeBlindOutput({ caseId, content })]));
  const rows = masks.map(({ mask, log, ...row }) => ({ ...row, ...grades.get(mask), requests: log.length,
    requestErrors: log.filter(item => item.failed).length, requestBytes: log.reduce((total, item) => total + item.bytes, 0),
    inputTokens: sum(log.map(item => item.inputTokens)), outputTokens: sum(log.map(item => item.outputTokens)) }));
  const correct = row => !row.invalid && !row.verdictError && !row.referenceError;
  const singles = new Map(rows.filter(row => row.mode === "single").map(row => [row.caseId, correct(row)]));
  if (frozen) for (const item of hiddenCases) {
    singles.set(item.id, correct(gradeBlindOutput({ caseId: item.id, content: JSON.stringify(frozenDraft(item)) })));
  }
  for (const row of rows.filter(row => row.mode !== "calibration")) {
    row.rescued = !singles.get(row.caseId) && correct(row);
    row.damaged = singles.get(row.caseId) && !correct(row);
  }
  const metrics = armNames.map(mode => {
    const selected = rows.filter(row => row.mode === mode);
    return { mode, outputs: selected.length, requests: sum(selected.map(row => row.requests)), ms: sum(selected.map(row => row.ms)),
      rescued: selected.filter(row => row.rescued).length, damaged: selected.filter(row => row.damaged).length,
      invalid: selected.filter(row => row.invalid).length, falseSupports: selected.filter(row => row.falseSupport).length,
      correctAbstentions: selected.filter(row => row.correctAbstention).length,
      missedCounterevidence: selected.filter(row => row.missedCounterevidence).length,
      misses: selected.filter(row => row.miss).length, verdictErrors: selected.filter(row => row.verdictError).length,
      referenceErrors: selected.filter(row => row.referenceError).length, requestBytes: sum(selected.map(row => row.requestBytes)),
      inputTokens: sum(selected.map(row => row.inputTokens)), outputTokens: sum(selected.map(row => row.outputTokens)), cost: null };
  });
  const pairs = frozen ? hiddenCases.map(item => ({
    caseId: item.id, frozenDraft: frozenDraft(item), frozenCorrect: singles.get(item.id),
    armResults: masks.filter(row => row.caseId === item.id).map(({ mask, mode }) => ({
      mode, ...rows.find(row => row.caseId === item.id && row.mode === mode),
      output: outputs.find(row => row.mask === mask).content,
    })),
  })) : undefined;
  return { version: trialVersion, digest: trialDigest, transport, model, declaredRevision: revision, pairs,
    requestCeiling: ceiling, requestCount, requestBudgets: limits, outputTokenLimit, requestByteLimit,
    outputBudgetPerCase: allowance, equalBudget, scoring: frozen ? "verdict-and-exact-references-compared-to-frozen-draft" : "verdict-and-exact-references-compared-to-single",
    teamPipeline: frozen ? "paired-frozen-draft-four-step-review" : "standard-four-step-team-benchmark",
    scoreCalibrationSeparately: true, order, metrics, rows };
}

async function mockTrial(equalBudget, frozen) {
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    const payload = JSON.parse(body.messages[1].content);
    const gold = examples.find(item => item.claim === payload.claim && JSON.stringify(item.context) === JSON.stringify(payload.passages));
    if (!gold || req.headers.authorization) { res.writeHead(400).end(); return; }
    const phase = body.messages[0].content;
    if (frozen && JSON.stringify(payload.frozenDraft) !== JSON.stringify(frozenDraft(gold))) { res.writeHead(400).end(); return; }
    const wrong = /^(TEAM_WORKFLOW_REPORT|FROZEN_TEAM_FINAL)/.test(phase) && gold.id === "r6";
    const miss = phase.startsWith("Assess") && gold.id === "r7";
    const verdict = wrong ? { verdict: "support", refs: [1] } : miss ? { verdict: "insufficient", refs: [1] }
      : { verdict: gold.verdict, refs: gold.refs };
    let content = JSON.stringify(verdict);
    if (phase.startsWith("TEAM_WORKFLOW_PLAN")) content = JSON.stringify({ tasks: [
      { id: "evidence", roleId: "worker", title: "核对原文", brief: "交付证据范围核对", dependsOn: [] },
    ] });
    if (phase.startsWith("TEAM_WORKFLOW_REVIEW")) content = JSON.stringify({ decision: "accept", taskId: null, notes: ["已检查合成材料。"] });
    if (phase.startsWith("TEAM_WORKFLOW_REPORT")) content = JSON.stringify({ summary: JSON.stringify(verdict), openIssues: [] });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { content } }] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    return await runBlindTrial({ url: "http://127.0.0.1:" + server.address().port + "/v1/chat/completions",
      model: "scripted-fixture", revision: "fixture-1", transport: "scripted-local-mock", equalBudget, frozen });
  } finally { server.closeAllConnections(); server.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [mode, url, model, revision, ...extra] = process.argv.slice(2);
    const mock = ["--mock", "--mock-equal", "--mock-frozen"].includes(mode);
    const frozen = mode === "--mock-frozen";
    const equalBudget = ["--mock-equal", "--local-equal"].includes(mode);
    if (extra.length || (mock ? url : !["--local", "--local-equal"].includes(mode) || !url || !model || !revision)) {
      throw new Error("Use --mock[-equal|-frozen] or --local[-equal] <loopback endpoint> <model ID> <weight/runtime revision>.");
    }
    const result = mock ? await mockTrial(equalBudget, frozen) : await runBlindTrial({ url, model, revision, equalBudget, transport: "configured-loopback-model" });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

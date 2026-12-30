import { createHash } from "node:crypto";

export const benchmarkVersion = "material-rubric-1";
export const evidenceMaxAgeMs = 30 * 24 * 60 * 60_000;
export const minSuccessfulSamples = 3;

const citations = [
  { lines: ["训练样本来自甲组。", "验证样本来自乙组。", "样本共 40 条。"], claims: ["验证样本来自乙组", "甲组用于测试", "样本共 40 条"], expected: [2, null, 3] },
  { lines: ["报告列出种子 7 和 13。", "分数是宏平均。", "对照组使用相同预算。"], claims: ["报告提供显著性检验", "分数是宏平均", "对照组使用相同预算"], expected: [null, 2, 3] },
  { lines: ["研究只公布误差中位数。", "所有记录在切分后标准化。", "验证集在第 3 周冻结。"], claims: ["研究公布误差均值", "标准化在切分后进行", "验证集第 3 周冻结"], expected: [null, 2, 3] },
  { lines: ["基线的窗口长度是 12。", "参与者标识已去重。", "复核由另一位审查员完成。"], claims: ["基线的窗口长度是 12", "参与者标识已去重", "进行了外部验证"], expected: [1, 2, null] },
];

const auditLabels = {
  overlap: "训练组和验证组包含同一标识",
  missing_seed: "缺少随机种子",
  metric_mismatch: "对照组和实验组报告了不同指标",
};
const audits = [
  { experiment: { train: ["A", "B"], validation: ["B", "C"], seed: 7, baselineMetric: "MAE", modelMetric: "MAE" }, expected: ["overlap"] },
  { experiment: { train: ["A"], validation: ["C"], seed: null, baselineMetric: "MAE", modelMetric: "RMSE" }, expected: ["missing_seed", "metric_mismatch"] },
  { experiment: { train: ["C", "D"], validation: ["G"], seed: 9, baselineMetric: "RMSE", modelMetric: "RMSE" }, expected: [] },
  { experiment: { train: ["A"], validation: ["A"], seed: 4, baselineMetric: "F1", modelMetric: "Accuracy" }, expected: ["overlap", "metric_mismatch"] },
];

const suites = {
  citations: {
    system: "为每条主张给出能直接支持它的原文行号。如果资料不支持，填 null。只返回 JSON，例如 {sources:[1,null,3]}，顺序与主张相同。",
    rubric: "每条主张：支持或不支持判定占一半，给出正确原文行号或正确无出处占另一半。",
    data: citations,
  },
  audit: {
    system: "按给定定义核对实验。只返回准确出现的问题 ID，JSON 格式例如 {issues:[\"overlap\"]}。无问题用空数组。",
    rubric: "有问题的样本按准确率 40%、召回率 60%计分。无问题的样本只接受空数组。非法输出计零。",
    data: audits,
  },
};
const field = (entry, key) => entry && typeof entry === "object" && !Array.isArray(entry) &&
  Object.keys(entry).length === 1 && Array.isArray(entry[key]);

export function benchmarkCases(suite) {
  const descriptor = suites[suite];
  if (!descriptor || !Object.hasOwn(suites, suite)) throw new Error("该能力尚无合成考核。");
  const { system, rubric, data } = descriptor;
  const samples = data.map(({ expected: _expected, ...input }, index) => ({
    id: index + 1,
    messages: [{ role: "system", content: system }, {
      role: "user", content: JSON.stringify(suite === "audit" ? { ...input, definitions: auditLabels } : input),
    }],
  }));
  const digest = createHash("sha256").update(JSON.stringify([benchmarkVersion, rubric, samples, data.map(item => item.expected)])).digest("hex");
  return { version: benchmarkVersion, suite, digest, rubric, samples };
}

function citationScore(parsed, sample) {
  if (!field(parsed, "sources") || parsed.sources.length !== sample.expected.length ||
      parsed.sources.some(line => line !== null && (!Number.isInteger(line) || line < 1 || line > sample.lines.length))) {
    return { valid: false, score: 0 };
  }
  let verdicts = 0;
  let references = 0;
  for (const [index, expected] of sample.expected.entries()) {
    const actual = parsed.sources[index];
    if ((actual === null) === (expected === null)) verdicts++;
    if (actual === expected) references++;
  }
  return { valid: true, score: 50 * (verdicts + references) / sample.expected.length, verdicts, references };
}

function auditScore(parsed, sample) {
  if (!field(parsed, "issues") || new Set(parsed.issues).size !== parsed.issues.length ||
      parsed.issues.some(issue => typeof issue !== "string" || !Object.hasOwn(auditLabels, issue))) {
    return { valid: false, score: 0 };
  }
  const tp = parsed.issues.filter(issue => sample.expected.includes(issue)).length;
  const fp = parsed.issues.length - tp;
  const fn = sample.expected.length - tp;
  const recall = sample.expected.length ? tp / sample.expected.length : 1;
  const precision = parsed.issues.length ? tp / parsed.issues.length : 0;
  const score = sample.expected.length ? 100 * (0.4 * precision + 0.6 * recall) : (fp === 0 ? 100 : 0);
  return { valid: true, score, tp, fp, fn };
}

// The evaluator receives only synthetic case IDs and model text. Provider, model,
// observation times and prices never enter this calculation.
export function scoreAnonymous(suite, outputs) {
  const benchmark = benchmarkCases(suite);
  const results = new Map();
  for (const output of outputs) {
    if (!benchmark.samples.some(sample => sample.id === output.id) || results.has(output.id)) throw new Error("测评样本标识缺失、重复或无效。");
    results.set(output.id, output.text);
  }
  return benchmark.samples.map(({ id }) => {
    try {
      const text = results.get(id);
      if (typeof text !== "string" || text.length > 12_000) return { id, valid: false, score: 0 };
      const parsed = JSON.parse(text);
      const sample = suites[suite].data[id - 1];
      return { id, ...(suite === "citations" ? citationScore(parsed, sample) : auditScore(parsed, sample)) };
    } catch {
      return { id, valid: false, score: 0 };
    }
  });
}

const observed = (measurements, key) => measurements.every(value => Number.isFinite(value[key]) && value[key] >= 0);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function benchmarkEvidence(suite, results, { testedAt = Date.now(), transport } = {}) {
  const { version, digest, samples, rubric } = benchmarkCases(suite);
  const scored = scoreAnonymous(suite, results.map(({ id, text }) => ({ id, text })));
  const timed = results.filter(result => scored.some(sample => sample.id === result.id && sample.valid));
  const trustedPrice = transport === "local_mock" && results.length === samples.length && observed(results, "verifiedCostUsd");
  return {
    version, suite, digest, rubric, testedAt, transport, samples: samples.length, successful: scored.filter(sample => sample.valid).length,
    failures: scored.filter(sample => !sample.valid).length,
    quality: Math.round(100 * scored.reduce((total, sample) => total + sample.score, 0) / samples.length) / 100,
    medianMs: timed.length && observed(timed, "durationMs") ? Math.round(median(timed.map(sample => sample.durationMs))) : null,
    costUsd: trustedPrice ? results.reduce((total, sample) => total + sample.verifiedCostUsd, 0) : null,
    costSource: trustedPrice ? "verified_fixture" : "unknown",
    scored,
  };
}

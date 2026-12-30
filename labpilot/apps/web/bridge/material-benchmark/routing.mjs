import { benchmarkCases, evidenceMaxAgeMs, minSuccessfulSamples } from "./benchmark.mjs";

const margin = 2;
const minimumSyntheticQuality = 60;
const finite = value => Number.isFinite(value) && value >= 0;
const unitPrice = price => price?.currency === "USD" && finite(price.inputPerMillion) && finite(price.outputPerMillion)
  ? Math.max(price.inputPerMillion, price.outputPerMillion) : undefined;
const key = model => JSON.stringify([model.provider, model.id]);

function inspect(model, evidence, required, policy, now, benchmark) {
  if (model.autoAllowed !== true) return "未授权自动分配";
  if (model.materialAllowed !== true) return "未授权当前资料范围";
  if (model.available === false) return "当前配置中找不到该模型";
  if (model.text !== true) return "文本能力未知或不支持";
  if (!Number.isFinite(model.contextTokens) || model.contextTokens < required.contextTokens) return "上下文不足或未知";
  if (required.tools.some(tool => !Array.isArray(model.verifiedTools) || !model.verifiedTools.includes(tool))) return "必需工具未知或不支持";
  if (policy.maxUsdPerMillion !== undefined) {
    const price = unitPrice(model.price);
    if (price === undefined) return "已启用预算，但缺少可比价格";
    if (price > policy.maxUsdPerMillion) return "超过预算上限";
  }
  if (!evidence || evidence.version !== benchmark.version || evidence.digest !== benchmark.digest ||
      evidence.suite !== benchmark.suite || evidence.samples !== benchmark.samples.length ||
      !Number.isInteger(evidence.successful) || evidence.successful < minSuccessfulSamples ||
      evidence.successful + evidence.failures !== evidence.samples || !finite(evidence.quality) || evidence.quality > 100) {
    return "同版测评证据不足";
  }
  if (!finite(evidence.testedAt) || evidence.testedAt > now || now - evidence.testedAt > evidenceMaxAgeMs) return "测评已过期或时间无效";
  if (evidence.quality < minimumSyntheticQuality) return "本组合成题低于 " + minimumSyntheticQuality + " 分门槛";
}

export function selectByEvidence({ models, evidence, required, policy = {}, now = Date.now() }) {
  if (!Number.isSafeInteger(required?.contextTokens) || required.contextTokens < 1 ||
      !Array.isArray(required.tools) || required.tools.some(tool => typeof tool !== "string")) throw new Error("能力要求无效。");
  if ((policy.maxUsdPerMillion !== undefined && !finite(policy.maxUsdPerMillion)) ||
      (policy.tieBreak !== undefined && !["price", "latency"].includes(policy.tieBreak))) throw new Error("预算或决胜规则无效。");
  if (new Set(models.map(key)).size !== models.length) throw new Error("候选模型 ID 重复。");
  const benchmark = benchmarkCases(required.suite);
  const rows = models.map(model => {
    const measured = evidence.get(key(model));
    const excluded = inspect(model, measured, required, policy, now, benchmark);
    return { model: { provider: model.provider, id: model.id }, evidence: measured, excluded,
      breakValue: policy.tieBreak === "price" ? unitPrice(model.price) : policy.tieBreak === "latency" ? measured?.medianMs : undefined };
  });
  const eligible = rows.filter(item => !item.excluded);
  const best = Math.max(...eligible.map(item => item.evidence.quality));
  const close = eligible.filter(item => best - item.evidence.quality <= margin);
  const base = { suite: required.suite, version: benchmark.version, digest: benchmark.digest, margin, rows };
  if (close.length === 0) return { ...base, blocked: "没有符合硬门槛且具备有效同版测评证据的候选。" };
  if (close.length === 1) return { ...base, selected: close[0].model, rule: "quality" };
  if (!policy.tieBreak || close.some(row => !finite(row.breakValue))) {
    return { ...base, blocked: "质量差距位于两分内，缺少已设置且可比较的决胜数据。请补测或手选。" };
  }
  const low = Math.min(...close.map(row => row.breakValue));
  const winners = close.filter(row => row.breakValue === low);
  if (winners.length !== 1) return { ...base, blocked: "质量与决胜指标仍相同，请手动选择。" };
  return { ...base, selected: winners[0].model, rule: policy.tieBreak };
}

export const modelEvidenceKey = key;

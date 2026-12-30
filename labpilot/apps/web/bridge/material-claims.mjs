import { inspectMaterialClaim } from "./material-evidence-check.mjs";

export const materialClaimPrompt = [
  'Return JSON only: {"claims":[{"claim":"concise claim","assessment":"traceable|insufficient|conflict","refs":[1],"reason":"why the cited text is relevant or insufficient"}],"openIssues":["optional unresolved issue"]}.',
  "List 1–8 individual claims, each at most 360 characters, with a reason of at most 320 characters. Use the user's language.",
  "A locatable passage alone is not validation. Use traceable for an observation directly stated by the sources, not inferred causation. Use insufficient when evidence is missing or merely related, especially for causal claims. Use conflict when supplied records disagree, and reference both passages. Never invent a source or claim verified status.",
  "References must be unique 1-based integers indexing only the supplied excerpts. An insufficient claim may have no references. Put citations only in refs, and do not repeat the supplied passages verbatim.",
].join(" ");

export const materialClaimLabels = {
  traceable: "可定位原文 · 内容待核对",
  insufficient: "证据不足 · 模型判断，待核对",
  conflict: "疑似来源冲突 · 待核对",
};

const record = (entry, keys) => entry && typeof entry === "object" && !Array.isArray(entry) &&
  Object.keys(entry).length === keys.length && keys.every(key => Object.hasOwn(entry, key));
const text = (value, size) => typeof value === "string" && value.trim().length > 0 && value.length <= size && !value.includes("\0");

export function readMaterialClaims(report, sourceCount, approvedExcerpts) {
  if (!record(report, ["claims", "openIssues"]) || !Array.isArray(report.claims) || !report.claims.length ||
      report.claims.length > 8 || !Array.isArray(report.openIssues) || report.openIssues.length > 8 ||
      !report.openIssues.every(issue => text(issue, 500))) throw new Error("模型没有返回有效的逐条证据报告。");
  return report.claims.map(row => {
    const keys = ["claim", "assessment", "refs", "reason"];
    if (approvedExcerpts && row && Object.hasOwn(row, "inspection")) keys.push("inspection");
    if (!record(row, keys) || !text(row.claim, 360) ||
        !text(row.reason, 320) || !Object.hasOwn(materialClaimLabels, row.assessment) || !Array.isArray(row.refs) ||
        row.refs.length < ({ traceable: 1, insufficient: 0, conflict: 2 })[row.assessment] ||
        row.refs.length > sourceCount || new Set(row.refs).size !== row.refs.length ||
        row.refs.some(index => !Number.isInteger(index) || index < 1 || index > sourceCount)) {
      throw new Error("逐条报告含无法核对的引用或无效的证据类型。");
    }
    const inspection = approvedExcerpts && inspectMaterialClaim(row.inspection, row.refs, approvedExcerpts);
    return { claim: row.claim.trim(), assessment: row.assessment, refs: row.refs, reason: row.reason.trim(),
      ...(inspection && { inspection }) };
  });
}

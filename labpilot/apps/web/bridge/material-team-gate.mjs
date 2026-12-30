import { inspectMaterialClaim } from "./material-evidence-check.mjs";

export const counterevidencePrompt = [
  'Return JSON only: {"notes":["scope or evidence limitations"],"observations":[{"ref":1,"quote":"unique exact substring from the excerpt","observation":{"metric":"exact key","unit":"count|rate","scope":"exact key","window":"exact key","numerator":12,"denominator":20,"causal":false}}]}.',
  "Independently record up to eight observations relevant to the question. Compare all approved excerpts for scope, denominator and conflicts. Quote a short exact substring for each noncausal observation. Omit observations that are not directly stated or have unresolved conflicts. An empty list is valid.",
].join(" ");

export function readCounterevidence(items, excerpts) {
  if (!Array.isArray(items) || items.length > 8) return [];
  const counters = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object" || Object.keys(item).length !== 3) continue;
    const { ref, quote, observation } = item;
    if (!Number.isInteger(ref) || !excerpts[ref - 1]) continue;
    try {
      const inspected = inspectMaterialClaim({ quotes: [{ ref, text: quote }], cautions: [], observation }, [ref], excerpts);
      if (inspected?.check?.state === "fields_match" && inspected.check.refs.includes(ref) && inspected.highlights.length === 1) {
        const scope = [observation.metric, observation.unit, observation.scope, observation.window].join("/");
        if (seen.has(scope)) continue;
        seen.add(scope);
        const { start, end } = inspected.highlights[0];
        counters.push({ ref, start, end, observation });
      }
    } catch { /* Invalid evidence is ineligible. */ }
  }
  return counters;
}

const sameObservationScope = (a, b) => a && b &&
  [a,b].every(row => row.causal === false) &&
  ["metric", "unit", "scope", "window"].every(key => a[key] === b[key]);

function renderObservation(row, percentages) {
  const value = row.denominator === null ? row.numerator : row.numerator + "/" + row.denominator;
  if (percentages && row.denominator !== null) {
    const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 }).format(row.numerator / row.denominator);
    return row.scope + " · " + row.window + " · " + percent + "（" + value + "）";
  }
  return row.metric + "（" + row.scope + " · " + row.window + "）的原文记录为 " + value + "。";
}

export function settleMaterialTeam({ baseline, counters, corrections, excerpts, percentages = false }) {
  const decisions = [];
  // Re-resolve all sources before this function and validate the independently saved counterevidence again.
  const verified = readCounterevidence(counters.map(({ ref, start, end, observation }) => ({
    ref, observation, quote: excerpts[ref - 1]?.excerpt.slice(start, end),
  })), excerpts);
  const claims = baseline.map((row, index) => {
    const claimIndex = index + 1;
    const before = row.inspection?.observation;
    const state = row.inspection?.check?.state;
    const counter = verified.find(item => sameObservationScope(before, item.observation));
    if (row.assessment !== "conflict" && corrections.includes(claimIndex) && ["wrong_denominator", "wrong_value"].includes(state) &&
        counter) {
      const { observation, ref, start, end } = counter;
      const quote = excerpts[ref - 1].excerpt.slice(start, end);
      const inspection = inspectMaterialClaim({ quotes: [{ ref, text: quote }], cautions: [], observation }, [ref], excerpts);
      decisions.push({ claimIndex, outcome: "corrected" });
      return { claim: renderObservation(observation, percentages), assessment: "traceable", refs: [ref], inspection,
        reason: "独立审查引用的原文与基准数值不一致；仅采纳通过字段校验的更正。" };
    }
    if (state === "fields_match" && before?.causal === false && row.assessment === "traceable") {
      decisions.push({ claimIndex, outcome: "kept" });
      return { ...row, claim: renderObservation(before, percentages), reason: "保留与已批准记录一致的基准字段。" };
    }
    decisions.push({ claimIndex, outcome: "pending" });
    const conflict = state === "source_conflict" || row.assessment === "conflict";
    return { ...row, assessment: conflict ? "conflict" : "insufficient",
      reason: conflict ? (state === "source_conflict" ? "批准的资料存在冲突，当前无法采纳结论。"
        : "模型标记了疑似冲突，定性来源分歧待人工核对。") : "缺少满足规则的审查反证，基准判断仍待核实。" };
  });
  return { claims, decisions };
}

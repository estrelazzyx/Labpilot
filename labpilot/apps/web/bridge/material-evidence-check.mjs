import { handoffTextIssue } from "../src/agent/knowledge-wire.ts";

export const observationPrompt = [
  "For each claim also include optional inspection as an object with quotes, cautions, and observation.",
  'quotes: [{ "ref": 1, "text": "a unique exact short substring from that excerpt" }]. Copy only within quotes and only when it helps locate the evidence.',
  'cautions: an array of zero to five applicable labels: association, denominator, sample, window, conflict.',
  'observation: null or { "metric":"exact key","unit":"count|rate","scope":"exact sample key","window":"exact time window","numerator":12,"denominator":20,"causal":false }.',
  "Use an observation only when checking a numerical proposition against an @labpilot-metric record supplied in the excerpts. For count use denominator:null; for rate report integer numerator and denominator. The boolean causal states whether the proposition claims an effect. An exact match tests the structured fields only.",
].join(" ");

const record = (value, required) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === required.length && required.every(key => Object.hasOwn(value, key));
const key = value => typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,47}$/i.test(value);
const observedFields = ["metric", "unit", "scope", "window", "numerator", "denominator"];
const cautions = new Set(["association", "denominator", "sample", "window", "conflict"]);
const prefix = "@labpilot-metric ";

const checkLabels = {
  fields_match: "原文记录字段一致 · 主张仍待核对",
  sample_scope: "所引资料未覆盖核对字段的样本范围",
  time_window: "所引资料未覆盖核对字段的时间窗口",
  wrong_denominator: "原文记录的分母与核对字段不一致",
  wrong_value: "核对字段的数值与原文记录不一致",
  no_causal_basis: "记录只显示观测值，无法支持因果主张",
  source_conflict: "同范围同时间的原文记录互相冲突",
  not_recorded: "确认的摘录中没有匹配的结构化记录",
};

function validObservation(value) {
  return key(value.metric) && key(value.scope) && key(value.window) && Number.isSafeInteger(value.numerator) &&
    value.numerator >= 0 && (value.unit === "count" ? value.denominator === null
      : value.unit === "rate" && Number.isSafeInteger(value.denominator) && value.denominator > 0 && value.numerator <= value.denominator);
}

export function readRecordedObservations(sources) {
  return sources.flatMap(({ excerpt }, index) => {
    if (!excerpt.startsWith(prefix)) return [];
    try {
      const value = JSON.parse(excerpt.slice(prefix.length));
      return record(value, observedFields) && validObservation(value) ? [{ ...value, ref: index + 1 }] : [];
    } catch { return []; }
  });
}

function observationCheck(claim, observations) {
  const metric = observations.filter(row => row.metric === claim.metric && row.unit === claim.unit);
  const scoped = metric.filter(row => row.scope === claim.scope);
  const windowed = scoped.filter(row => row.window === claim.window);
  const refs = rows => rows.map(row => row.ref);
  if (!metric.length) return { state: "not_recorded", refs: [] };
  if (!scoped.length) return { state: "sample_scope", refs: refs(metric) };
  if (!windowed.length) return { state: "time_window", refs: refs(scoped) };
  if (new Set(windowed.map(row => JSON.stringify([row.numerator, row.denominator]))).size > 1) {
    return { state: "source_conflict", refs: refs(windowed) };
  }
  const evidence = windowed[0];
  const state = evidence.denominator !== claim.denominator ? "wrong_denominator"
    : evidence.numerator !== claim.numerator ? "wrong_value"
    : claim.causal ? "no_causal_basis" : "fields_match";
  return { state, refs: refs(windowed) };
}

export function inspectMaterialClaim(inspection, refs, sources) {
  if (inspection === undefined) return;
  if (!record(inspection, ["quotes", "cautions", "observation"]) || !Array.isArray(inspection.quotes) ||
      inspection.quotes.length > refs.length || !Array.isArray(inspection.cautions) || inspection.cautions.length > cautions.size ||
      new Set(inspection.cautions).size !== inspection.cautions.length || inspection.cautions.some(value => !cautions.has(value)) ||
      new Set(inspection.quotes.map(quote => quote?.ref)).size !== inspection.quotes.length) {
    throw new Error("逐条报告的核对字段无效。");
  }
  const highlights = inspection.quotes.flatMap(quote => {
    if (!record(quote, ["ref", "text"]) || !refs.includes(quote.ref) || typeof quote.text !== "string" ||
        quote.text.trim() !== quote.text || quote.text.length < 4 || quote.text.length > 240 || handoffTextIssue(quote.text)) {
      throw new Error("逐条报告的摘录索引或文本无效。");
    }
    const excerpt = sources[quote.ref - 1].excerpt;
    const start = excerpt.indexOf(quote.text);
    if (start < 0 || start !== excerpt.lastIndexOf(quote.text)) return [];
    return [{ ref: quote.ref, start, end: start + quote.text.length }];
  });
  const observation = inspection.observation;
  if (observation === null) return { highlights, cautions: inspection.cautions };
  if (!record(observation, [...observedFields, "causal"]) || !validObservation(observation) || typeof observation.causal !== "boolean") {
    throw new Error("逐条报告的结构化主张无效。");
  }
  const check = observationCheck(observation, readRecordedObservations(sources));
  return { highlights, cautions: inspection.cautions, observation, check: { ...check, label: checkLabels[check.state] } };
}

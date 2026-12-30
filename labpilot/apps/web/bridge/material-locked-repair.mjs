import { createHash } from "node:crypto";
import { inspectMaterialClaim, readRecordedObservations } from "./material-evidence-check.mjs";

const scopeFields = ["metric", "scope", "window", "unit"];
const numberFields = [...scopeFields, "numerator", "denominator", "causal"];
const key = observation => JSON.stringify(scopeFields.map(field => observation[field]));
const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const check = (observation, excerpts) => inspectMaterialClaim({ quotes: [], cautions: [], observation }, [], excerpts);
const exact = (value, reference) => value && reference && typeof value === "object" &&
  Object.keys(value).length === numberFields.length && numberFields.every(field => value[field] === reference[field]);
const values = row => row.denominator === null ? String(row.numerator) : row.numerator + "/" + row.denominator;
const format = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });

export function lockedConclusions(dispatchId, inspections, excerpts) {
  const rows = new Map();
  for (const inspection of inspections) {
    const row = inspection?.observation;
    if (!row || row.causal) continue;
    const scoped = key(row);
    if (!rows.has(scoped)) {
      const { check: verified } = check(row, excerpts);
      rows.set(scoped, { id: digest([dispatchId, scoped]), observation: row,
        refs: verified.state === "fields_match" ? verified.refs : [] });
    } else if (!exact(row, rows.get(scoped)?.observation)) {
      rows.set(scoped, null);
    }
  }
  return [...rows.values()].filter(Boolean);
}

export function lockedDecision(run, draft, proposal, excerpts) {
  const proposed = proposal.observation;
  if (!proposed || proposed.causal !== false || !Number.isInteger(proposal.ref) || !excerpts[proposal.ref - 1]) return;
  try { check(proposed, excerpts); } catch { return; }
  const prior = draft.conclusions?.find(row => key(row.observation) === key(proposed));
  if (!prior) return;
  // This range is copied from the accepted run, never from the reviewer's proposal.
  const approved = structuredClone(run.handoff.evidence);
  const lock = { conclusionId: prior.id, v1Id: draft.dispatchId, v1Version: proposal.version,
    scope: Object.fromEntries(scopeFields.map(field => [field, prior.observation[field]])),
    evidenceDigest: digest(approved), approved };
  const original = check(prior.observation, excerpts).check;
  const matching = ["fields_match", "wrong_value", "wrong_denominator"].includes(original.state)
    ? readRecordedObservations(excerpts).filter(row => original.refs.includes(row.ref)) : [];
  const proof = matching[0];
  const observation = proof && Object.fromEntries(numberFields.map(field => [field, field === "causal" ? false : proof[field]]));
  return { lock, prior, observation, ref: proof?.ref,
    disposition: original.state === "fields_match" ? "rejected" : proof ? "pending" : "unconfirmed",
    explanation: original.state === "fields_match" ? "同口径的批准原文支持 v1，保留 " + values(prior.observation) + "。"
      : proof ? "锁定范围内的原文记录为 " + values(observation) + "。"
        : original.state === "source_conflict" ? "锁定范围内的来源互相冲突。" : "锁定范围内没有足够的同口径证据。",
    expected: { numerator: proposed.numerator, denominator: proposed.denominator } };
}

export function applyLockedRepair(run, draft, exchange, result, excerpts) {
  const { lock, objection } = exchange;
  if (!lock || lock.v1Id !== draft.dispatchId || lock.evidenceDigest !== digest(run.handoff.evidence) ||
      result?.replyTo !== objection.id || !Array.isArray(result.edits) || result.edits.length > 4) return;
  const edits = result.edits.filter(edit => edit?.conclusionId === lock.conclusionId);
  if (edits.length !== 1) return;
  const [edit] = edits;
  if (Object.keys(edit).length !== 3 || !exact(edit.observation, objection.observation) ||
      !Array.isArray(edit.refs) || edit.refs.length !== 1 || edit.refs[0] !== objection.ref) return;
  const inspected = check(edit.observation, excerpts).check;
  if (inspected.state !== "fields_match" || !inspected.refs.includes(objection.ref)) return;
  const before = draft.conclusions?.find(row => row.id === lock.conclusionId);
  if (!before || key(before.observation) !== key(lock.scope)) return;
  return {
    conclusions: draft.conclusions.map(row => row.id === lock.conclusionId
      ? { ...row, observation: edit.observation, refs: [objection.ref] } : row),
    ignoredEdits: result.edits.length - 1,
  };
}

export function lockedReportRows(run, excerpts) {
  const ids = new Set(run.peerIssues?.filter(issue => issue.lock).map(issue => issue.taskId));
  if (run.researchExchange?.lock) ids.add(run.researchExchange.taskId);
  const rows = new Map();
  for (const task of run.tasks.filter(item => ids.has(item.id))) {
    for (const item of task.attempts.at(-1)?.conclusions ?? []) {
      const row = item.observation;
      const inspection = check(row, excerpts);
      const value = row.denominator === null ? values(row) : format.format(row.numerator / row.denominator) + "（" + values(row) + "）";
      const id = key(row);
      const previous = rows.get(id);
      if (previous && !exact(previous.inspection?.observation, row)) {
        rows.set(id, { claim: row.scope + " · " + row.window + " · " + row.metric,
          assessment: "insufficient", refs: [...new Set([...previous.refs, ...item.refs])],
          reason: "同口径的结构化交付互相冲突，留待核实。" });
        continue;
      }
      rows.set(id, { claim: row.scope + " · " + row.window + " · " + row.metric + " · " + value,
        assessment: inspection.check.state === "fields_match" ? "traceable"
          : inspection.check.state === "source_conflict" ? "conflict" : "insufficient",
        refs: item.refs, reason: "来自该任务保存的结构化结论。", inspection });
    }
  }
  return rows;
}

export const lockedScopeKey = key;


// Declared dependencies only invalidate a conclusion; they never authorize arithmetic.
export function aggregateNeedsReview(row, changed, excerpts = []) {
  if (!row) return false;
  const sameMeasure = item => item.scope !== row.scope && item.metric === row.metric &&
    item.window === row.window && item.unit === row.unit;
  const relevant = changed.filter(sameMeasure);
  if (!relevant.length) return false;

  const prefix = "@labpilot-dep ";
  const identifiers = /^[a-z0-9][a-z0-9_.-]{0,47}$/i;
  const records = readRecordedObservations(excerpts);
  const declarations = excerpts.flatMap(({ excerpt }) => {
    if (!excerpt.startsWith(prefix)) return [];
    try {
      const item = JSON.parse(excerpt.slice(prefix.length));
      if (!item || Object.keys(item).length !== 5 || key(item) !== key(row) ||
          !Array.isArray(item.components) || item.components.length < 2 || item.components.length > 24 ||
          new Set(item.components).size !== item.components.length ||
          item.components.some(scope => typeof scope !== "string" || !identifiers.test(scope) || scope === row.scope ||
            !records.some(record => record.scope === scope && sameMeasure(record)))) return [];
      return [item.components];
    } catch { return []; }
  });
  if (declarations.length) return declarations.some(components => relevant.some(item => components.includes(item.scope)));
  // Preserve existing conservative behavior for standard roll-up codes without a relationship.
  return /^(total|overall|aggregate|all|combined|pooled)$/i.test(row.scope);
}

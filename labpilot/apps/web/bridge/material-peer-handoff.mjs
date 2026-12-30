import { lockedDecision } from "./material-locked-repair.mjs";
import { createHash } from "node:crypto";
import { inspectMaterialClaim } from "./material-evidence-check.mjs";
import { handoffTextIssue } from "../src/agent/knowledge-wire.ts";
import { readCounterevidence } from "./material-team-gate.mjs";

const scopeFields = ["metric", "unit", "scope", "window"];
const usable = (value, limit) => typeof value === "string" && value.trim().length >= 4 &&
  value.length <= limit && !handoffTextIssue(value);
const fields = ["targetRoleId", "taskId", "dispatchId", "version", "question", "requestedChange", "ref", "quote", "observation"];
const numericValue = item => item.denominator === null ? String(item.numerator) : item.numerator + "/" + item.denominator;

export function peerHandoff(run, source, proposal, excerpts, clean) {
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) ||
      Object.keys(proposal).length !== fields.length || !fields.every(key => Object.hasOwn(proposal, key)) ||
      !usable(proposal.question, 240) || !usable(proposal.requestedChange, 240)) return;
  if (!source.dependsOn.includes(proposal.taskId) || source.roleId === proposal.targetRoleId) return;
  const target = run.tasks.find(task => task.id === proposal.taskId && task.roleId === proposal.targetRoleId && task.status === "done");
  const draft = target?.attempts.at(-1);
  if (!draft?.result || !draft.dispatchId || draft.dispatchId !== proposal.dispatchId ||
      target.attempts.length !== proposal.version) return;
  if (run.handoff?.teamEvidenceGate === 5) {
    const finding = lockedDecision(run, draft, proposal, excerpts);
    if (!finding) return;
    const { lock, prior, observation, ref, disposition, expected, explanation } = finding;
    const key = JSON.stringify([draft.dispatchId, lock.conclusionId]);
    const issueId = run.turn + ":peer:" + createHash("sha256").update(key).digest("hex");
    return { key, lock, expected, disposition, taskId: target.id, targetRoleId: target.roleId, sourceRoleId: source.roleId,
      author: target.name, reviewer: source.name, original: { version: proposal.version, text: draft.result, refs: prior.refs, observation: prior.observation },
      objection: { id: issueId, replyTo: draft.dispatchId, ref: ref ?? proposal.ref, text: explanation,
        question: clean(proposal.question, excerpts), requestedChange: clean(proposal.requestedChange, excerpts),
        observation: observation ?? prior.observation } };
  }
  const [counter] = readCounterevidence([{ ref: proposal.ref, quote: proposal.quote, observation: proposal.observation }], excerpts);
  if (!counter) return;
  const observations = draft.inspections ?? [draft.inspection];
  const prior = observations.find(item => item?.observation && !item.observation.causal &&
    ["wrong_value", "wrong_denominator"].includes(item.check?.state) &&
    scopeFields.every(key => item.observation[key] === counter.observation[key]));
  if (!prior) return;
  const before = prior.observation;
  const key = JSON.stringify([draft.dispatchId, ...scopeFields.map(field => before[field]),
    counter.observation.numerator, counter.observation.denominator]);
  const issueId = run.turn + ":peer:" + createHash("sha256").update(key).digest("hex");
  return { key, taskId: target.id, targetRoleId: target.roleId, sourceRoleId: source.roleId, author: target.name, reviewer: source.name,
    original: { version: proposal.version, text: draft.result, refs: draft.refs, observation: before },
    objection: { id: issueId, replyTo: draft.dispatchId, ref: counter.ref,
      text: "原文 [" + counter.ref + "] 记录为 " + numericValue(counter.observation) + "，当前交付为 " + numericValue(before) + "。",
      question: clean(proposal.question, excerpts), requestedChange: clean(proposal.requestedChange, excerpts), observation: counter.observation } };
}


export const peerIssueLabels = { pending: "待核实", revising: "返修中", awaiting: "等待验收",
  resolved: "已解决", rejected: "不采纳", unresolved: "仍未解决", unconfirmed: "无法确认" };

export function peerIssueSummary(issues) {
  return issues.map(({ objection, status }, index) => {
    const { metric, scope, window } = objection.observation;
    return "问题 " + (index + 1) + " " + metric + "/" + scope + "/" + window + " · " + peerIssueLabels[status];
  }).join("；");
}

export function validatePeerReceipt({ response, binding, issue, task, roleId, excerpts, clean }) {
  const original = task.attempts[binding.v1Version - 1];
  const revision = task.attempts[binding.v2Version - 1];
  if (binding.issueId !== issue.objection.id || binding.taskId !== issue.taskId ||
      binding.reviewerId !== issue.sourceRoleId || roleId !== issue.sourceRoleId || task.roleId !== issue.targetRoleId ||
      task.attempts.length !== binding.v2Version || binding.v2Version !== binding.v1Version + 1 ||
      original?.dispatchId !== binding.v1Id || revision?.dispatchId !== binding.v2Id ||
      !revision?.result || revision.previousDispatchId !== binding.v1Id || revision.issueId !== binding.issueId ||
      binding.v1Id !== issue.objection.replyTo) return;
  const keys = ["binding", "verdict", "reason", "refs"];
  if (!response || typeof response !== "object" || Object.keys(response).length !== keys.length ||
      !keys.every(key => Object.hasOwn(response, key)) ||
      !response.binding || Object.keys(response.binding).length !== Object.keys(binding).length ||
      !Object.keys(binding).every(key => response.binding[key] === binding[key]) ||
      !["resolved", "unresolved", "unconfirmed"].includes(response.verdict) ||
      !usable(response.reason, 260) || !Array.isArray(response.refs) ||
      response.refs.length > excerpts.length || new Set(response.refs).size !== response.refs.length ||
      !response.refs.every(ref => Number.isInteger(ref) && ref > 0 && ref <= excerpts.length)) return;
  const { observation, ref } = issue.objection;
  const locked = issue.lock && revision.conclusions?.find(row => row.id === issue.lock.conclusionId);
  if (issue.lock && (binding.conclusionId !== issue.lock.conclusionId || binding.evidenceDigest !== issue.lock.evidenceDigest ||
      !locked || issue.lock.v1Id !== binding.v1Id || issue.lock.v1Version !== binding.v1Version)) return;
  const current = locked?.observation ?? revision.inspection?.observation;
  if (response.verdict === "resolved") {
    if (!current || !Object.keys(observation).every(key => observation[key] === current[key]) ||
        !(locked?.refs ?? revision.refs)?.includes(ref) || !response.refs.includes(ref) || !excerpts[ref - 1]) return;
    const verified = inspectMaterialClaim({ quotes: [], cautions: [], observation: current }, [ref], excerpts)?.check;
    if (verified?.state !== "fields_match" || !verified.refs.includes(ref)) return;
  }
  return { verdict: response.verdict, reason: clean(response.reason, excerpts), refs: response.refs };
}

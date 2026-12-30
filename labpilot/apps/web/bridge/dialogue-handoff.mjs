import { createHash, randomUUID } from "node:crypto";
import { cleanWorkText } from "./project-work.mjs";
import { evidenceUnavailable, readWorkflowEvidence, workflowEvidenceLibrary } from "./workflow-evidence.mjs";
import { handoffWorkflowRoles } from "./team-workflow.mjs";
import { handoffCredentialWarning, handoffTextIssue } from "../src/agent/knowledge-wire.ts";

const maxExcerpt = 1200;
const maxRequirements = 600;
const targetId = (teamId, chatId) => JSON.stringify([teamId, chatId]);
const digest = items => createHash("sha256").update(JSON.stringify(items)).digest("hex");

export function markHandoffSources(project, path, messages) {
  const sources = new Map();
  if (!path || !Array.isArray(messages)) return sources;
  let plain = false;
  let candidate;
  const finish = () => {
    if (plain && candidate) {
      const { message, text, index } = candidate;
      const ref = digest([project, path, message.timestamp, index, text]);
      message.dialogueHandoffRef = ref;
      sources.set(ref, text);
    }
    candidate = undefined;
  };
  for (let index = Math.max(0, messages.length - 100); index < messages.length; index++) {
    const message = messages[index];
    delete message.dialogueHandoffRef;
    if (message.role === "user") {
      finish();
      plain = Array.isArray(message.content) && message.content.length > 0 &&
        message.content.every(part => part.type === "text" && typeof part.text === "string" && !part.text.startsWith("LABPILOT_KNOWLEDGE_V1"));
    } else if (message.role === "assistant" && plain) {
      const parts = Array.isArray(message.content) ? message.content : [];
      if (message.stopReason !== "stop" || message.errorMessage || parts.some(part => !["text", "thinking", "redactedThinking"].includes(part.type))) {
        plain = false;
      } else {
        const text = parts.filter(part => part.type === "text").map(part => part.text).join("");
        candidate = handoffTextIssue(text) ? undefined : { message, text, index };
      }
    } else if (message.role === "toolResult" || message.role === "bashExecution") {
      plain = false;
    }
  }
  finish();
  return sources;
}

export function prepareDialogueHandoff(store, project, sourceSession, sourceRef, sources, previews, models = [], knowledge) {
  const text = sources.get(sourceRef);
  if (!text) throw new Error("当前普通对话没有可验证的完整文本回复。");
  if (handoffTextIssue(text)) throw new Error(handoffCredentialWarning);
  const now = Date.now();
  for (const [id, item] of previews) if (item.expires <= now) previews.delete(id);
  if (previews.size >= 24) previews.delete(previews.keys().next().value);
  const ticket = randomUUID();
  const evidenceTargets = new Map();
  const targets = store.list(project).flatMap(team => {
    const chats = store.chats(project, team.id).filter(chat => !chat.private && !chat.archived).map(({ id, title }) => {
      if (!models.length) return { id, title, workflow: false };
      const chat = store.chat(project, team.id, id);
      const roles = handoffWorkflowRoles(chat, models);
      const library = roles && workflowEvidenceLibrary(store, knowledge, project, chat);
      if (library) evidenceTargets.set(targetId(team.id, id), JSON.stringify(roles));
      const eligible = roles ? new Set([chat.snapshot.main.id, roles.reviewerId, ...roles.workerIds]) : undefined;
      const recipients = eligible && [chat.snapshot.main, ...chat.snapshot.roles].filter(member => eligible.has(member.id)).map(member => member.name);
      return { id, title, workflow: Boolean(roles), evidenceLibrary: library?.name, recipients };
    });
    return chats.length ? [{ id: team.id, name: team.name, chats }] : [];
  });
  previews.set(ticket, { project, sourceSession, sourceRef, expires: now + 10 * 60_000, evidenceTargets, evidenceOptions: new Map() });
  return { ticket, project, targets };
}

export function searchDialogueHandoffEvidence(service, project, sourceSession, command, sources, previews) {
  const allowed = new Set(["type", "id", "ticket", "teamId", "chatId", "query"]);
  const { ticket, teamId, chatId, query } = command;
  const preview = typeof ticket === "string" && previews.get(ticket);
  if (Object.keys(command).some(key => !allowed.has(key)) || typeof chatId !== "string" || typeof teamId !== "string" ||
      !preview || preview.project !== project || preview.sourceSession !== sourceSession || preview.expires <= Date.now() ||
      !sources.has(preview.sourceRef) || !preview.evidenceTargets.has(targetId(teamId, chatId))) {
    throw new Error("请重新预览，并选择有可用知识库的研究群聊。");
  }
  const chat = service.store.chat(project, teamId, chatId);
  const library = !chat.archived && workflowEvidenceLibrary(service.store, service.knowledge, project, chat);
  if (!library) throw new Error(evidenceUnavailable);
  const candidates = service.knowledge.handoffEvidence(project, library.id, query);
  return candidates.map(({ reference, source }) => {
    const id = randomUUID();
    if (preview.evidenceOptions.size >= 40) preview.evidenceOptions.delete(preview.evidenceOptions.keys().next().value);
    preview.evidenceOptions.set(id, { teamId, chatId, reference });
    return { id, ...source };
  });
}

export function sendDialogueHandoff(service, project, sourceSession, command, sources, previews, models = []) {
  const allowed = new Set(["type", "id", "ticket", "teamId", "chatId", "excerpt", "mode", "requirements", "taskTitle", "evidenceIds"]);
  const { ticket, teamId, chatId, excerpt, mode = "discussion", requirements = "", taskTitle = "", evidenceIds = [] } = command;
  if (!["workflow", "discussion"].includes(mode) || typeof requirements !== "string" ||
      requirements.length > maxRequirements || (mode === "discussion" && (command.requirements !== undefined || command.taskTitle !== undefined))) {
    throw new Error("工作流交付要求须为 600 字以内的纯文本。");
  }
  if (!Array.isArray(evidenceIds) || evidenceIds.length > 2 || new Set(evidenceIds).size !== evidenceIds.length ||
      evidenceIds.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) ||
      (mode === "discussion" && command.evidenceIds !== undefined)) throw new Error("请选择至多两段本次工作流预览过的证据。");
  const instructions = requirements.trim();
  const title = taskTitle === "" ? "" : cleanWorkText(taskTitle, 80);
  if (/[\r\n]/.test(title)) throw new Error("任务标题须为一行。");
  const requirementIssue = instructions ? handoffTextIssue(instructions) : undefined;
  if (requirementIssue === "credential") throw new Error(handoffCredentialWarning);
  if (requirementIssue) throw new Error("工作流交付要求须为纯文本。");
  const issue = typeof excerpt === "string" && excerpt.length <= maxExcerpt ? handoffTextIssue(excerpt) : "unsupported";
  if (issue === "credential") throw new Error(handoffCredentialWarning);
  if (Object.keys(command).some(key => !allowed.has(key)) || typeof ticket !== "string" ||
      !/^[0-9a-f-]{36}$/.test(ticket) || issue) {
    throw new Error("交接只接受确认过的一段纯文本（最多 1200 字）。");
  }
  const key = digest(mode === "workflow" ? [project, sourceSession, teamId, chatId, excerpt, mode, instructions, ...(title ? [title] : []), ...(evidenceIds.length ? [evidenceIds] : [])]
    : [project, sourceSession, teamId, chatId, excerpt]);
  const view = { kind: "team", project, teamId, chatId };
  const existing = service.store.dialogueHandoff(ticket);
  if (existing) {
    if (existing.fingerprint !== key) throw new Error("此交接已经发送，目标或摘录不能变更。");
    return { turn: existing.turn, messageId: existing.message, view, mode };
  }
  const prior = previews.get(ticket);
  const source = prior && sources.get(prior.sourceRef);
  if (!prior || prior.expires < Date.now() || prior.project !== project || prior.sourceSession !== sourceSession ||
      !source?.includes(excerpt)) {
    throw new Error("预览已失效，或摘录并非当前回复中的连续纯文本。请重新选择。");
  }
  if (handoffTextIssue(source)) throw new Error(handoffCredentialWarning);
  const chat = service.store.chat(project, teamId, chatId);
  if (chat.private || chat.archived) throw new Error("仅可交给当前项目中未归档的团队群聊。");
  const receipt = { ticket, fingerprint: key };
  let result;
  if (mode === "workflow") {
    const participants = handoffWorkflowRoles(chat, models);
    if (!participants) throw new Error("此群聊当前缺少可用的主 Agent、独立审查或执行角色。请重新选择。");
    const evidence = evidenceIds.map(id => {
      const selected = prior.evidenceOptions.get(id);
      if (!selected || selected.teamId !== teamId || selected.chatId !== chatId ||
          prior.evidenceTargets.get(targetId(teamId, chatId)) !== JSON.stringify(participants) ||
          !readWorkflowEvidence(service.store, service.knowledge, project, chat, selected.reference)) throw new Error(evidenceUnavailable);
      return selected.reference;
    });
    if (new Set(evidence.map(ref => ref.documentId + "/" + ref.from + "/" + ref.textDigest)).size !== evidence.length) {
      throw new Error("请勿重复选择同一段证据。");
    }
    const text = "普通对话摘录\n" + excerpt + (instructions ? "\n\n交付要求\n" + instructions : "");
    result = service.startWorkflow(project, chat, { text, ...participants, skills: [] }, {
      handoff: { excerpt, requirements: instructions, ...(title ? { title } : {}), ...(evidence.length ? { evidence } : {}) }, receipt,
    });
  } else {
    result = service.startScopedTurn(project, chat, "请核对用户选中的普通对话摘录，指出证据缺口和下一步。", {
      discuss: true, scopedContext: { dialogueExcerpt: excerpt }, metadata: { kind: "user", name: "你", text: excerpt, dialogueHandoff: true }, receipt,
    });
  }
  previews.delete(ticket);
  return { ...result, view, mode };
}

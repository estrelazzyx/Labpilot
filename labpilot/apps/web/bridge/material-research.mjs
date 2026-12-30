import { createHash, randomUUID } from "node:crypto";
import { cleanWorkText } from "./project-work.mjs";
import { reviewerProfiles } from "./team-workflow.mjs";
import { evidenceUnavailable, readWorkflowEvidence, workflowEvidenceLibrary } from "./workflow-evidence.mjs";

import { manualAssignments, planResearch, routeInput, scoreRequirements } from "./material-routing.mjs";

export const roster = team => [team.main, ...team.roles];
export const modelKey = model => JSON.stringify([model.provider, model.id]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = input => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const materialTtl = 10 * 60_000;

function targets(service, project, models, group) {
  return service.store.list(project).flatMap(team => {
    if (!team.library || (group && team.id !== group.teamId)) return [];
    const auto = new Set(team.roles.filter(role => team.materialResearch?.autoRoleIds.includes(role.id) && !role.model.provider && !role.model.id).map(role => role.id));
    const memberKey = item => roster(item).map(role => [role.id, role.profile, auto.has(role.id) ? "auto" : modelKey(role.model)]);
    const signature = JSON.stringify(memberKey(team));
    const eligible = service.store.chats(project, team.id).filter(chat => !chat.private && !chat.archived && chat.role === "main" && (!group || chat.id === group.chatId));
    const chat = eligible.map(item => service.store.chat(project, team.id, item.id)).find(item =>
      item.snapshot.library?.id === team.library.id && JSON.stringify(memberKey(item.snapshot)) === signature);
    if (!chat) return [];
    const library = workflowEvidenceLibrary(service.store, service.knowledge, project, chat);
    const reviewers = chat.snapshot.roles.filter(role => reviewerProfiles.includes(role.profile));
    const workers = chat.snapshot.roles.filter(role => !reviewerProfiles.includes(role.profile));
    if (!library || reviewers.length !== 1 || !workers.length || workers.length > 6) return [];
    const route = routeInput(team, chat, models);
    return [{ team, chat, library, route, signature: digest([signature, route.signature]), routes: manualAssignments(route), blocked: route.blocked,
      workers: workers.map(role => role.id), reviewer: reviewers[0].id }];
  });
}

function previewTarget(target) {
  return { teamId: target.team.id, team: target.team.name, chat: target.chat.title, routes: target.routes, blocked: target.blocked, singleBlocked: !target.route.fixedIdentities.main ? "主 Agent 的模型不可用。" : undefined, ...(target.route.automatic.length ? { planner: target.route.planner, automatic: target.route.automatic.map(role => role.name) } : {}) };
}

export async function materialResearch(service, project, origin, command, previews, models, group) {
  const supported = { desktop_material_options: [], desktop_material_preview: ["teamId", "documentId", "question", "mode"], desktop_material_submit: ["ticket"], desktop_material_plan: ["ticket"] };
  const fields = supported[command.type];
  if (!fields || Object.keys(command).some(key => !["type", "id", ...fields].includes(key))) {
    throw new Error("资料研究请求含有多余字段。");
  }

  if (command.type === "desktop_material_submit" || command.type === "desktop_material_plan") {
    const { ticket } = command;
    if (typeof ticket !== "string" || !uuid.test(ticket)) throw new Error("请重新预览资料研究。");
    const fingerprint = digest(["material", project, origin, ticket]);
    const receipt = service.store.dialogueHandoff(ticket);
    if (receipt && command.type === "desktop_material_submit") {
      if (receipt.fingerprint !== fingerprint) throw new Error("本次确认不属于当前会话。");
      const target = service.store.publicMessageDestination(project, receipt.message);
      if (!target) throw new Error("任务当前不可访问。");
      return { turn: receipt.turn, view: { kind: "team", project, ...target } };
    }
    const preview = previews.get(ticket);
    if (!preview || preview.project !== project || preview.origin !== origin || Date.now() >= preview.expires) {
      throw new Error("预览已过期或不属于当前对话。");
    }
    const target = targets(service, project, models, group).find(item => item.team.id === preview.teamId && item.chat.id === preview.chatId);
    if (!target || target.signature !== preview.signature || target.library.id !== preview.references[0].libraryId) throw new Error("团队配置或资料权限已变更，请重新预览。");
    if (preview.mode === "team" && target.blocked) throw new Error(target.blocked);
    if (!preview.references.every(ref => readWorkflowEvidence(service.store, service.knowledge, project, target.chat, ref))) {
      throw new Error(evidenceUnavailable);
    }
    if (command.type === "desktop_material_plan") {
      if (preview.mode !== "team" || !target.route.automatic.length) throw new Error("本轮使用手动模型。");
      preview.plan ??= planResearch(service, project, target, preview.question).then(routing => {
        preview.routing = routing;
        return routing;
      });
      return preview.plan;
    }
    if (!preview.routing || preview.routing.blocked) throw new Error("请先完成能力评分并核对发送范围。");
    if (preview.routing.decisions && JSON.stringify(preview.routing) !== JSON.stringify(
      scoreRequirements(service, target, preview.routing.decisions.map(decision => decision.required)))) throw new Error("测评记录已变化，请重新预览。");
    const result = service.startWorkflow(project, target.chat, { text: preview.question, workerIds: target.workers, reviewerId: target.reviewer, skills: [] }, {
      handoff: { material: true, materialMode: preview.mode, materialClaimsVersion: 2, ...(preview.mode === "team" && { teamEvidenceGate: group ? 5 : 1 }), title: "资料研究", excerpt: "", requirements: "", evidence: preview.references },
      receipt: { ticket, fingerprint }, materialRouting: preview.routing,
    });
    previews.delete(ticket);
    return { turn: result.turn, view: { kind: "team", project, teamId: target.team.id, chatId: target.chat.id } };
  }

  const teams = targets(service, project, models, group);
  if (command.type === "desktop_material_options") {
    const result = new Map();
    for (const target of teams) for (const doc of service.knowledge.currentDocuments(project, target.library.id)) {
      if (!result.has(doc.id)) result.set(doc.id, { ...doc, library: target.library.name, targets: [] });
      result.get(doc.id).targets.push(previewTarget(target));
    }
    return [...result.values()];
  }
  const mode = command.mode ?? "team";
  if (!["single", "team"].includes(mode) || (group && mode !== "team")) throw new Error("请选择一种研究方式。");
  const question = cleanWorkText(command.question, 600);
  const target = teams.find(item => item.team.id === command.teamId);
  if (!target || !service.knowledge.currentDocuments(project, target.library.id).some(doc => doc.id === command.documentId)) throw new Error(evidenceUnavailable);
  if (mode === "team" && target.blocked) throw new Error(target.blocked);
  if (mode === "single" && !target.route.fixedIdentities.main) throw new Error("主 Agent 的模型不可用。");
  const hits = service.knowledge.handoffEvidence(project, target.library.id, question, command.documentId, command.mode ? 4 : 1);
  if (!hits.length) return { empty: true };
  const now = Date.now();
  for (const [id, preview] of previews) if (preview.expires <= now) previews.delete(id);
  if (previews.size >= 24) previews.delete(previews.keys().next().value);
  const ticket = randomUUID();
  previews.set(ticket, { project, origin, teamId: target.team.id, chatId: target.chat.id, references: hits.map(hit => hit.reference), mode,
    signature: target.signature, question, expires: now + materialTtl,
    routing: mode === "single" ? { assignments: target.routes.filter(route => route.roleId === "main"), identities: { main: target.route.fixedIdentities.main } }
      : target.route.automatic.length ? undefined : { assignments: target.routes, identities: target.route.fixedIdentities } });
  return { ticket, source: hits[0].source, sources: hits.map(hit => hit.source), question, target: previewTarget(target), mode };
}

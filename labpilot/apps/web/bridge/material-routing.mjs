import { createHash } from "node:crypto";
import { measureLocal } from "./material-benchmark/local-benchmark.mjs";
import { modelEvidenceKey, selectByEvidence } from "./material-benchmark/routing.mjs";

const fields = (value, names) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(field => names.includes(field));
const profileSuite = { "paper-analyst": "citations", "experiment-designer": "audit", "independent-reviewer": "audit" };
const modelPair = ({ provider, id }) => ({ provider, id });
const price = value => Number.isFinite(value) && value >= 0;
const scopes = ["citations", "audit"];

export function normalizeResearchRouting(value, members) {
  if (value === undefined) return;
  if (!fields(value, ["autoRoleIds", "models", "tieBreak", "maxUsdPerMillion"]) ||
      !Array.isArray(value.autoRoleIds) || new Set(value.autoRoleIds).size !== value.autoRoleIds.length ||
      value.autoRoleIds.some(id => !members.some(member => member?.id === id)) ||
      !Array.isArray(value.models) || value.models.length > 12 ||
      value.models.some(model => !fields(model, ["provider", "id", "price"]) ||
        typeof model.provider !== "string" || !/^[\w][\w.-]{0,79}$/.test(model.provider) ||
        typeof model.id !== "string" || !/^[\w][\w:./-]{0,159}$/.test(model.id) ||
        (model.price !== undefined && (!fields(model.price, ["currency", "inputPerMillion", "outputPerMillion"]) ||
          model.price.currency !== "USD" || !price(model.price.inputPerMillion) || !price(model.price.outputPerMillion)))) ||
      new Set(value.models.map(modelEvidenceKey)).size !== value.models.length ||
      (value.tieBreak !== undefined && !["price", "latency"].includes(value.tieBreak)) ||
      (value.maxUsdPerMillion !== undefined && !price(value.maxUsdPerMillion))) {
    throw new Error("资料研究的角色、候选或预算配置无效。");
  }
  return value;
}

export class MaterialMeasurements {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS material_measurements (
      team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, model TEXT NOT NULL, suite TEXT NOT NULL,
      identity TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(team,model,suite)
    )`);
  }

  save(team, model, identity, evidence) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const put = this.db.prepare(`INSERT INTO material_measurements VALUES (?,?,?,?,?)
        ON CONFLICT(team,model,suite) DO UPDATE SET identity=excluded.identity,evidence=excluded.evidence`);
      for (const item of evidence) put.run(team, modelEvidenceKey(model), item.suite, identity, JSON.stringify(item));
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  evidence(team, suite, candidates) {
    const policy = new Map(candidates.map(model => [modelEvidenceKey(model), model.identity]));
    const rows = this.db.prepare("SELECT model,identity,evidence FROM material_measurements WHERE team=? AND suite=?").all(team, suite);
    return new Map(rows.filter(row => policy.has(row.model) && policy.get(row.model) === row.identity).map(row => [row.model, JSON.parse(row.evidence)]));
  }
}

export const materialModelIdentity = model => createHash("sha256").update(JSON.stringify([
  model.provider, model.id, model.baseUrl, model.api, model.input, model.contextWindow, model.maxTokens,
])).digest("hex");

const running = new Set();
export async function runTeamBenchmark(service, project, teamId, command, models) {
  if (!fields(command, ["type", "id", "teamId", "model", "confirmed"]) || command.confirmed !== true ||
      !fields(command.model, ["provider", "id"]) || typeof command.model.provider !== "string" || typeof command.model.id !== "string") {
    throw new Error("请明确同意仅发送合成题。");
  }
  const team = service.store.team(project, teamId);
  const allowed = team.materialResearch?.models?.some(model => modelEvidenceKey(model) === modelEvidenceKey(command.model));
  const model = models.find(item => modelEvidenceKey(item) === modelEvidenceKey(command.model));
  if (!allowed || !model || model.api !== "openai-completions") throw new Error("只能测评已授权的本机 OpenAI 兼容模拟模型。");
  const url = new URL(model.baseUrl);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.username || url.password || url.search || url.hash || !["/v1", "/v1/"].includes(url.pathname)) {
    throw new Error("此重建版测评仅连接本机模拟服务。未发送合成题。");
  }
  const check = JSON.stringify([project, teamId]);
  if (running.has(check)) throw new Error("此团队已有合成测评运行。");
  running.add(check);
  try {
    const reports = [];
    for (const suite of scopes) reports.push(await measureLocal({ url: url.origin + "/v1/chat/completions", model: model.id, suite }));
    const current = service.store.team(project, teamId);
    if (!current.materialResearch?.models?.some(item => modelEvidenceKey(item) === modelEvidenceKey(model))) {
      throw new Error("模型授权已变更，测评结果未写入。");
    }
    service.store.materialMeasurements.save(teamId, model, materialModelIdentity(model), reports);
    return { model: modelPair(model), reports };
  } finally { running.delete(check); }
}

export function routeInput(team, chat, models) {
  const config = team.materialResearch;
  const allowed = new Set(config?.autoRoleIds);
  const automatic = team.roles.filter(role => allowed.has(role.id) && !role.model.provider && !role.model.id);
  const autoIds = new Set(automatic.map(role => role.id));
  const roles = [chat.snapshot.main, ...chat.snapshot.roles];
  const catalog = new Map(models.map(model => [modelEvidenceKey(model), model]));
  const manual = roles.filter(role => !autoIds.has(role.id));
  const missing = manual.find(role => !catalog.has(modelEvidenceKey(role.model)));
  const unsupported = automatic.find(role => !Object.hasOwn(profileSuite, role.profile));
  const candidates = (config?.models ?? []).map(item => {
    const model = catalog.get(modelEvidenceKey(item));
    return { ...item, autoAllowed: true, materialAllowed: true,
      available: !!model, text: model?.input?.includes("text"), contextTokens: model?.contextWindow,
      identity: model && materialModelIdentity(model) };
  });
  const blocked = unsupported ? unsupported.name + "暂无同版基准，请手动选择模型。"
    : missing ? "手动模型不可用：" + missing.name : automatic.length && !candidates.length ? "此团队没有已授权候选，请配置或改为手动。" : undefined;
  const fixedIdentities = Object.fromEntries(manual.filter(role => catalog.has(modelEvidenceKey(role.model))).map(role =>
    [role.id, materialModelIdentity(catalog.get(modelEvidenceKey(role.model)))]));
  return { automatic, manual, candidates, fixedIdentities, planner: modelPair(chat.snapshot.main.model), blocked,
    policy: { tieBreak: config?.tieBreak, maxUsdPerMillion: config?.maxUsdPerMillion },
    signature: JSON.stringify([automatic.map(role => [role.id, role.profile]), manual.map(role => [role.id, modelEvidenceKey(role.model)]), fixedIdentities, candidates, config?.tieBreak, config?.maxUsdPerMillion]) };
}

export function manualAssignments(input) {
  return input.manual.map(role => ({ roleId: role.id, name: role.name, ...modelPair(role.model), source: "manual" }));
}

function safeIntent(question) {
  if (/比较|对比|差异|\bcompar/i.test(question)) return "compare";
  if (/核对|复核|验证|是否|\bverif/i.test(question)) return "verify";
  if (/原因|为什么|\bwhy/i.test(question)) return "explain";
  return "ground";
}

export async function planResearch(service, project, target, question) {
  const { route } = target;
  const roles = route.automatic.map((role, index) => ({
    role: "r" + (index + 1), capability: profileSuite[role.profile],
    duty: role.profile === "paper-analyst" ? "核对原文、行号和主张支持" : "独立检查漏报、误报和设计缺陷",
  }));
  let answer;
  try {
    answer = await service.ask(project, { name: "Research capability planner", model: route.planner, materialModelIdentity: route.fixedIdentities.main }, "TEAM_MATERIAL_REQUIREMENTS",
      "Return a JSON array. Each requested alias must have exactly one item with fields role, capability (use the requested capability), context (standard or extended), tools (empty array). Describe requirements only. Never recommend any model or brand. This research analyzes one short text excerpt.",
      { intent: safeIntent(question), workload: "one authorized read-only excerpt", roles }, AbortSignal.timeout(20_000));
  } catch { throw new Error("主 Agent 未完成能力规划。请核对绑定模型，或手动指定角色模型。"); }
  let parsed;
  try { if (typeof answer === "string" && answer.length <= 4000) parsed = JSON.parse(answer); } catch { /* Validate below. */ }
  if (!Array.isArray(parsed) || parsed.length !== roles.length || new Set(parsed.map(item => item?.role)).size !== roles.length ||
      parsed.some(item => !fields(item, ["role", "capability", "context", "tools"]) ||
        !roles.some(role => role.role === item.role && role.capability === item.capability) ||
        !["standard", "extended"].includes(item.context) || !Array.isArray(item.tools) || item.tools.length)) {
    throw new Error("主 Agent 未返回合法的能力要求。请选择手动模型或重新预览。");
  }
  const requirements = roles.map(spec => {
    const item = parsed.find(item => item.role === spec.role);
    return { suite: item.capability, contextTokens: item.context === "extended" ? 32768 : 8192, tools: [] };
  });
  return scoreRequirements(service, target, requirements);
}

export function scoreRequirements(service, target, requirements) {
  const { route } = target;
  const decisions = requirements.map((required, index) => {
    const role = route.automatic[index];
    const evidence = service.store.materialMeasurements.evidence(target.team.id, required.suite, route.candidates);
    const decision = selectByEvidence({ models: route.candidates, evidence, required, policy: route.policy });
    return { roleId: role.id, name: role.name, required, ...decision };
  });
  const assignments = [...manualAssignments(route), ...decisions.flatMap(decision => decision.selected ? [{
    roleId: decision.roleId, name: decision.name, ...decision.selected, source: "auto", reason: decision.rule,
  }] : [])];
  const identities = { ...route.fixedIdentities };
  for (const assignment of assignments) if (assignment.source === "auto") {
    identities[assignment.roleId] = route.candidates.find(candidate => modelEvidenceKey(candidate) === modelEvidenceKey(assignment)).identity;
  }
  return { planner: route.planner, assignments, decisions, identities,
    blocked: decisions.find(entry => entry.blocked)?.blocked };
}

export function useMaterialAssignments(snapshot, routing) {
  if (!routing?.identities) return snapshot;
  const apply = role => {
    const selected = routing.assignments.find(route => route.roleId === role.id && route.source === "auto");
    return { ...role, ...(selected && { model: modelPair(selected) }), materialModelIdentity: routing.identities[role.id] };
  };
  return { ...snapshot, main: apply(snapshot.main), roles: snapshot.roles.map(apply) };
}

export function requireResearchRouteConsent(team, routing) {
  if (!routing?.planner) return;
  const consented = new Set((team.materialResearch?.models ?? []).map(modelEvidenceKey));
  if (routing.assignments.some(route => route.source === "auto" && !consented.has(modelEvidenceKey(route)))) {
    throw new Error("此任务原定的模型已失去资料授权。恢复原授权后才能继续。");
  }
}

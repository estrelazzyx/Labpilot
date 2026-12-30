import { handoffCredentialWarning, handoffTextIssue } from "../src/agent/knowledge-wire.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workflowLimit = 60;
const indexLimit = 120;

export function cleanWorkText(value, limit) {
  if (typeof value !== "string" || value.length > limit) throw new Error("请输入长度符合要求的纯文本。");
  const issue = handoffTextIssue(value);
  if (issue === "credential") throw new Error(handoffCredentialWarning);
  if (issue) throw new Error("请输入非空的纯文本。");
  return value.trim();
}

const visibleText = (value, limit) => typeof value === "string" && !handoffTextIssue(value) ? value.slice(0, limit) : "";
const pointer = (kind, chatId, turn, item) => ({ kind, chatId, turn, item });

export class ProjectWork {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec("CREATE TABLE IF NOT EXISTS project_task_presets (project TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, requirements TEXT NOT NULL, revision INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(project,id));");
  }

  templates(project) {
    return this.db.prepare("SELECT id,title,requirements,revision,updated FROM project_task_presets WHERE project=? ORDER BY updated DESC,id").all(project).map(row => ({ ...row }));
  }

  saveTemplate(project, command) {
    const allowed = new Set(["type", "id", "templateId", "revision", "title", "requirements"]);
    const { templateId, revision } = command;
    if (Object.keys(command).some(key => !allowed.has(key)) || typeof templateId !== "string" || !uuid.test(templateId) ||
        !Number.isSafeInteger(revision) || revision < 0) throw new Error("模板只接收标题和交付要求。");
    const title = cleanWorkText(command.title, 80);
    if (/[\r\n]/.test(title)) throw new Error("任务标题须为一行。");
    const requirements = cleanWorkText(command.requirements, 600);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const before = this.db.prepare("SELECT id,title,requirements,revision,updated FROM project_task_presets WHERE project=? AND id=?").get(project, templateId);
      if (before && before.revision === revision + 1 && before.title === title && before.requirements === requirements) {
        this.db.exec("COMMIT");
        return { ...before };
      }
      if ((before?.revision ?? 0) !== revision) throw new Error("此模板已更新，请重新打开。");
      if (!before && this.db.prepare("SELECT count(*) AS count FROM project_task_presets WHERE project=?").get(project).count >= 64) {
        throw new Error("当前项目最多保存 64 个任务模板。");
      }
      const updated = Date.now();
      const next = revision + 1;
      this.db.prepare("INSERT INTO project_task_presets VALUES (?,?,?,?,?,?) ON CONFLICT(project,id) DO UPDATE SET title=excluded.title,requirements=excluded.requirements,revision=excluded.revision,updated=excluded.updated")
        .run(project, templateId, title, requirements, next, updated);
      this.db.exec("COMMIT");
      return { id: templateId, title, requirements, revision: next, updated };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  workflowDeliveries(project, row) {
    const team = JSON.parse(row.snapshot);
    const run = JSON.parse(row.data);
    const continuationReportId = !row.archived && row.reportId ? row.reportId : undefined;
    const view = { kind: "team", project, teamId: row.teamId, chatId: row.chatId };
    return run.tasks.flatMap(task => {
      const version = task.attempts.findLastIndex(attempt => typeof attempt.result === "string");
      if (version < 0) return [];
      const text = visibleText(task.attempts[version].result, 6000);
      if (!text) return [];
      return [{
        key: pointer("task", row.chatId, row.turn, task.id), view,
        title: visibleText(task.title, 100) || "角色交付", team: visibleText(team.name, 100) || "团队",
        author: visibleText(task.name, 80) || "执行角色", status: task.status,
        version: version + 1, updated: row.updated, canContinue: Boolean(continuationReportId), continuationReportId,
        taskTitle: visibleText(run.handoff?.title || row.title, 100) || "研究工作流", text,
      }];
    });
  }

  reportDelivery(project, row) {
    const team = JSON.parse(row.snapshot);
    const chat = this.store.chat(project, row.teamId, row.chatId);
    const context = this.store.reports.actionContext(chat, row.item);
    const text = visibleText(context.text, 1500);
    if (!text) return;
    return {
      key: pointer("report", row.chatId, row.turn, row.item),
      view: { kind: "team", project, teamId: row.teamId, chatId: row.chatId },
      title: visibleText(context.conclusion, 100) || "团队汇报", team: visibleText(team.name, 100) || "团队",
      author: visibleText(team.main.name, 80) || "主 Agent", status: row.status, updated: row.updated,
      taskTitle: visibleText(row.title, 100) || "团队会话", text, canContinue: !chat.archived, continuationReportId: chat.archived ? undefined : row.item,
      workflow: row.reportKind === "workflow",
    };
  }

  index(project) {
    const runs = this.db.prepare(workflowQuery + " ORDER BY updated DESC LIMIT ?").all(project, workflowLimit);
    const reports = this.db.prepare(reportQuery + " ORDER BY updated DESC LIMIT ?").all(project, 80);
    const taskDeliveries = runs.flatMap(row => this.workflowDeliveries(project, row));
    const reportDeliveries = reports.map(row => this.reportDelivery(project, row)).filter(Boolean);
    return [...taskDeliveries, ...reportDeliveries].sort((a, b) => b.updated - a.updated)
      .slice(0, indexLimit).map(({ text, ...row }) => row);
  }

  detail(project, key) {
    if (!key || !["task", "report"].includes(key.kind) || typeof key.chatId !== "string" || !uuid.test(key.chatId) ||
        typeof key.turn !== "string" || !uuid.test(key.turn) || typeof key.item !== "string" || key.item.length > 40) {
      throw new Error("交付物标识无效。");
    }
    const value = key.kind === "task" ? this.db.prepare(workflowQuery + " AND c.id=? AND w.turn=?").get(project, key.chatId, key.turn)
      : this.db.prepare(reportQuery + " AND c.id=? AND r.turn=? AND r.message=?").get(project, key.chatId, key.turn, key.item);
    const result = value && (key.kind === "task" ? this.workflowDeliveries(project, value).find(row => row.key.item === key.item)
      : this.reportDelivery(project, value));
    if (!result) throw new Error("当前项目没有可查看的公开交付。");
    return result;
  }
}

const workflowQuery = `
  SELECT w.turn,w.data,c.id AS chatId,c.team AS teamId,c.title,c.snapshot,r.message AS reportId,coalesce(l.archived,0) AS archived,
    coalesce((SELECT json_extract(e.data,'$.at') FROM workflow_events e
      WHERE e.chat=w.chat AND e.turn=w.turn ORDER BY e.seq DESC LIMIT 1),c.updated) AS updated
  FROM team_workflows w JOIN chats c ON c.id=w.chat JOIN teams t ON t.id=c.team
  LEFT JOIN team_reports r ON r.chat=w.chat AND r.turn=w.turn LEFT JOIN chat_labels l ON l.chat=c.id
  WHERE t.project=? AND c.role='main'`;

const reportQuery = `
  SELECT r.turn,r.message AS item,r.status,r.kind AS reportKind,r.created AS updated,c.id AS chatId,c.team AS teamId,c.title,c.snapshot
  FROM team_reports r JOIN chats c ON c.id=r.chat JOIN teams t ON t.id=c.team
  WHERE t.project=? AND c.role='main'`;

import { peerIssueSummary } from "./material-peer-handoff.mjs";
import { handoffTextIssue, validateKnowledgeDocument } from "../src/agent/knowledge-wire.ts";

const workflowFinal = new Set(["completed", "partial", "cancelled"]);
export function researchOverview(run, links) {
  if (!run?.handoff?.material || !Array.isArray(run.materialClaims) || !run.materialClaims.length) return undefined;
  let conflicts = 0, insufficient = 0, needsCheck = 0, conflictUnavailable = 0;
  let lead;
  for (const [index, row] of run.materialClaims.entries()) {
    const check = row.inspection?.check?.state;
    const references = [...(row.refs ?? []), ...(row.inspection?.check?.refs ?? [])];
    const current = references.length > 0 && references.every(ref => links.some(link => link.index + 1 === ref && link.available));
    const conflict = row.assessment === "conflict" || check === "source_conflict";
    const insufficientEvidence = row.assessment === "insufficient";
    if (conflict) {
      conflicts++;
      if (!current) conflictUnavailable++;
    } else if (insufficientEvidence) insufficient++;
    else needsCheck++;
    if (index === 0 && typeof row.claim === "string" && [...row.claim].length <= 54 && safeExcerpt(row.claim, 120) === row.claim) {
      const label = conflict ? "来源冲突 · 待核对" : insufficientEvidence ? "证据不足 · 待核对"
        : !current ? "原文缺失或不可用 · 待核对" : check === "fields_match" ? "记录字段一致 · 待核对" : "模型判断 · 待核对";
      const source = links.find(link => link.available && references.includes(link.index + 1));
      lead = { text: row.claim, label, ...(source && { sourceIndex: source.index }) };
    }
  }
  return { total: run.materialClaims.length, conflicts, insufficient, needsCheck, ...(conflictUnavailable && { conflictUnavailable }), issues: run.issues?.length ?? 0, ...(lead && { lead }) };
}

const dialogueFinal = new Set(["completed", "failed", "cancelled", "interrupted"]);

function safeExcerpt(text, limit) {
  if (handoffTextIssue(text) || typeof text !== "string" || !text.trim() || /\x60\x60\x60|(?:密码|密钥|凭据|令牌)\s*[:：=]|\bBearer\s+\S+|\b(?:api[ _-]?key|access[ _-]?token|password|client[ _-]?secret)\s*[:：=]\s*\S+|[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/iu.test(text)) return "";
  try { validateKnowledgeDocument("report.txt", text); }
  catch { return ""; }
  const line = text.replace(/\[(?:W)?\d+\]/gu, "").replace(/\s+/gu, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1) + "…" : line;
}

function reportSections(text) {
  const rows = text.split("\n").map(line => safeExcerpt(line, 420)).filter(Boolean);
  const section = label => rows.find(line => line.startsWith(label + " "))?.slice(label.length + 1) ?? "";
  return { text: rows.join("\n"), conclusion: section("结论"), openIssue: section("待解决"), nextStep: section("下一步") };
}

export class TeamReports {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_reports (
        chat TEXT NOT NULL REFERENCES chats(id), turn TEXT NOT NULL,
        message TEXT NOT NULL REFERENCES messages(id), kind TEXT NOT NULL, status TEXT NOT NULL,
        created INTEGER NOT NULL, seen INTEGER,
        PRIMARY KEY(chat, turn)
      );
    `);
  }

  insert(chat, turn, kind, status, conclusion, unresolved, next, refs) {
    const row = this.db.prepare("SELECT snapshot FROM chats WHERE id=? AND role='main'").get(chat);
    if (!row || this.db.prepare("SELECT 1 FROM team_reports WHERE chat=? AND turn=?").get(chat, turn)) return;
    const { main } = JSON.parse(row.snapshot);
    const report = { kind, status, refs };
    const message = this.store.add(chat, turn, {
      kind: "report", roleId: "main", name: main.name, report,
      text: "结论　" + conclusion + "\n待解决　" + unresolved + "\n下一步　" + next,
    });
    this.db.prepare("INSERT INTO team_reports (chat,turn,message,kind,status,created) VALUES (?,?,?,?,?,?)")
      .run(chat, turn, message.id, kind, status, Date.now());
  }

  discussion(chat, run) {
    if (!run.reportEligible || !dialogueFinal.has(run.status)) return;
    const rows = this.db.prepare(`SELECT m.data FROM messages m WHERE m.chat=? AND m.turn=? AND
      json_extract(m.data,'$.kind') IN ('answer','discussion') AND NOT EXISTS(SELECT 1 FROM patches p WHERE p.message=m.id)
      ORDER BY m.seq`).all(chat, run.turn).map(row => JSON.parse(row.data));
    const delivered = rows.filter(message => message.model && message.roleId);
    const status = ["cancelled", "interrupted"].includes(run.status) ? run.status
      : run.status === "completed" && delivered.length === run.expected ? "completed"
      : delivered.length > 0 ? "partial" : "failed";
    const publicReplies = delivered.filter(message => !message.evidenceContext && !message.memoryContext && !message.path &&
      !message.paths?.length && !message.revisionOf && !message.memoryExportBlocked);
    const summary = publicReplies.findLast(message => message.roleId === "main" && message.stage === "summary");
    const fields = summary?.deliverable?.fields;
    const takeaway = safeExcerpt(fields?.decision ?? summary?.text, 260);
    const openIssues = safeExcerpt(fields?.openIssues, 210);
    const unresolved = status === "completed" ? openIssues || "本轮已收齐回复。待验证事项请查看原总结与角色交付。"
      : status === "cancelled" ? "本轮已取消，未完成的发言没有交付。"
      : status === "interrupted" ? "服务中断，原会话保留了可查看的已保存内容。"
      : status === "failed" ? "本轮未形成有效交付。请查看原会话中的状态与错误。"
      : "部分角色未产出有效回复或汇总失败。请查看原会话中的状态与错误。" + (openIssues ? " " + openIssues : "");
    const refs = [...(summary ? [summary] : []), ...publicReplies.filter(message => message !== summary).slice(0, 4)]
      .map(message => ({ id: message.id, label: message.name + (message === summary ? " · 总结" : " · 发言") }));
    this.insert(chat, run.turn, "discussion", status,
      takeaway || `事实汇总：已保存 ${delivered.length}/${run.expected} 份发言。此处无可引用的主 Agent 总结。`,
      unresolved, status === "completed" ? safeExcerpt(fields?.priorities, 190) || "按原总结核对建议与依据，再决定是否开始下一轮。"
        : "查看已保存发言，按需补问未完成的角色。", refs);
  }

  workflow(chat, run, answer) {
    if (!run.reportEligible || !workflowFinal.has(run.status)) return;
    const done = run.tasks.filter(task => task.status === "done").length;
    const single = run.handoff?.materialMode === "single";
    const latestReview = run.reviews?.at(-1)?.status;
    const review = single ? "单模型路径未发起独立审查。"
      : latestReview === "accept" && run.handoff?.teamEvidenceGate ? "已完成独立原文核对，未核实的判断见任务板。"
      : latestReview === "accept" ? "最近一轮独立审查已通过。"
      : latestReview === "return" ? "最近一轮独立审查已退回。"
      : "暂无已保存的独立审查结论。";
    const reason = run.status === "cancelled" ? "工作流已取消，未交付步骤不会继续。"
      : run.status === "partial" ? "仅保存了部分结论或交付。"
      : "工作流已完成。";
    const issue = run.peerIssues?.length ? peerIssueSummary(run.peerIssues) : safeExcerpt(run.issues.find(item => safeExcerpt(item, 150)), 150);
    this.insert(chat, run.turn, "workflow", run.status,
      safeExcerpt(run.summary, 260) || `事实汇总：已交付 ${done}/${run.tasks.length} 项任务。`,
      reason + " " + review + (issue ? " " + issue : "") + (run.issues.length > 1 ? " 其余待处理事项见任务板。" : ""),
      single ? "打开任务板查看本轮状态、结论和原文引用。"
        : run.status === "completed" ? "打开任务板核对交付和审查结论，再决定下一步。" : "先查看未完成步骤及审查记录。",
      answer ? [{ id: answer.id, label: "原工作流总结" }] : []);
  }

  actionContext(chat, reportId) {
    const row = !chat.private && chat.role === "main" && typeof reportId === "string" && this.db.prepare(
      "SELECT turn FROM team_reports WHERE chat=? AND message=?"
    ).get(chat.id, reportId);
    const message = row && this.store.message(chat.id, reportId);
    if (message?.kind !== "report" || message.turn !== row.turn || !message.report) {
      throw new Error("当前群聊没有这条汇报。");
    }
    const sections = reportSections(message.text);
    const sources = message.report.refs.flatMap(ref => {
      const original = this.store.message(chat.id, ref.id);
      if (!original || original.turn !== row.turn || !["answer", "discussion"].includes(original.kind) ||
          original.evidenceContext || original.memoryContext || original.memoryExportBlocked || original.path ||
          original.paths?.length || original.revisionOf || original.patch || original.mode === "handoff" ||
          this.db.prepare("SELECT 1 FROM patches WHERE chat=? AND message=?").get(chat.id, ref.id)) return [];
      const text = safeExcerpt(original.text, 650);
      return text ? [{ id: ref.id, label: ref.label, text }] : [];
    });
    return {
      reportId, kind: message.report.kind, status: message.report.status, author: message.name, ...sections, sources,
    };
  }

  pending(project) {
    return this.db.prepare(`SELECT d.chat AS chatId,d.turn FROM team_dialogues d
      JOIN chats c ON c.id=d.chat JOIN teams t ON t.id=c.team
      WHERE t.project=? AND c.role='main' AND d.owner IS NOT NULL AND json_extract(d.data,'$.reportEligible')=1`).all(project);
  }

  list(project) {
    const scope = " FROM team_reports r JOIN chats c ON c.id=r.chat JOIN teams t ON t.id=c.team WHERE t.project=?";
    const unread = this.db.prepare("SELECT count(*) AS count" + scope + " AND r.seen IS NULL").get(project).count;
    const entries = this.db.prepare(`SELECT r.message AS id,r.turn,r.kind,r.status,r.created,r.seen,c.id AS chatId,c.team AS teamId,c.snapshot,
      (SELECT json_extract(m.data,'$.text') FROM messages m WHERE m.id=r.message AND m.chat=r.chat) AS reportText`
      + scope + " ORDER BY (r.seen IS NOT NULL), r.created DESC, r.rowid DESC LIMIT 80").all(project)
      .map(({ snapshot, reportText, ...row }) => {
        const team = JSON.parse(snapshot);
        const conclusion = typeof reportText === "string" ? reportSections(reportText).conclusion : "";
        const title = conclusion.split(/(?<=[。！？])\s*/u)[0];
        return { ...row, team: team.name, author: team.main.name, title: title.length > 52 ? title.slice(0, 51) + "…" : title };
      });
    return { unread, entries };
  }

  open(project, messageId, withReview) {
    const item = typeof messageId === "string" && this.db.prepare(`SELECT r.chat,c.team,r.created FROM team_reports r
      JOIN chats c ON c.id=r.chat JOIN teams t ON t.id=c.team WHERE t.project=? AND r.message=?`).get(project, messageId);
    if (!item) throw new Error("当前项目没有这条汇报。");
    const chat = this.store.chat(project, item.team, item.chat);
    const review = withReview === true ? { ...this.actionContext(chat, messageId),
      team: chat.snapshot.name, created: item.created } : undefined;
    this.db.prepare("UPDATE team_reports SET seen=? WHERE chat=? AND message=? AND seen IS NULL").run(Date.now(), chat.id, messageId);
    return { chat, messageId, ...(review ? { review } : {}) };
  }
}

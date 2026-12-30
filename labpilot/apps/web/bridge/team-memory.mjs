import { randomUUID } from "node:crypto";
import { privateEvidenceOrigin } from "../src/agent/evidence-wire.ts";
import { validateKnowledgeDocument } from "../src/agent/knowledge-wire.ts";

const maxLength = 600;
const maxPerRole = 30;
const ticketLifetime = 5 * 60_000;

export class TeamMemory {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.previews = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_role_memory (
        id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), role TEXT NOT NULL, profile TEXT NOT NULL,
        source_chat TEXT NOT NULL REFERENCES chats(id), source_message TEXT NOT NULL REFERENCES messages(id),
        text TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL,
        UNIQUE(team, role, profile, source_message, text)
      );
    `);
  }

  list(chat, member) {
    return this.db.prepare(`
      SELECT m.id, m.text, m.enabled, m.created, m.source_chat AS sourceChatId, m.source_message AS sourceMessageId, c.title AS sourceTitle
      FROM team_role_memory m JOIN chats c ON c.id=m.source_chat
      WHERE m.team=? AND m.role=? AND m.profile=? ORDER BY m.created DESC, m.rowid DESC
    `).all(chat.teamId, member.id, member.profile ?? "");
  }

  reusable(chat, member) {
    return this.list(chat, member).filter(note => {
      if (!note.enabled) return false;
      const message = this.store.message(note.sourceChatId, note.sourceMessageId);
      return !!message && !privateEvidenceOrigin(this.store.userMessage(note.sourceChatId, message.turn));
    });
  }

  fromSource(chat, member, messageId, text) {
    const message = typeof messageId === "string" && this.store.message(chat.id, messageId);
    const user = message?.turn && this.store.userMessage(chat.id, message.turn);
    if (privateEvidenceOrigin(user)) throw new Error("该轮证据只在私聊使用。");
    if (chat.archived || !message || !user || user.path || user.paths?.length || user.revisionOf || user.webSearch || this.store.turnHasSearch(chat.id, message.turn)
      || message.path || message.paths?.length || message.revisionOf || message.mode
      || this.store.hasMessagePatch(chat.id, messageId)
      || !(message.kind === "user" || (message.kind === "answer" && message.roleId === member.id))) {
      throw new Error("请选择本私聊中已发送的文字或完整回复。");
    }
    if (typeof text !== "string" || !text.trim() || text.length > maxLength || !message.text.includes(text)) {
      throw new Error("请选择原消息中连续的 1 至 600 个字符。");
    }
    if (message.sources?.some(source => source.excerpt.trim() && text.includes(source.excerpt.trim()))) {
      throw new Error("请选择讨论文字，避免保存整段关联资料。");
    }
    validateKnowledgeDocument("role-memory.txt", text);
    if (/\b(?:Bearer\s+[A-Za-z0-9._~+/-]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|(?:api[ _-]?key|token|password)\s*[:=：]\s*\S+)|(?:密码|密钥|凭据)\s*[:=：]\s*\S+/iu.test(text)) {
      throw new Error("片段疑似含凭据，请重新选择文字。");
    }
    return message;
  }

  preview(project, chat, member, command) {
    const { messageId, text } = command;
    this.fromSource(chat, member, messageId, text);
    const now = Date.now();
    for (const [key, item] of this.previews) if (item.expires <= now) this.previews.delete(key);
    if (this.previews.size >= 64) this.previews.delete(this.previews.keys().next().value);
    const ticket = randomUUID();
    this.previews.set(ticket, { chatId: chat.id, teamId: chat.teamId, roleId: member.id, project, messageId, text, expires: now + ticketLifetime });
    return { ticket, text, project, team: this.store.team(project, chat.teamId).name, role: member.name, purpose: "仅在同团队群聊点名此角色且勾选使用时发送" };
  }

  save(project, chat, member, command) {
    const keys = ["type", "id", "scope", "teamId", "chatId", "ticket", "confirmed"];
    const item = this.previews.get(command.ticket);
    if (command.confirmed !== true || Object.keys(command).some(key => !keys.includes(key)) || !item
      || item.expires <= Date.now() || item.project !== project || item.teamId !== chat.teamId
      || item.chatId !== chat.id || item.roleId !== member.id) throw new Error("确认无效或已过期，请从该私聊重新预览。");
    this.fromSource(chat, member, item.messageId, item.text);
    const changed = this.db.prepare(`
      INSERT OR IGNORE INTO team_role_memory (id,team,role,profile,source_chat,source_message,text,created)
      SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM team_role_memory WHERE team=? AND role=? AND profile=?) < ?
    `).run(randomUUID(), chat.teamId, member.id, member.profile ?? "", chat.id, item.messageId, item.text, Date.now(),
      chat.teamId, member.id, member.profile ?? "", maxPerRole);
    if (!changed.changes) throw new Error("片段已经保存，或该角色已有 30 条记忆。");
    this.previews.delete(command.ticket);
    return this.list(chat, member);
  }

  change(chat, member, { memoryId, action }) {
    if (typeof memoryId !== "string" || !["enable", "disable", "delete"].includes(action)) throw new Error("无效的角色记忆操作。");
    const filter = [memoryId, chat.teamId, member.id, member.profile ?? ""];
    const result = action === "delete"
      ? this.db.prepare("DELETE FROM team_role_memory WHERE id=? AND team=? AND role=? AND profile=?").run(...filter)
      : this.db.prepare("UPDATE team_role_memory SET enabled=? WHERE id=? AND team=? AND role=? AND profile=?").run(Number(action === "enable"), ...filter);
    if (!result.changes) throw new Error("此角色没有该条记忆。");
    return this.list(chat, member);
  }
}

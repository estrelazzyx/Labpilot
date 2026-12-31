import { MaterialMeasurements } from "./material-routing.mjs";
import { CompanionAudit } from "./companion-audit.mjs";
import { ProjectWork } from "./project-work.mjs";
import { TeamReports } from "./team-reports.mjs";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// The stored value cannot collide with a configured role. Previous builds treat it as a historical specialist.
const privateCoordinator = "@main";
const publicRole = role => role === privateCoordinator ? "main" : role;

export class TeamStore {
  constructor(storage) {
    const dir = join(storage, "teams");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "workbench.sqlite");
    this.db = new DatabaseSync(file);
    this.db.function("team_literal_hits", (text, pattern) =>
      typeof text === "string" ? Array.from(text.matchAll(new RegExp(pattern, "giu"))).length : 0);
    chmodSync(file, 0o600);
    this.db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1000;" +
      "CREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, project TEXT NOT NULL, config TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS teams_project ON teams(project);" +
      "CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), role TEXT NOT NULL, snapshot TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS installed_team_templates (project TEXT NOT NULL, template TEXT NOT NULL, team TEXT NOT NULL REFERENCES teams(id), chat TEXT NOT NULL REFERENCES chats(id), PRIMARY KEY(project, template));" +
      "CREATE TABLE IF NOT EXISTS chat_labels (chat TEXT PRIMARY KEY REFERENCES chats(id), pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, renamed INTEGER NOT NULL DEFAULT 0);" +
      "CREATE INDEX IF NOT EXISTS chats_team ON chats(team, updated);" +
      "CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, chat TEXT NOT NULL REFERENCES chats(id), turn TEXT NOT NULL, data TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat, seq);" +
      "CREATE TABLE IF NOT EXISTS team_workflows (chat TEXT NOT NULL REFERENCES chats(id), turn TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(chat, turn));" +
      "CREATE TABLE IF NOT EXISTS workflow_execution (chat TEXT NOT NULL, turn TEXT NOT NULL, config TEXT NOT NULL, epoch INTEGER NOT NULL, owner TEXT, pid INTEGER, PRIMARY KEY(chat, turn), FOREIGN KEY(chat, turn) REFERENCES team_workflows(chat, turn));" +
      "CREATE UNIQUE INDEX IF NOT EXISTS workflow_owner_chat ON workflow_execution(chat) WHERE owner IS NOT NULL;" +
      "CREATE TABLE IF NOT EXISTS workflow_events (seq INTEGER PRIMARY KEY, chat TEXT NOT NULL, turn TEXT NOT NULL, data TEXT NOT NULL, FOREIGN KEY(chat, turn) REFERENCES team_workflows(chat, turn));" +
      "CREATE INDEX IF NOT EXISTS workflow_events_turn ON workflow_events(chat, turn, seq);" +
      "CREATE TABLE IF NOT EXISTS team_dialogues (chat TEXT NOT NULL REFERENCES chats(id), turn TEXT NOT NULL, owner TEXT, pid INTEGER, updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(chat, turn));" +
      "CREATE TABLE IF NOT EXISTS dialogue_handoff_receipts (ticket TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, turn TEXT NOT NULL, message TEXT NOT NULL REFERENCES messages(id));" +
      "CREATE INDEX IF NOT EXISTS team_dialogues_chat ON team_dialogues(chat, updated DESC);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS team_dialogues_running ON team_dialogues(chat) WHERE owner IS NOT NULL;" +
      "CREATE TABLE IF NOT EXISTS patches (id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), message TEXT NOT NULL REFERENCES messages(id), data TEXT NOT NULL);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS patches_message ON patches(message);"
    );
    this.reports = new TeamReports(this);
    this.projectWork = new ProjectWork(this);
    this.materialMeasurements = new MaterialMeasurements(this.db);
    this.companionAudit = new CompanionAudit(this.db);
    this.companionAudit.prune(Date.now());
  }

  close() { this.db.close(); }

  list(project) {
    return this.db.prepare("SELECT id, config FROM teams WHERE project = ? ORDER BY rowid").all(project)
      .map(row => ({ id: row.id, ...JSON.parse(row.config) }));
  }

  team(project, id) {
    const row = typeof id === "string" && this.db.prepare("SELECT config FROM teams WHERE id = ? AND project = ?").get(id, project);
    if (!row) throw new Error("当前项目没有此团队。");
    return { id, ...JSON.parse(row.config) };
  }

  save(project, id, config) {
    if (id) {
      this.team(project, id);
      this.db.prepare("UPDATE teams SET config = ? WHERE id = ? AND project = ?").run(JSON.stringify(config), id, project);
    } else {
      if (this.list(project).length >= 32) throw new Error("当前项目最多可保存 32 个团队。");
      id = randomUUID();
      this.db.prepare("INSERT INTO teams VALUES (?, ?, ?)").run(id, project, JSON.stringify(config));
    }
    return { id, ...config };
  }

  template(project, template) {
    const row = this.db.prepare("SELECT team, chat FROM installed_team_templates WHERE project=? AND template=?").get(project, template);
    return row ? { team: this.team(project, row.team), chat: this.chat(project, row.team, row.chat) } : null;
  }

  installTemplate(project, template, config) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result = this.template(project, template);
      if (!result) {
        const team = this.save(project, null, config);
        const chat = this.newChat(project, team.id, "main");
        this.db.prepare("INSERT INTO installed_team_templates VALUES (?, ?, ?, ?)").run(project, template, team.id, chat.id);
        result = { team, chat };
      }
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  chats(project, teamId) {
    this.team(project, teamId);
    return this.db.prepare(`SELECT chats.id, role, title, coalesce(pinned,0) AS pinned, coalesce(archived,0) AS archived,
      role <> 'main' AS private
      FROM chats LEFT JOIN chat_labels ON chat_labels.chat=chats.id WHERE team = ? ORDER BY pinned DESC, updated DESC LIMIT 100`)
      .all(teamId).map(row => ({ ...row, role: publicRole(row.role), private: Boolean(row.private) }));
  }

  desktopChats(project, limit) {
    return this.db.prepare(
      "SELECT chats.id, chats.team, chats.role, chats.title, chats.updated, coalesce(pinned,0) AS pinned, coalesce(archived,0) AS archived FROM chats JOIN teams ON chats.team = teams.id LEFT JOIN chat_labels ON chat_labels.chat=chats.id " +
      "WHERE teams.project = ? ORDER BY pinned DESC, chats.updated DESC LIMIT ?"
    ).all(project, limit).map(row => ({ ...row, private: row.role !== "main", role: publicRole(row.role) }));
  }

  label(id, operation, value) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT OR IGNORE INTO chat_labels(chat) VALUES (?)").run(id);
      if (operation === "rename") {
        this.db.prepare("UPDATE chats SET title=? WHERE id=?").run(value, id);
        this.db.prepare("UPDATE chat_labels SET renamed=1 WHERE chat=?").run(id);
      } else if (operation === "pin") {
        this.db.prepare("UPDATE chat_labels SET pinned=? WHERE chat=?").run(Number(value), id);
      } else {
        this.db.prepare("UPDATE chat_labels SET archived=? WHERE chat=?").run(Number(value), id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  newChat(project, teamId, role, selected, privateMain = false) {
    const snapshot = selected ?? this.team(project, teamId);
    if (![snapshot.main, ...snapshot.roles].some(member => member.id === role)) throw new Error("团队没有此角色。");
    const id = randomUUID();
    const storedRole = privateMain ? privateCoordinator : role;
    this.db.prepare("INSERT INTO chats VALUES (?, ?, ?, ?, ?, ?)").run(id, teamId, storedRole, JSON.stringify(snapshot), "新会话", Date.now());
    return { id, teamId, role, private: role !== "main" || privateMain, title: "新会话", snapshot };
  }

  chat(project, teamId, id) {
    this.team(project, teamId);
    const row = typeof id === "string" && this.db.prepare("SELECT role, snapshot, title, role <> 'main' AS private, coalesce(pinned,0) AS pinned, coalesce(archived,0) AS archived FROM chats LEFT JOIN chat_labels ON chat_labels.chat=chats.id WHERE team = ? AND id = ?").get(teamId, id);
    if (!row) throw new Error("当前团队没有此会话。");
    return { id, teamId, role: publicRole(row.role), private: Boolean(row.private), title: row.title, pinned: row.pinned, archived: row.archived, snapshot: JSON.parse(row.snapshot) };
  }

  add(chat, turn, data) {
    const info = { id: randomUUID(), turn, ...data };
    this.db.prepare("INSERT INTO messages (id, chat, turn, data) VALUES (?, ?, ?, ?)").run(info.id, chat, turn, JSON.stringify(info));
    if (data.kind === "user") {
      this.db.prepare("UPDATE chats SET title = CASE WHEN title = '新会话' AND NOT EXISTS (SELECT 1 FROM chat_labels WHERE chat=chats.id AND renamed=1) THEN ? ELSE title END, updated = ? WHERE id = ?")
        .run(data.text.slice(0, 72), Date.now(), chat);
    }
    return info;
  }

  messages(chat, count = 100) {
    return this.db.prepare("SELECT m.data, p.data AS patch FROM messages m LEFT JOIN patches p ON p.message = m.id WHERE m.chat = ? ORDER BY m.seq DESC LIMIT ?")
      .all(chat, count).reverse().map(row => ({ ...JSON.parse(row.data), ...(row.patch ? { patch: JSON.parse(row.patch) } : {}) }));
  }

  historyPage(chat, direction, cursor) {
    const limit = 100;
    const row = cursor === undefined ? undefined : this.db.prepare("SELECT seq FROM messages WHERE chat=? AND id=?").get(chat, cursor);
    if (cursor !== undefined && !row) throw new Error("当前会话没有此消息。");
    const select = "SELECT m.seq, m.id, m.data, p.data AS patch FROM messages m LEFT JOIN patches p ON p.message=m.id WHERE m.chat=?";
    const read = (range, order, ...args) => this.db.prepare(select + range + " ORDER BY m.seq " + order + " LIMIT ?").all(chat, ...args);
    let rows;
    if (direction === "around") {
      rows = [...read(" AND m.seq < ?", "DESC", row.seq, 49).reverse(), ...read(" AND m.seq >= ?", "ASC", row.seq, 51)];
    } else if (direction === "after") {
      rows = read(" AND m.seq > ?", "ASC", row.seq, limit);
    } else {
      rows = (row ? read(" AND m.seq < ?", "DESC", row.seq, limit) : read("", "DESC", limit)).reverse();
    }
    const first = rows[0];
    const last = rows.at(-1);
    const older = first && this.db.prepare("SELECT 1 FROM messages WHERE chat=? AND seq<? LIMIT 1").get(chat, first.seq) ? first.id : null;
    const newer = last && this.db.prepare("SELECT 1 FROM messages WHERE chat=? AND seq>? LIMIT 1").get(chat, last.seq) ? last.id : null;
    return { older, newer, messages: rows.map(row => ({ ...JSON.parse(row.data), ...(row.patch ? { patch: JSON.parse(row.patch) } : {}) })) };
  }

  searchHistory(chat, query, position) {
    const result = this.db.prepare(`
      WITH matches AS MATERIALIZED (
        SELECT id, seq, team_literal_hits(json_extract(data,'$.text'), :pattern) AS hits
        FROM messages WHERE chat=:chat AND json_extract(data,'$.kind') <> 'progress'
      ), ranked AS (
        SELECT id, hits, sum(hits) OVER (ORDER BY seq) AS ending, sum(hits) OVER () AS total FROM matches WHERE hits > 0
      )
      SELECT id, total, min(:position,total-1) AS position, min(:position,total-1) - (ending-hits) AS occurrence
      FROM ranked WHERE ending > min(:position,total-1) ORDER BY ending LIMIT 1
    `).get({ chat, position, pattern: RegExp.escape(query) });
    return result ? { ...result } : { total: 0 };
  }

  dialogue(chat, turn) {
    const row = turn === undefined
      ? this.db.prepare("SELECT * FROM team_dialogues WHERE chat=? ORDER BY rowid DESC LIMIT 1").get(chat)
      : this.db.prepare("SELECT * FROM team_dialogues WHERE chat=? AND turn=?").get(chat, turn);
    return row && { ...JSON.parse(row.data), owner: row.owner, pid: row.pid, updated: row.updated };
  }

  publicMessageDestination(project, messageId) {
    return this.db.prepare(`
      SELECT c.id AS chatId,t.id AS teamId FROM messages m JOIN chats c ON c.id=m.chat JOIN teams t ON t.id=c.team
      WHERE m.id=? AND t.project=? AND c.role='main'
    `).get(messageId, project);
  }

  dialogueHandoff(ticket) {
    return this.db.prepare("SELECT fingerprint, turn, message FROM dialogue_handoff_receipts WHERE ticket=?").get(ticket);
  }

  createDialogue(chat, run, owner, user, receipt) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO team_dialogues VALUES (?, ?, ?, ?, ?, ?)").run(chat, run.turn, owner, process.pid, Date.now(), JSON.stringify(run));
      const message = this.add(chat, run.turn, user);
      if (receipt) this.db.prepare("INSERT INTO dialogue_handoff_receipts VALUES (?,?,?,?)")
        .run(receipt.ticket, receipt.fingerprint, run.turn, message.id);
      this.db.exec("COMMIT");
      return message;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  updateDialogue(chat, run, owner, message, release = false, onSave) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare("UPDATE team_dialogues SET data=?, updated=?, owner=?, pid=? WHERE chat=? AND turn=? AND owner=?")
        .run(JSON.stringify(run), Date.now(), release ? null : owner, release ? null : process.pid, chat, run.turn, owner).changes;
      const saved = updated && message ? this.add(chat, run.turn, message) : undefined;
      if (saved) onSave?.(saved);
      if (updated && release) this.reports.discussion(chat, run);
      this.db.exec("COMMIT");
      return { updated: Boolean(updated), saved };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  runCandidates(project, filter) {
    // Check ownership separately from capped history. The service reconciles lost owners as interrupted.
    return this.db.prepare(`
      WITH runs(kind, teamId, chatId, title, turn, updated, status, owned) AS (
        SELECT 'dialogue', teams.id, chats.id, CASE WHEN chats.role='main' THEN chats.title ELSE '角色私聊' END,
          d.turn, d.updated, json_extract(d.data,'$.status'), d.owner IS NOT NULL
          FROM team_dialogues d JOIN chats ON chats.id=d.chat JOIN teams ON teams.id=chats.team WHERE teams.project=:project
        UNION ALL
        SELECT 'workflow', teams.id, chats.id, chats.title, w.turn, coalesce(
          (SELECT json_extract(e.data,'$.at') FROM workflow_events e WHERE e.chat=w.chat AND e.turn=w.turn ORDER BY e.seq DESC LIMIT 1),
          chats.updated), json_extract(w.data,'$.status'), x.owner IS NOT NULL
          FROM team_workflows w JOIN chats ON chats.id=w.chat JOIN teams ON teams.id=chats.team
          LEFT JOIN workflow_execution x ON x.chat=w.chat AND x.turn=w.turn WHERE teams.project=:project
      ), recent AS (
        SELECT kind, teamId, chatId, title, turn, updated FROM runs
          WHERE NOT owned AND :filter <> 'running' AND (status IN ('completed','cancelled')) = (:filter = 'finished')
          ORDER BY updated DESC LIMIT 100
      )
      SELECT kind, teamId, chatId, title, turn, updated FROM runs WHERE owned AND :filter <> 'finished'
      UNION ALL SELECT * FROM recent
    `).all({ project, filter });
  }

  saveWorkflow(chat, run) {
    this.db.prepare("INSERT INTO team_workflows VALUES (?, ?, ?) ON CONFLICT(chat, turn) DO UPDATE SET data=excluded.data")
      .run(chat, run.turn, JSON.stringify(run));
  }

  workflow(chat, turn) {
    const row = turn === undefined
      ? this.db.prepare("SELECT data FROM team_workflows WHERE chat=? ORDER BY rowid DESC LIMIT 1").get(chat)
      : this.db.prepare("SELECT data FROM team_workflows WHERE chat=? AND turn=?").get(chat, turn);
    return row ? JSON.parse(row.data) : null;
  }

  message(chat, id) {
    const row = this.db.prepare("SELECT data FROM messages WHERE chat=? AND id=?").get(chat, id);
    return row ? JSON.parse(row.data) : null;
  }

  userMessage(chat, turn) {
    const row = this.db.prepare("SELECT data FROM messages WHERE chat=? AND turn=? AND json_extract(data, '$.kind')='user' ORDER BY seq LIMIT 1").get(chat, turn);
    return row ? JSON.parse(row.data) : null;
  }

  turnHasSearch(chat, turn) {
    return Boolean(this.db.prepare(`SELECT 1 FROM messages WHERE chat=? AND turn=? AND
      (json_extract(data, '$.kind')='search' OR (json_extract(data, '$.kind')='progress' AND json_extract(data, '$.name')='网页搜索')) LIMIT 1`).get(chat, turn));
  }

  hasMessagePatch(chat, id) {
    return Boolean(this.db.prepare("SELECT 1 FROM patches WHERE chat=? AND message=?").get(chat, id));
  }

  cancelExecution(chat, run, epoch) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare("UPDATE workflow_execution SET epoch=epoch+1 WHERE chat=? AND turn=? AND epoch=? AND owner IS NULL")
        .run(chat, run.turn, epoch).changes;
      if (updated) {
        this.saveWorkflow(chat, run);
        this.addWorkflowEvent(chat, run.turn, { kind: "cancelled", text: "用户已取消团队任务。" });
        this.reports.workflow(chat, run);
      }
      this.db.exec("COMMIT");
      return Boolean(updated);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  execution(chat, turn) {
    const row = this.db.prepare("SELECT config, epoch, owner, pid FROM workflow_execution WHERE chat=? AND turn=?").get(chat, turn);
    return row ? { ...row, config: JSON.parse(row.config) } : null;
  }

  workflowEvents(chat, turn, after = 0) {
    return this.db.prepare("SELECT seq, data FROM workflow_events WHERE chat=? AND turn=? AND seq>? ORDER BY seq LIMIT 100")
      .all(chat, turn, after).map(row => ({ seq: row.seq, ...JSON.parse(row.data) }));
  }

  addWorkflowEvent(chat, turn, event) {
    this.db.prepare("INSERT INTO workflow_events(chat, turn, data) VALUES (?, ?, ?)")
      .run(chat, turn, JSON.stringify({ at: Date.now(), ...event }));
  }

  createExecution(chat, run, config, owner, user, receipt, audit) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.saveWorkflow(chat, run);
      this.db.prepare("INSERT INTO workflow_execution VALUES (?, ?, ?, 1, ?, ?)")
        .run(chat, run.turn, JSON.stringify(config), owner, process.pid);
      const message = this.add(chat, run.turn, user);
      if (receipt) this.db.prepare("INSERT INTO dialogue_handoff_receipts VALUES (?,?,?,?)")
        .run(receipt.ticket, receipt.fingerprint, run.turn, message.id);
      if (audit) this.companionAudit.add(chat, audit, "accepted", run.turn);
      this.addWorkflowEvent(chat, run.turn, { kind: "started", text: "研究工作流已提交。" });
      this.db.exec("COMMIT");
      return message;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  claimExecution(chat, run, epoch, owner, event, audit) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const claimed = this.db.prepare("UPDATE workflow_execution SET epoch=epoch+1, owner=?, pid=? WHERE chat=? AND turn=? AND epoch=? AND owner IS NULL")
        .run(owner, process.pid, chat, run.turn, epoch).changes;
      if (claimed) {
        this.saveWorkflow(chat, run);
        this.addWorkflowEvent(chat, run.turn, event);
        if (audit) this.companionAudit.add(chat, audit, "accepted", run.turn);
      }
      this.db.exec("COMMIT");
      return Boolean(claimed);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  checkpoint(chat, run, owner, event, release = false, answer) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const owned = this.db.prepare("SELECT 1 FROM workflow_execution WHERE chat=? AND turn=? AND owner=?").get(chat, run.turn, owner);
      if (owned) {
        const stage = run.coordinationStage;
        if (stage && !this.workflow(chat, run.turn)?.coordinationStage) {
          this.add(chat, run.turn, { kind: "answer", mode: "workflow", roleId: "main", name: stage.name, workflowStage: true,
            text: "首轮已交付 " + stage.delivered + " 项，未交付 " + stage.unsettled + " 项。" +
              (stage.directed ? "已安排一项定向修订。" : "本阶段没有需要定向修订的问题。") +
              (stage.issueSummary ? " " + stage.issueSummary : "") });
        }
        this.saveWorkflow(chat, run);
        if (event) this.addWorkflowEvent(chat, run.turn, event);
        const saved = answer ? this.add(chat, run.turn, answer) : undefined;
        if (release) this.reports.workflow(chat, run, saved);
        if (release) this.db.prepare("UPDATE workflow_execution SET owner=NULL, pid=NULL WHERE chat=? AND turn=? AND owner=?")
          .run(chat, run.turn, owner);
      }
      this.db.exec("COMMIT");
      return Boolean(owned);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  linkPatch(chat, message, data, previous) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO patches VALUES (?, ?, ?, ?)").run(data.id, chat, message, JSON.stringify(data));
      if (previous) this.updatePatch(chat, {
        ...previous, status: "SUPERSEDED", supersededBy: data.id, approvalId: undefined, approvalSummary: undefined,
      });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  patch(chat, id) {
    const row = typeof id === "string" && this.db.prepare("SELECT data FROM patches WHERE chat = ? AND id = ?").get(chat, id);
    if (!row) throw new Error("当前会话没有此补丁。");
    return JSON.parse(row.data);
  }

  updatePatch(chat, data) {
    this.db.prepare("UPDATE patches SET data = ? WHERE chat = ? AND id = ?").run(JSON.stringify(data), chat, data.id);
  }
}

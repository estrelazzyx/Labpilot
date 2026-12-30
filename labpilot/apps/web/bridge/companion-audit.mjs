const days = 30 * 24 * 60 * 60_000;
const perChat = 50;
const globalLimit = 2000;

export class CompanionAudit {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS companion_action_audit (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        device TEXT NOT NULL, alias TEXT NOT NULL, at INTEGER NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('start','pause','resume')),
        outcome TEXT NOT NULL CHECK(outcome IN ('accepted','rejected')),
        turn TEXT, FOREIGN KEY(chat, turn) REFERENCES team_workflows(chat, turn)
      );
      CREATE INDEX IF NOT EXISTS companion_action_chat ON companion_action_audit(chat, seq);
      CREATE INDEX IF NOT EXISTS companion_action_at ON companion_action_audit(at);
    `);
  }

  prune(now) {
    this.db.prepare("DELETE FROM companion_action_audit WHERE at < ?").run(now - days);
  }

  add(chat, { id, device, alias, at, action }, outcome, turn = null) {
    this.prune(at);
    this.db.prepare("INSERT INTO companion_action_audit(id,chat,device,alias,at,action,outcome,turn) VALUES (?,?,?,?,?,?,?,?)")
      .run(id, chat, device, alias, at, action, outcome, turn);
    this.db.prepare(`DELETE FROM companion_action_audit WHERE chat=? AND seq < (
      SELECT seq FROM companion_action_audit WHERE chat=? ORDER BY seq DESC LIMIT 1 OFFSET ?
    )`).run(chat, chat, perChat - 1);
    this.db.prepare(`DELETE FROM companion_action_audit WHERE seq < (
      SELECT seq FROM companion_action_audit ORDER BY seq DESC LIMIT 1 OFFSET ?
    )`).run(globalLimit - 1);
  }

  reject(chat, audit, turn) {
    if (!this.db.prepare("SELECT 1 FROM companion_action_audit WHERE id=?").get(audit.id)) this.add(chat, audit, "rejected", turn);
  }

  list(project, team, chat, now) {
    this.prune(now);
    return this.db.prepare(`SELECT a.id,a.device,a.alias,a.at,a.action,a.outcome,a.turn FROM companion_action_audit a
      JOIN chats c ON c.id=a.chat JOIN teams t ON t.id=c.team
      WHERE t.project=? AND t.id=? AND c.id=? AND c.role='main' ORDER BY a.seq DESC LIMIT ?`)
      .all(project, team, chat, perChat);
  }

  last(chat, device, now) {
    return this.db.prepare(`SELECT action,outcome,at FROM companion_action_audit
      WHERE chat=? AND device=? AND at>=? ORDER BY seq DESC LIMIT 1`).get(chat, device, now - days);
  }
}

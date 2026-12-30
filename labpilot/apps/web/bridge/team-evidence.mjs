import { createHash, randomUUID } from "node:crypto";
import { canReuseEvidenceOrigin, evidenceScore, evidenceTerms } from "../src/agent/evidence-wire.ts";
import { validateKnowledgeDocument } from "../src/agent/knowledge-wire.ts";

const maxExcerpt = 280;
const hash = text => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function evidenceCandidates(sources, question) {
  const query = evidenceTerms(question);
  return sources.map(source => ({ ...source, citationId: "L-" + hash(JSON.stringify(source)) }))
    .filter(source => evidenceScore(query, source.excerpt) > 0).slice(0, 3);
}

export function verifiedEvidence(output, candidates, question) {
  let result;
  try { result = JSON.parse(output.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1")); }
  catch { return; }
  if (!result || typeof result !== "object" || Object.keys(result).length !== 2
    || typeof result.citationId !== "string" || typeof result.excerpt !== "string") return;
  const source = candidates.find(item => item.citationId === result.citationId);
  const excerpt = result.excerpt.trim();
  if (!source || excerpt.length < 12 || excerpt.length > maxExcerpt || /[\p{Cc}\p{Cf}]/u.test(excerpt)
    || !evidenceScore(evidenceTerms(question), excerpt)) return;
  const index = source.excerpt.indexOf(excerpt);
  if (index < 0) return;
  try { validateKnowledgeDocument("evidence.txt", source.name + "\n" + excerpt); }
  catch { return; }
  if (/(?:密码|密钥|凭据|令牌|password|token|api[ _-]?key)\s*[:=：]|\bBearer\s+[\w.-]{12,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/iu.test(excerpt + " " + source.name)) return;
  const from = source.from + source.excerpt.slice(0, index).split("\n").length - 1;
  if (from > source.to) return;
  return { citationId: "L-" + hash(JSON.stringify([source.citationId, from, excerpt])), name: source.name,
    version: source.version, from, to: from, excerpt };
}

export function matchesBundledCitation(citation, sources) {
  return sources.some(source => source.name === citation.name && source.version === citation.version
    && source.excerpt.split("\n")[citation.from - source.from]?.includes(citation.excerpt)
    && citation.citationId === "L-" + hash(JSON.stringify(["L-" + hash(JSON.stringify(source)), citation.from, citation.excerpt])));
}

export const evidenceReferences = notes => notes.map(({ id, sourceChatId, sourceMessageId, citation }) =>
  ({ id, sourceChatId, sourceMessageId, citationId: citation.citationId }));
export const evidenceInput = notes => notes.map(({ citation }) => citation);

export class TeamEvidence {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_evidence_settings (
        team TEXT NOT NULL REFERENCES teams(id), role TEXT NOT NULL, profile TEXT NOT NULL, enabled INTEGER NOT NULL,
        PRIMARY KEY(team, role, profile)
      );
      CREATE TABLE IF NOT EXISTS team_evidence (
        id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id), role TEXT NOT NULL, profile TEXT NOT NULL,
        library TEXT NOT NULL, chat TEXT NOT NULL REFERENCES chats(id), turn TEXT NOT NULL,
        message TEXT NOT NULL REFERENCES messages(id), citation TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        UNIQUE(chat, turn)
      );
      CREATE INDEX IF NOT EXISTS team_evidence_role ON team_evidence(team, role, profile);
    `);
  }

  scope(chat, member) {
    return [chat.teamId, member.id, member.profile ?? ""];
  }

  enabled(chat, member) {
    return this.db.prepare("SELECT enabled FROM team_evidence_settings WHERE team=? AND role=? AND profile=?")
      .get(...this.scope(chat, member))?.enabled !== 0;
  }

  records(chat, member, limit = -1) {
    return this.db.prepare(`SELECT id, library, enabled, turn, chat AS sourceChatId, message AS sourceMessageId, citation
      FROM team_evidence WHERE team=? AND role=? AND profile=? ORDER BY rowid DESC LIMIT ?`)
      .all(...this.scope(chat, member), limit).map(row => ({ ...row, citation: JSON.parse(row.citation) }));
  }

  current(note, isSourceCurrent) {
    const origin = this.store.userMessage(note.sourceChatId, note.turn);
    return !!origin?.evidenceRequest && origin.evidencePrivate !== true && canReuseEvidenceOrigin(origin.text, origin.evidenceExplicit === true)
      && isSourceCurrent(note.citation, note.library);
  }

  status(chat, member, isSourceCurrent) {
    return { enabled: this.enabled(chat, member), notes: this.records(chat, member)
      .map(({ turn, library, ...note }) => ({ ...note, current: this.current({ ...note, turn, library }, isSourceCurrent) })) };
  }

  change(chat, member, command, isSourceCurrent) {
    const scope = this.scope(chat, member);
    const { action, evidenceId, enabled } = command;
    if (command.type === "team_evidence_settings") {
      if (typeof enabled !== "boolean") throw new Error("无效的自动证据设置。");
      this.db.prepare(`INSERT INTO team_evidence_settings VALUES (?,?,?,?) ON CONFLICT(team,role,profile) DO UPDATE SET enabled=excluded.enabled`)
        .run(...scope, Number(enabled));
    } else {
      if (!["enable", "disable", "delete"].includes(action) || typeof evidenceId !== "string") throw new Error("无效的证据操作。");
      const filter = [evidenceId, ...scope];
      const change = action === "delete" ? this.db.prepare("DELETE FROM team_evidence WHERE id=? AND team=? AND role=? AND profile=?").run(...filter)
        : this.db.prepare("UPDATE team_evidence SET enabled=? WHERE id=? AND team=? AND role=? AND profile=?").run(Number(action === "enable"), ...filter);
      if (!change.changes) throw new Error("此角色没有该条证据。");
    }
    return this.status(chat, member, isSourceCurrent);
  }

  save(chat, member, library, message, citation) {
    const scope = this.scope(chat, member);
    this.db.prepare(`INSERT INTO team_evidence (id,team,role,profile,library,chat,turn,message,citation) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(chat,turn) DO NOTHING`)
      .run(randomUUID(), ...scope, library, chat.id, message.turn, message.id, JSON.stringify(citation));

  }

  relevant(chat, member, library, question, isSourceCurrent) {
    if (!library || !this.enabled(chat, member)) return [];
    const query = evidenceTerms(question);
    const used = new Set();
    return this.records(chat, member, 250).filter(note => note.enabled && note.library === library)
      .map(note => ({ note, score: evidenceScore(query, note.citation.excerpt) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score).map(({ note }) => note)
      .filter(note => {
        if (used.has(note.citation.citationId) || !this.current(note, isSourceCurrent)) return false;
        used.add(note.citation.citationId);
        return true;
      }).slice(0, 3);
  }
}

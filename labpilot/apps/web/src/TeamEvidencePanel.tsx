import { useEffect, useState } from "react";
import type { ClientCommand } from "./agent/types";
import type { EvidenceReference, EvidenceStatus } from "./agent/team-wire";

export function TeamEvidencePanel({ scope, request, openSource }: {
  scope: { scope: string; teamId: string; chatId: string };
  request: (command: ClientCommand) => Promise<unknown>;
  openSource: (source: EvidenceReference) => void;
}) {
  const [state, setState] = useState<EvidenceStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState("");
  const { scope: project, teamId, chatId } = scope;
  useEffect(() => {
    let current = true;
    void request({ scope: project, teamId, chatId, type: "team_evidence_list" }).then(result => {
      if (current) setState(result as EvidenceStatus);
    }).catch(cause => { if (current) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { current = false; };
  }, [project, teamId, chatId, request]);
  const change = async (command: ClientCommand) => {
    setBusy(true); setError("");
    try {
      setState(await request(command) as EvidenceStatus);
      setDeleting("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <section className="team-evidence-panel team-memory-list">
    <h3>团队证据</h3>
    <small>仅此角色在同团队群聊使用相关证据。关闭或删除只影响之后的请求。</small>
    {state && <label className="team-inline">
      <input type="checkbox" checked={state.enabled} disabled={busy}
        onChange={event => void change({ ...scope, type: "team_evidence_settings", enabled: event.target.checked })} />
      自动保存和复用
    </label>}
    {!state?.notes.length && !error && <p>{state ? "暂无通过核对的证据。" : "正在读取团队证据…"}</p>}
    {state?.notes.map(note => <article key={note.id}>
      <strong>{!note.current ? "已停止复用" : note.enabled ? "已启用" : "已停用"} · {note.citation.citationId}</strong>
      <p>{note.citation.excerpt}</p>
      <small>{note.citation.name} · 第 {note.citation.from} 行</small>
      <button type="button" onClick={() => openSource({ ...note, citationId: note.citation.citationId })}>查看私聊出处</button>
      <div className="team-actions">
        <button type="button" disabled={busy} onClick={() => void change({ ...scope, type: "team_evidence_change",
          evidenceId: note.id, action: note.enabled ? "disable" : "enable" })}>{note.enabled ? "停用" : "启用"}</button>
        {deleting === note.id ? <>
          <button type="button" disabled={busy} onClick={() => void change({ ...scope, type: "team_evidence_change", evidenceId: note.id, action: "delete" })}>确认删除</button>
          <button type="button" disabled={busy} onClick={() => setDeleting("")}>取消删除</button>
        </> : <button type="button" disabled={busy} onClick={() => setDeleting(note.id)}>删除</button>}
      </div>
    </article>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}

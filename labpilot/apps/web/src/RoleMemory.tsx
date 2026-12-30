import { useEffect, useRef, useState } from "react";
import type { ClientCommand } from "./agent/types";
import type { MemoryPreview, MemorySource, RoleMemory, TeamMessage } from "./agent/team-wire";

type Request = (command: ClientCommand, timeout?: number) => Promise<unknown>;
type Location = { scope: string; teamId: string; chatId: string };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function RoleMemoryDialog({ message, scope, request, onClose, onSaved }: {
  message: TeamMessage; scope: Location; request: Request; onClose: () => void; onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const original = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(message.text.slice(0, 600));
  const [preview, setPreview] = useState<MemoryPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="team-handoff-dialog team-memory-dialog" aria-labelledby="team-memory-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy || !text.trim()) return;
      setBusy(true); setError("");
      try {
        if (preview) {
          await request({ ...scope, type: "team_memory_save", ticket: preview.ticket, confirmed: true });
          onSaved();
        } else setPreview(await request({ ...scope, type: "team_memory_preview", messageId: message.id, text }) as MemoryPreview);
      } catch (cause) { setError(errorText(cause)); }
      finally { setBusy(false); }
    }}>
      <h2 id="team-memory-title">{preview ? "确认保存角色记忆" : "选取私聊记忆"}</h2>
      {preview ? <>
        <dl className="team-memory-scope">
          <dt>项目</dt><dd>{preview.project}</dd><dt>团队</dt><dd>{preview.team}</dd><dt>角色</dt><dd>{preview.role}</dd>
          <dt>用途</dt><dd>{preview.purpose}</dd>
        </dl>
        <blockquote>{preview.text}</blockquote>
        <small>保存本身只写入本机。使用时，这段文字会交给该角色的模型供应商，回复可能反映记忆内容。</small>
      </> : <>
        {message.text.length > 600 && <details><summary>从较长原文选取</summary>
          <textarea ref={original} aria-label="私聊原文" readOnly value={message.text} rows={4} />
          <button type="button" onClick={() => {
            const field = original.current;
            if (field && field.selectionEnd > field.selectionStart) setText(field.value.slice(field.selectionStart, Math.min(field.selectionEnd, field.selectionStart + 600)));
          }}>使用选中文字</button>
        </details>}
        <label>保存原文片段<textarea rows={4} required maxLength={600} value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
        <small>保留原消息中的一段连续文字，最多 600 个字符。{text.length}/600</small>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="team-actions">
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        {preview && <button type="button" disabled={busy} onClick={() => { setPreview(undefined); setError(""); }}>重选片段</button>}
        <button className="primary" disabled={busy || !text.trim()}>{preview ? "确认保存" : "预览记忆"}</button>
      </div>
    </form>
  </dialog>;
}

export function RoleMemoryList({ scope, role, request, openSource }: {
  scope: Location; role: string; request: Request; openSource: (source: MemorySource) => void;
}) {
  const [notes, setNotes] = useState<RoleMemory[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState("");
  const { scope: project, teamId, chatId } = scope;
  useEffect(() => {
    let current = true;
    void request({ scope: project, teamId, chatId, type: "team_memory_list" }).then(result => {
      if (current) setNotes(result as RoleMemory[]);
    }).catch(cause => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [project, teamId, chatId, request]);
  const change = async (memoryId: string, action: "enable" | "disable" | "delete") => {
    setBusy(true); setError("");
    try {
      setNotes(await request({ ...scope, type: "team_memory_change", memoryId, action }) as RoleMemory[]);
      setDeleting("");
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };
  return <section className="team-memory-list">
    <h3>{role}的团队记忆</h3>
    <small>群聊点名并勾选使用时，最多发送最近三条启用记忆。停用或删除只影响之后的请求。</small>
    {!notes?.length && !error && <p>{notes ? "从私聊消息选取一段文字开始。" : "正在读取记忆…"}</p>}
    {notes?.map(note => <article key={note.id}>
      <strong>{note.enabled ? "已启用" : "已停用"} · #{note.id.slice(0, 6)}</strong>
      <p>{note.text}</p>
      <button type="button" title={note.sourceTitle} onClick={() => openSource(note)}>查看私聊原消息</button>
      <div className="team-actions">
        <button type="button" disabled={busy} onClick={() => void change(note.id, note.enabled ? "disable" : "enable")}>{note.enabled ? "停用" : "启用"}</button>
        {deleting === note.id ? <>
          <button type="button" disabled={busy} onClick={() => void change(note.id, "delete")}>确认删除</button>
          <button type="button" disabled={busy} onClick={() => setDeleting("")}>取消删除</button>
        </> : <button type="button" disabled={busy} onClick={() => setDeleting(note.id)}>删除</button>}
      </div>
    </article>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}

import { useEffect, useRef, useState } from "react";
import type { TeamHandoff } from "./agent/team-wire";

export function HandoffDialog({ preview, onClose, onConfirm }: {
  preview: TeamHandoff;
  onClose: () => void;
  onConfirm: (ticket: string, recipientId: string, text: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recipient, setRecipient] = useState("");
  const [text, setText] = useState("请按你的角色职责核对这条交付，说明证据缺口及下一步。");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className="team-handoff-dialog" aria-labelledby="team-handoff-title"
    onCancel={event => { event.preventDefault(); if (!sending) onClose(); }}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (!recipient || !text.trim() || sending) return;
      setSending(true); setError("");
      try { await onConfirm(preview.ticket, recipient, text); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { setSending(false); }
    }}>
      <h2 id="team-handoff-title">确认单轮交接</h2>
      <small>{preview.payload.name} · {preview.payload.title}</small>
      <blockquote>{preview.payload.text}</blockquote>
      <label>当前会话收件人<select required value={recipient} disabled={sending} onChange={event => setRecipient(event.target.value)}>
        <option value="">选择已配置角色</option>
        {preview.recipients.map(role => <option key={role.id} value={role.id}>{role.name} · {role.model.provider}/{role.model.id}</option>)}
      </select></label>
      <label>这一轮的要求<textarea required rows={3} maxLength={2000} disabled={sending} value={text} onChange={event => setText(event.target.value)} /></label>
      <small>本轮会发送以上正文和要求，并附上收件人的预设只读资料。原引用编号已移除。</small>
      {!preview.recipients.length && <p>本会话暂无其他可用模型的角色。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="team-actions">
        <button type="button" disabled={sending} onClick={onClose}>取消</button>
        <button className="primary" disabled={sending || !recipient || !text.trim()}>{sending ? "发送中…" : "确认并发送这一轮"}</button>
      </div>
    </form>
  </dialog>;
}

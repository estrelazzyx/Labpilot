import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import type { DesktopView, DialogueHandoffMode, DialogueHandoffPreview, DialogueHandoffResult, TaskTemplate } from "./agent/desktop-wire";
import { HandoffEvidencePicker } from "./WorkflowEvidence";
import { handoffCredentialWarning, handoffTextIssue, type HandoffEvidenceCandidate } from "./agent/knowledge-wire";
import "./dialogue-handoff.css";

export type HandoffSource = { ref: string; text: string; selected: string };

export function DialogueHandoff({ source, connected, request, onClose, onOpen, onSubmitted }: {
  source: HandoffSource; connected: boolean; request: (command: ClientCommand, timeout?: number) => Promise<unknown>;
  onSubmitted: (result: DialogueHandoffResult) => void;
  onClose: () => void; onOpen: (view: DesktopView, workflowTurn?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const [preview, setPreview] = useState<DialogueHandoffPreview>();
  // A rich selection can span Markdown delimiters. Never silently widen it to the whole reply.
  const invalidSelection = source.selected.length > 1200 || !source.text.includes(source.selected);
  const [text, setText] = useState(invalidSelection ? "" : source.selected || (source.text.length <= 1200 ? source.text : ""));
  const [mode, setMode] = useState<DialogueHandoffMode>("discussion");
  const [requirements, setRequirements] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [showTemplates, setShowTemplates] = useState(false);
  const [templates, setTemplates] = useState<TaskTemplate[]>();
  const [templateId, setTemplateId] = useState("");
  const template = templates?.find(item => item.id === templateId);
  const [teamId, setTeamId] = useState("");
  const [chatId, setChatId] = useState("");
  const [evidence, setEvidence] = useState<HandoffEvidenceCandidate[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canApplyTemplate = Boolean(template && !taskTitle.trim() && !requirements.trim() && !busy);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<DialogueHandoffResult>();
  const workflow = mode === "workflow";
  const targets = preview?.targets.flatMap(team => {
    const chats = workflow ? team.chats.filter(chat => chat.workflow) : team.chats;
    return chats.length ? [{ ...team, chats }] : [];
  });
  const team = targets?.find(item => item.id === teamId);
  const destination = team?.chats.find(item => item.id === chatId);
  const supportsWorkflow = preview?.targets.some(target => target.chats.some(chat => chat.workflow));
  const sourceIssue = handoffTextIssue(source.text);
  const excerptIssue = text ? handoffTextIssue(text) : undefined;
  const requirementIssue = workflow && requirements.trim() ? handoffTextIssue(requirements.trim()) : undefined;
  const titleIssue = workflow && taskTitle.trim() ? handoffTextIssue(taskTitle.trim()) : undefined;
  const credential = [sourceIssue, excerptIssue, requirementIssue, titleIssue].includes("credential");
  const valid = !!text.trim() && text.length <= 1200 && source.text.includes(text) && !sourceIssue && !excerptIssue && !requirementIssue && !titleIssue;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (!connected || preview || sourceIssue) return;
    let active = true;
    setError("");
    void request({ type: "desktop_handoff_prepare", sourceRef: source.ref }, 6000).then(value => {
      if (active) setPreview(value as DialogueHandoffPreview);
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [attempt, connected, preview, request, source.ref, sourceIssue]);
  useEffect(() => {
    if (!showTemplates || !workflow || !connected) return;
    let current = true;
    void request({ type: "desktop_task_templates" }).then(value => {
      if (current) setTemplates(value as TaskTemplate[]);
    }).catch(cause => { if (current) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { current = false; };
  }, [connected, request, showTemplates, workflow]);
  const submit = async () => {
    if (!preview || !connected || !destination || !valid || locked.current || result) return;
    locked.current = true; setBusy(true); setError("");
    try {
      const received = await request({ type: "desktop_handoff_send", ticket: preview.ticket, teamId, chatId, excerpt: text,
        ...(workflow ? { mode: "workflow", requirements: requirements.trim(), taskTitle: taskTitle.trim(), ...(evidence.length ? { evidenceIds: evidence.map(item => item.id) } : {}) } : { mode: "discussion" }),
      }, 7000) as DialogueHandoffResult;
      setResult(received);
      onSubmitted(received);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { locked.current = false; setBusy(false); }
  };

  return <dialog className="dialogue-handoff" data-handoff-mode={mode} ref={dialog} aria-labelledby="dialogue-handoff-heading"
    onCancel={event => { event.preventDefault(); if (!locked.current) onClose(); }}>
    <header><h2 id="dialogue-handoff-heading">交给团队</h2>
      <button type="button" className="handoff-icon" disabled={busy} onClick={onClose} aria-label="关闭交接"><X size={17} /></button>
    </header>
    {result ? <div className="handoff-body" role="status">
      <p>{result.mode === "workflow" ? "研究任务已提交。可在任务板或运行中心查看进度。" : "团队已接收这段文字，已发起一轮只读讨论。"}</p>
      <button type="button" className="handoff-primary" onClick={() => {
        onClose(); onOpen(result.view, result.mode === "workflow" ? result.turn : undefined);
      }}>{result.mode === "workflow" ? "打开任务板" : "打开群聊"} <ArrowUpRight size={15} /></button>
      {result.mode === "workflow" && <button type="button" onClick={onClose}>留在当前对话</button>}
    </div> : <>
      <div className="handoff-body">
        <small title={preview?.project}>{preview ? "当前项目 · " + (preview.project.split(/[\\/]/).filter(Boolean).at(-1) ?? preview.project) : sourceIssue ? "这条回复不可交接" : "正在核对当前对话和目标…"}</small>
        <fieldset className="handoff-mode">
          <legend>交接方式</legend>
          <label><input type="radio" name="handoff-mode" checked={!workflow} disabled={busy}
            onChange={() => { setMode("discussion"); setEvidence([]); setError(""); }} />一轮讨论</label>
          <label><input type="radio" name="handoff-mode" checked={workflow} disabled={busy || !supportsWorkflow}
            onChange={() => { setMode("workflow"); setTeamId(""); setChatId(""); setEvidence([]); setError(""); }} />研究工作流</label>
        </fieldset>
        {preview && !supportsWorkflow && <small>当前项目没有配置好研究工作流角色的群聊。</small>}
        {invalidSelection && !text && !sourceIssue && <small role="status">选区与原文不连续或超过 1200 字，请从“查看原文”中选取连续文字。</small>}
        <label>交接摘录 <span>{text.length}/1200</span>
          <textarea rows={workflow ? 3 : 4} value={sourceIssue ? "" : text} maxLength={1200} disabled={busy || Boolean(sourceIssue)} onChange={event => setText(event.target.value)}
            placeholder="粘贴本条回复中的连续文字" />
        </label>
        {workflow && <details className="handoff-templates" open={showTemplates} onToggle={event => setShowTemplates(event.currentTarget.open)}>
          <summary>{taskTitle ? "任务标题 · " + taskTitle : "任务标题与项目模板"}</summary>
          <div className="handoff-template-fields">
            <label>任务标题<input value={taskTitle} maxLength={80} disabled={busy} onChange={event => setTaskTitle(event.target.value)} /></label>
            <div className="handoff-template-row">
              <label>项目模板<select aria-label="选取项目模板" value={templateId} disabled={busy || !templates?.length}
                onChange={event => setTemplateId(event.target.value)}>
                <option value="">{templates?.length ? "请选择" : templates ? "当前项目无模板" : "正在读取模板"}</option>
                {templates?.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select></label>
              <button type="button" disabled={!canApplyTemplate} onClick={() => {
                if (canApplyTemplate && template) { setTaskTitle(template.title); setRequirements(template.requirements); }
              }}>预填模板</button>
            </div>
            {!!template && !canApplyTemplate && <small>标题或交付要求已有文字，保留当前草稿。</small>}
          </div>
        </details>}
        {workflow && <label>交付要求（可选） <span>{requirements.length}/600</span>
          <textarea className="handoff-requirements" rows={2} value={requirements} maxLength={600} disabled={busy || Boolean(sourceIssue)}
            onChange={event => setRequirements(event.target.value)} placeholder="例如：列出三项复核步骤，并标明缺少的证据" />
        </label>}
        {credential ? <p role="alert">{handoffCredentialWarning}</p>
          : requirementIssue || titleIssue ? <p role="alert">任务标题和交付要求须为纯文本。</p>
          : (sourceIssue || (text && !valid)) && <p role="status">请选择原回复中的一段连续纯文本。</p>}
        {!sourceIssue && <details><summary>核对原回复</summary><pre>{source.text}</pre></details>}
        <div className="handoff-targets">
          <label>团队<select value={teamId} disabled={!preview || !connected || busy} onChange={event => { setTeamId(event.target.value); setChatId(""); setEvidence([]); }}>
            <option value="">选择同项目团队</option>
            {targets?.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select></label>
          <label>群聊<select value={chatId} disabled={!team || !connected || busy} onChange={event => { setChatId(event.target.value); setEvidence([]); }}>
            <option value="">选择群聊</option>
            {team?.chats.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
          </select></label>
        </div>
        {workflow && destination && (destination.evidenceLibrary && preview
          ? <HandoffEvidencePicker key={teamId + "/" + chatId} teamId={teamId} chatId={chatId} ticket={preview.ticket}
              library={destination.evidenceLibrary} recipients={destination.recipients ?? []} request={request}
              selected={evidence} onChange={items => { setEvidence(items); setError(""); }} disabled={busy || !connected} />
          : <small>此群聊没有与当前团队一致的可用知识库，可直接提交文字。</small>)}
        {!workflow && <small>只发送上面这段文字。团队将核对它的证据缺口和下一步。</small>}
        {preview?.targets.length === 0 && <p>当前项目没有可选群聊。</p>}
        {!connected && <p role="status">连接恢复后可继续。</p>}
        {error && <p role="alert">{error}</p>}
        {error && !preview && connected && <button type="button" onClick={() => setAttempt(value => value + 1)}>重新核对</button>}
      </div>
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="handoff-primary" disabled={!connected || !preview || !valid || !destination || busy}
          onClick={() => void submit()}>{busy ? "正在发送…" : workflow ? "启动只读工作流" : "发送给团队"}</button>
        {workflow && <div className="handoff-scope" aria-label="模型输入范围">
          <strong className={evidence.length ? "handoff-kb-selected" : undefined}>
            {evidence.length ? "任务资料 · 本页文字和 " + evidence.length + " 段知识库证据" : "任务资料 · 仅本页文字"}
          </strong>
          <small>{evidence.length ? "提交已确认的文字和选定片段。任务使用上方群聊的可用角色。"
            : "提交已确认的摘录和交付要求。知识库、旧消息及文件均不读取。"}</small>
        </div>}
      </footer>
    </>}
  </dialog>;
}

import { MaterialRoutingSummary } from "./MaterialRoutingSummary";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import type { DesktopView, MaterialDocument, MaterialMode, MaterialPreview } from "./agent/desktop-wire";
import type { MaterialRouting } from "./agent/team-wire";
import { handoffTextIssue } from "./agent/knowledge-wire";
import "./dialogue-handoff.css";

type Request = (command: ClientCommand, timeout?: number) => Promise<unknown>;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function MaterialResearch({ connected, request, onClose, onTeam, onRun, group = false }: {
  group?: boolean; connected: boolean; request: Request; onClose: () => void; onTeam: () => void; onRun: (view: DesktopView, turn: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [documents, setDocuments] = useState<MaterialDocument[]>();
  const [documentId, setDocumentId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [mode, setMode] = useState<MaterialMode>(group ? "team" : "single");
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<MaterialPreview>();
  const [routing, setRouting] = useState<MaterialRouting>();
  const item = documents?.find(item => item.id === documentId);
  const target = item?.targets.find(row => row.teamId === teamId) ?? (item?.targets.length === 1 ? item.targets[0] : undefined);
  const confirmed = preview && "ticket" in preview ? preview : undefined;
  const needsPlan = Boolean(confirmed?.mode === "team" && confirmed.target.automatic?.length && !routing);
  const issue = question.trim() && handoffTextIssue(question);
  const blocked = mode === "single" ? target?.singleBlocked : target?.blocked;
  const valid = Boolean(connected && target && !blocked && question.trim() && !issue);

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    void request({ type: "desktop_material_options" }).then(value => {
      if (active) setDocuments(value as MaterialDocument[]);
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [request, connected]);

  const proceed = async () => {
    if (!valid || !target || lock.current || routing?.blocked) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if (confirmed && needsPlan) {
        setRouting(await request({ type: "desktop_material_plan", ticket: confirmed.ticket }, 24000) as MaterialRouting);
      } else if (confirmed) {
        const result = await request({ type: "desktop_material_submit", ticket: confirmed.ticket }) as { turn: string; view: DesktopView };
        onRun(result.view, result.turn);
      } else {
        setPreview(await request({ type: "desktop_material_preview", teamId: target.teamId, documentId, question, mode }) as MaterialPreview);
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { lock.current = false; setBusy(false); }
  };
  const clear = () => { setPreview(undefined); setRouting(undefined); setError(""); };

  return <dialog className="dialogue-handoff material-research" ref={dialog} aria-labelledby="material-title"
    onCancel={event => { event.preventDefault(); if (!lock.current) onClose(); }}>
    <header><h2 id="material-title">用资料研究</h2><button className="handoff-icon" type="button"
      aria-label="关闭资料研究" disabled={busy} onClick={onClose}><X size={17} /></button></header>
    <div className="handoff-body">
      {confirmed ? <>
        <p>即将发送到 {confirmed.target.team} · {confirmed.target.chat}</p>
        <p><strong>问题</strong> {confirmed.question}</p>
        <p>研究方式 · {confirmed.mode === "single" ? "单模型" : "团队研究"}</p>
        {confirmed.mode === "team" && <small>先用同一资料生成单模型基准，再分工、独立找反证。只有通过原文字段核对的修正才会采纳。</small>}
        <section aria-label="即将发送的资料摘录">{confirmed.sources.map((source, index) => <div key={source.from}>
          <strong>[{index + 1}] {source.name} · 第 {source.from} 行</strong><small> · 版本 {source.version}</small>
          <pre>{source.excerpt}</pre>
        </div>)}</section>
        {needsPlan ? <p>由 {confirmed.target.planner?.provider} / {confirmed.target.planner?.id} 规划 {confirmed.target.automatic?.join("、")} 的能力要求。此步只发送任务类别和职责，资料发送另行确认。</p>
          : <MaterialRoutingSummary routing={routing ?? { assignments: confirmed.mode === "single" ? confirmed.target.routes.filter(route => route.roleId === "main") : confirmed.target.routes }} recipients />}
        {routing?.blocked && <button type="button" onClick={onTeam}>打开团队工作台</button>}
        <small>只发送上面的问题、摘录和这轮交付。已配置的外部模型厂商可能收到这些内容。历史、私聊和其他文档不加入。</small>
      </> : documents?.length ? <>
        <p>选一份当前项目已授权的资料，提出一个问题，再确认发送内容。</p>
        <label>项目资料<select aria-label="项目资料" disabled={busy} value={documentId} onChange={event => {
          setDocumentId(event.target.value); setTeamId(""); clear();
        }}><option value="">请选择资料</option>{documents.map(doc => <option key={doc.id} value={doc.id}>
          {doc.name} · {doc.library} · {doc.version}</option>)}</select></label>
        {(item?.targets.length ?? 0) > 1 && <label>研究团队<select aria-label="研究团队" value={teamId} disabled={busy}
          onChange={event => { setTeamId(event.target.value); clear(); }}><option value="">请选择团队</option>
          {item?.targets.map(row => <option key={row.teamId} value={row.teamId}>{row.team} · {row.chat}</option>)}</select></label>}
        {target && <small>负责 · {target.team} · {target.chat}</small>}
        {!group && <><label>研究方式<select aria-label="研究方式" value={mode} disabled={busy} onChange={event => {
          setMode(event.target.value === "team" ? "team" : "single"); clear();
        }}>
          <option value="single">单模型 · 一次分析</option><option value="team">团队 · 分工并独立审查</option>
        </select></label>
        <small>单模型适合查找与梳理。需要分工或复核时可选择团队，团队会发起多次模型调用。</small></>}
        {group && <small>任务将在这个群聊中运行。主 Agent 分工，最多两位无依赖角色同时执行。团队版本固定为最多 13 次模型调用。有效点名最多返修一次，提交可核查版本后由原提问角色回验一次。</small>}
        <label>问题<textarea aria-label="你的问题" maxLength={600} rows={3} disabled={busy} value={question}
          onChange={event => { setQuestion(event.target.value); clear(); }} /></label>
        {issue && <p role="alert">{issue === "credential" ? "问题疑似含有凭据，请移除后再试。" : "请输入普通文本问题。"}</p>}
        {blocked && <p role="alert">{blocked} <button type="button" onClick={onTeam}>打开团队工作台</button></p>}
        {preview && "empty" in preview && <p role="status">没有找到与问题匹配的可用摘录。请调整关键词或另选资料。</p>}
      </> : documents ? <><p>当前没有可选资料。请在团队工作台绑定知识库，设置主 Agent、独立审查及执行角色，并创建使用该配置的群聊。</p>
        <button type="button" onClick={onTeam}>打开团队工作台</button></>
        : <p role="status">{error ? "暂时无法读取资料。" : "正在读取项目资料…"}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer>{confirmed && <button type="button" disabled={busy} onClick={clear}>返回编辑</button>}
      <button className="handoff-primary" type="button" disabled={!valid || busy || Boolean(routing?.blocked)} onClick={() => void proceed()}>
        {busy ? "处理中…" : needsPlan ? "规划能力并查看评分" : confirmed ? "确认厂商并开始研究" : "预览发送内容"}
      </button></footer>
  </dialog>;
}

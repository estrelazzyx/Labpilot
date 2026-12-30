import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Download, Files, Plus, X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import type { DeliverableDetail, ProjectDeliverable, TaskTemplate } from "./agent/desktop-wire";
import { WorkflowEvidence } from "./WorkflowEvidence";
import { handoffTextIssue } from "./agent/knowledge-wire";
import "./project-work.css";

const statusLabels: Record<string, string> = {
  done: "已交付", completed: "已完成", partial: "部分完成", failed: "失败", cancelled: "已取消",
  interrupted: "已中断", blocked: "依赖缺失", waiting: "等待", running: "执行中",
};

const identity = (row: ProjectDeliverable) => JSON.stringify(row.key);

function exportMarkdown(item: DeliverableDetail) {
  const literal = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\[\]#*_!\x60]/g, char => "\\" + char);
  const content = "# " + literal(item.title) + "\n\n" + literal(item.team + " · " + item.author + " · " + statusLabel(item)) +
    "\n\n" + item.text.split(/\r?\n/).map(line => "> " + literal(line)).join("\n") + "\n";
  const evidence = item.evidence?.length ? "\n## 确认的知识库引用\n\n" + item.evidence.map(link =>
    "- " + literal(link.name) + " · 第 " + link.from + " 行 · 版本 " + link.version +
      (link.available ? "" : " · 原版本不可用")).join("\n") + "\n" : "";
  const url = URL.createObjectURL(new Blob([content, evidence], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "LabPilot-deliverable.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const statusLabel = (row: ProjectDeliverable) => statusLabels[row.status] ?? row.status;

export function ProjectWork({ project, connected, request, onClose, onOpen }: {
  project: string; connected: boolean; request: (command: ClientCommand) => Promise<unknown>; onClose: () => void;
  onOpen: (item: DeliverableDetail, continueReport: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const [tab, setTab] = useState<"delivery" | "templates">("delivery");
  const [entries, setEntries] = useState<ProjectDeliverable[]>();
  const [templates, setTemplates] = useState<TaskTemplate[]>();
  const [query, setQuery] = useState("");
  const [teamId, setTeamId] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<ProjectDeliverable>();
  const [item, setItem] = useState<DeliverableDetail>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [editor, setEditor] = useState<Pick<TaskTemplate, "id" | "title" | "requirements" | "revision">>();
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    search.current?.focus();
    return () => modal?.close();
  }, []);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void request({ type: tab === "delivery" ? "desktop_deliverables" : "desktop_task_templates" }).then(result => {
      if (!current) return;
      if (tab === "delivery") setEntries(result as ProjectDeliverable[]);
      else setTemplates(result as TaskTemplate[]);
    }).catch(cause => { if (current) setError(String(cause instanceof Error ? cause.message : cause)); });
    return () => { current = false; };
  }, [connected, project, request, tab]);
  useEffect(() => {
    if (!selected || !connected || tab !== "delivery") return;
    let current = true;
    void request({ type: "desktop_deliverable_read", key: selected.key }).then(result => {
      if (current) setItem(result as DeliverableDetail);
    }).catch(cause => { if (current) setError(String(cause instanceof Error ? cause.message : cause)); });
    return () => { current = false; };
  }, [connected, project, request, selected, tab]);
  useEffect(() => { if (item) detailHeading.current?.focus({ preventScroll: true }); }, [item]);

  const save = async () => {
    if (!editor || !validTemplate || locked.current || !connected) return;
    locked.current = true;
    setBusy(true); setError(""); setSaved("");
    try {
      const value = await request({ type: "desktop_task_template_save", templateId: editor.id, revision: editor.revision,
        title: editor.title, requirements: editor.requirements }) as TaskTemplate;
      setEditor(value);
      setTemplates(rows => [value, ...(rows ?? []).filter(row => row.id !== value.id)]);
      setSaved("模板已保存");
    } catch (cause) { setError(String(cause instanceof Error ? cause.message : cause)); }
    finally { locked.current = false; setBusy(false); }
  };
  const validTemplate = editor && !handoffTextIssue(editor.title) && !handoffTextIssue(editor.requirements);
  const suspicious = editor && [editor.title, editor.requirements].some(text => handoffTextIssue(text) === "credential");
  const teams = [...new Map((entries ?? []).map(row => [row.view.teamId, row.team])).entries()];
  const statuses = [...new Set((entries ?? []).map(row => row.status))];
  const parts = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = entries?.filter(row => (!teamId || row.view.teamId === teamId) && (!status || row.status === status) &&
    parts.every(part => [row.title, row.taskTitle, row.team, row.author].join(" ").toLocaleLowerCase().includes(part)));
  const changeTab = (next: typeof tab) => { setTab(next); setError(""); setSaved(""); };
  const clearSelection = () => { setSelected(undefined); setItem(undefined); setError(""); requestAnimationFrame(() => search.current?.focus()); };

  return <dialog ref={dialog} className="project-work" aria-labelledby="project-work-heading"
    data-tab={tab} data-detail={tab === "delivery" && !!selected} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div><Files size={18} aria-hidden="true" /><h2 id="project-work-heading">项目交付物</h2>
        <small title={project}>{project.split(/[\\/]/).filter(Boolean).at(-1)}</small></div>
      <button type="button" aria-label="关闭项目交付物" disabled={busy} onClick={onClose}><X size={17} /></button>
    </header>
    <nav aria-label="项目交付物与模板">
      <button type="button" disabled={busy} aria-pressed={tab === "delivery"} onClick={() => changeTab("delivery")}>交付物</button>
      <button type="button" disabled={busy} aria-pressed={tab === "templates"} onClick={() => changeTab("templates")}>任务模板</button>
    </nav>
    {!connected && <p className="project-work-error" role="status">等待本机连接。</p>}
    {error && <p className="project-work-error" role="alert">{error}</p>}
    {tab === "delivery" ? <div className="project-work-grid">
      <section className="project-work-list" aria-label="公开交付目录">
        <div className="project-work-filters">
          <input ref={search} aria-label="搜索交付物" placeholder="搜索标题、团队或角色" type="search" value={query} onChange={event => setQuery(event.target.value)} />
          <label>团队<select value={teamId} onChange={event => setTeamId(event.target.value)}>
            <option value="">全部团队</option>{teams.map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>
          <label>状态<select value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">所有状态</option>{statuses.map(value => <option key={value} value={value}>{statusLabels[value] ?? value}</option>)}</select></label>
        </div>
        {results?.length ? <ul>{results.map(row => <li key={identity(row)}><button type="button"
          aria-current={selected && identity(selected) === identity(row) ? "true" : undefined} onClick={() => {
            if (selected && identity(selected) === identity(row)) return;
            setItem(undefined); setSelected(row); setError("");
          }}>
          <strong>{row.title}</strong><small>{row.team} · {row.author} · {statusLabel(row)}</small>
        </button></li>)}</ul> : <p>{!entries ? "正在读取交付物…" : "没有匹配的公开交付物。"}</p>}
      </section>
      <section className="project-work-detail" aria-label="所选交付">
        <button className="project-work-back" type="button" onClick={clearSelection}><ArrowLeft size={15} /> 返回交付目录</button>
        {item ? <>
          <h3 ref={detailHeading} tabIndex={-1}>{item.title}</h3>
          <p className="project-work-meta">{item.team} · {item.author} · {statusLabel(item)}{item.version ? " · 第 " + item.version + " 版" : ""}</p>
          <p className="project-work-origin">来源 · {item.taskTitle} · {item.key.kind === "task" ? "角色任务" : "团队汇报"}</p>
          <pre>{item.text}</pre>
          {!!item.evidence?.length && <WorkflowEvidence links={item.evidence}
            scope={{ scope: project, teamId: item.view.teamId, chatId: item.view.chatId, turn: item.key.turn }}
            request={request} connected={connected} />}
          <div className="project-work-actions">
            <button type="button" disabled={!connected} onClick={() => onOpen(item, false)}>{item.key.kind === "task" || item.workflow ? "打开原任务" : "打开原汇报"} <ArrowUpRight size={14} /></button>
            <button type="button" onClick={() => exportMarkdown(item)}>导出 Markdown <Download size={14} /></button>
            <button type="button" className="primary" disabled={!item.canContinue || !connected} onClick={() => onOpen(item, true)}>{item.key.kind === "task" ? "通过任务汇报继续" : "到汇报继续"}</button>
          </div>
          {item.evidenceBlocked ? <small role="status">原证据已失效，此任务暂停继续处理。</small>
            : item.key.kind === "task" ? <small>{item.canContinue ? "继续时可核对原任务汇报和可选交付。"
            : "此任务暂无可用于继续处理的汇报。"}</small> : !item.canContinue && <small>归档群聊恢复后可继续。</small>}
        </> : <p>{selected ? "正在读取已保存的交付…" : "选择一项交付，查看角色、来源与正文。"}</p>}
      </section>
    </div> : <div className="project-work-grid project-work-templates">
      <section className="project-work-list" aria-label="项目任务模板">
        <button className="create-template" type="button" disabled={busy || !connected} onClick={() => {
          setEditor({ id: crypto.randomUUID(), title: "", requirements: "", revision: 0 }); setError(""); setSaved("");
        }}><Plus size={15} /> 新建模板</button>
        {templates?.length ? <ul>{templates.map(row => <li key={row.id}><button type="button" disabled={busy}
          aria-current={row.id === editor?.id ? "true" : undefined} onClick={() => { setEditor(row); setSaved(""); setError(""); }}>
          <strong>{row.title}</strong>
        </button></li>)}</ul> : <p>{templates ? "此项目还没有任务模板。" : "正在读取模板…"}</p>}
      </section>
      <section className="project-work-detail" aria-label="编辑任务模板">
        {editor ? <form onSubmit={event => { event.preventDefault(); void save(); }}>
          <h3>{editor.revision ? "编辑任务模板" : "新建任务模板"}</h3>
          <label>任务标题<input autoComplete="off" maxLength={80} required disabled={busy} value={editor.title}
            onChange={event => { setSaved(""); setEditor({ ...editor, title: event.target.value }); }} /></label>
          <label>交付要求<textarea rows={4} maxLength={600} required disabled={busy} value={editor.requirements}
            onChange={event => { setSaved(""); setEditor({ ...editor, requirements: event.target.value }); }} /></label>
          <small>保存这两个字段，用于交给团队时预填。</small>
          {suspicious && <p className="project-work-error" role="alert">模板疑似含有凭据，请移除后保存。</p>}
          <div className="project-work-actions"><button className="primary" disabled={!validTemplate || !connected || busy} type="submit">保存模板</button>
            {saved && <small role="status">{saved}</small>}</div>
        </form> : <p>新建或编辑一个模板，用于预填团队任务。</p>}
      </section>
    </div>}
  </dialog>;
}

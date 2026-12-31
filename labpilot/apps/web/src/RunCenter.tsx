import { MaterialRoutingSummary } from "./MaterialRoutingSummary";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, ArrowLeft, ArrowUpRight, Check, ChevronRight, CircleAlert, CirclePause, CircleSlash, Inbox, X } from "lucide-react";
import type { DesktopRun, DesktopView, RunFilter } from "./agent/desktop-wire";
import type { ClientCommand } from "./agent/types";
import { taskStatus, workflowStatus } from "./WorkflowBoard";
import type { ResearchWorkflow, WorkflowProgress } from "./agent/team-wire";
import { TeamAvatar } from "./TeamIdentity";
import "./run-progress.css";

const updatedAt = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const filters: Record<RunFilter, string> = { running: "正在运行", attention: "需处理", finished: "已结束" };

export function RunCenter({ project, connected, busy, ordinaryBusy, request, onOpen, onClose, error }: {
  project: string; connected: boolean; busy: boolean; ordinaryBusy: boolean;
  request: (command: ClientCommand, timeout?: number) => Promise<unknown>;
  onOpen: (view: DesktopView, workflowTurn?: string) => void; onClose: () => void; error: string;
}) {
  const [filter, setFilter] = useState<RunFilter>("running");
  const [view, setView] = useState<{ filter: RunFilter; rows: DesktopRun[] }>();
  const [readError, setReadError] = useState(false);
  const [selected, setSelected] = useState<DesktopRun>();
  const listFocus = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnPoint = useRef<{ button: HTMLButtonElement; scrollTop: number } | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    const compact = window.matchMedia("(max-width: 1099px)");
    const attach = () => {
      const focus = dialog.contains(document.activeElement) ? document.activeElement : title.current;
      if (dialog.open) dialog.close();
      if (compact.matches) dialog.showModal();
      else dialog.show();
      if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
    };
    attach();
    compact.addEventListener("change", attach);
    return () => {
      compact.removeEventListener("change", attach);
      dialog.close();
    };
  }, []);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const rows = await request({ type: "desktop_run_index", filter }, 6000) as DesktopRun[];
        if (current) { setView({ filter, rows }); setReadError(false); }
      } catch { if (current) setReadError(true); }
      if (current) timer = setTimeout(() => void read(), 1000);
    };
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [connected, filter, request]);
  useLayoutEffect(() => {
    const point = returnPoint.current;
    if (selected || !point || !list.current) return;
    returnPoint.current = null;
    list.current.scrollTop = point.scrollTop;
    // Polling can move a run or remove it from the current filter while the detail is open.
    if (list.current.contains(point.button) && !point.button.disabled) {
      point.button.focus({ preventScroll: true });
      point.button.scrollIntoView({ block: "nearest" });
    } else {
      listFocus.current?.focus({ preventScroll: true });
    }
  }, [selected]);
  const rows = view?.filter === filter ? view.rows : undefined;
  return <dialog ref={panel} id="workbench-run-panel" className="desktop-runs" aria-labelledby="workbench-run-title"
    data-run-detail={!!selected} onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
        event.preventDefault();
        onClose();
      }
    }}>
    <header><div><h2 id="workbench-run-title" ref={title} tabIndex={-1}>运行中心</h2><p>团队对话和研究工作流</p></div>
      <button type="button" className="run-panel-close" aria-label="关闭运行中心" title="关闭运行中心" onClick={onClose}><X size={17} /></button>
    </header>
    {(!connected || readError) && <p role="status">{connected ? "暂时读不到运行记录，正在重试。" : "Bridge 已断开，显示最近一次读取的记录。"}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="run-center-layout">
      <section className="run-index" aria-labelledby="run-index-heading">
        <h2 id="run-index-heading" ref={listFocus} tabIndex={-1}>运行记录</h2>
        <nav aria-label="筛选运行">{(Object.keys(filters) as RunFilter[]).map(key => <button key={key} type="button"
          aria-pressed={filter === key} onClick={() => setFilter(key)}>{filters[key]}</button>)}</nav>
        <div className="desktop-run-list" ref={list}>
          {!rows ? <p role="status">{connected ? "正在读取运行记录…" : "连接后可查看运行记录。"}</p>
            : !rows.length ? <p className="run-index-empty"><Inbox size={24} aria-hidden="true" />
              {filter === "attention" ? "暂无需处理的运行。" : filter === "running" ? "暂无正在运行的任务。" : "暂无已结束的运行。"}</p>
            : <ul>{rows.map(run => {
              const location = run.view.project.split("/").filter(Boolean).at(-1) ?? "/";
              const localPreview = run.kind === "workflow" && project === run.view.project;
              const label = workflowStatus[run.status as ResearchWorkflow["status"]] ?? run.status;
              const Icon = run.status === "paused" ? CirclePause : run.status === "cancelled" ? CircleSlash
                : filter === "attention" ? CircleAlert : filter === "running" ? Activity : Check;
              const updated = new Date(run.updated);
              return <li key={run.turn} data-status={run.status} data-filter={filter}>
                <button type="button" aria-current={selected?.turn === run.turn ? "true" : undefined}
                  disabled={!connected || (!localPreview && (busy || (run.view.project !== project && ordinaryBusy)))}
                  onClick={event => {
                    if (!localPreview) return onOpen(run.view, run.kind === "workflow" ? run.turn : undefined);
                    returnPoint.current = { button: event.currentTarget, scrollTop: list.current?.scrollTop ?? 0 };
                    setSelected(run);
                  }}>
                  <span className="run-index-state">
                    <Icon size={15} aria-hidden="true" />
                    <strong>{label}{run.progress.total ? " · " + run.progress.done + "/" + run.progress.total : ""}</strong>
                    {Number.isFinite(updated.getTime()) && <time dateTime={updated.toISOString()} title={updated.toLocaleString("zh-CN")}>
                      {updatedAt.format(updated)}
                    </time>}
                  </span>
                  <span className="run-index-main">
                    <strong title={run.title}>{run.title}</strong>
                    <small title={run.view.project}>{location} · {run.kind === "dialogue" ? "团队对话" : "研究工作流"}
                      {run.role && " · " + run.role}</small>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                  {filter === "running" && run.progress.total > 0 &&
                    <progress aria-hidden="true" max={run.progress.total} value={run.progress.done} />}
                </button>
              </li>;
            })}</ul>}
        </div>
      </section>
      {selected && <RunProgress key={selected.turn} entry={selected} connected={connected} busy={busy} request={request}
        onBack={() => setSelected(undefined)}
        onOpen={() => onOpen(selected.view, selected.turn)} />}
    </div>
  </dialog>;
}

function RunProgress({ entry, connected, busy, request, onBack, onOpen }: {
  entry: DesktopRun; connected: boolean; busy: boolean;
  request: (command: ClientCommand, timeout?: number) => Promise<unknown>;
  onBack: () => void; onOpen: () => void;
}) {
  const { turn, view: { project, teamId, chatId } } = entry;
  const [run, setRun] = useState<WorkflowProgress>();
  const [readError, setReadError] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await request({ type: "team_workflow_progress", scope: project, teamId, chatId, turn }, 6000) as WorkflowProgress;
        if (current) { setRun(result); setReadError(false); }
      } catch { if (current) setReadError(true); }
      if (current) timer = setTimeout(() => void poll(), 1100);
    };
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, [connected, project, teamId, chatId, turn, request]);

  const complete = run?.tasks.filter(task => task.status === "done").length ?? 0;
  const tasks = new Map(run?.tasks.map(task => [task.id, task]));
  const stale = !connected || readError;
  return <section className="run-progress" aria-labelledby="run-progress-heading">
    <div className="run-progress-toolbar">
      <button type="button" className="run-progress-back" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" />运行列表</button>
      <button type="button" className="run-open-origin" disabled={!connected || busy} onClick={onOpen}>打开原任务 <ArrowUpRight size={14} aria-hidden="true" /></button>
    </div>
    <header>
      <div><h2 id="run-progress-heading" ref={heading} tabIndex={-1}>{entry.title}</h2>
        <p className="run-progress-state" data-state={run?.status}>
          {run ? workflowStatus[run.status] : "读取任务进度…"}
          {run?.tasks.length ? " · 已交付 " + complete + "/" + run.tasks.length : ""}
        </p>
      </div>
    </header>
    {run && run.tasks.length > 0 && <progress className="run-completion" aria-label="已交付的角色任务" max={run.tasks.length} value={complete} />}
    {stale && <p className="run-stale" role="status">{run
      ? "暂时无法同步，以下是最近一次读取的进度。" : "暂时无法读取任务进度，连接后会重试。"}</p>}
    {run?.current && <div className="run-current">
      <TeamAvatar identity={{ name: run.current.name, roleId: run.current.roleId }} research />
      <span><small>当前负责</small><strong>{run.current.name}</strong></span>
    </div>}
    {run?.materialRouting && <MaterialRoutingSummary routing={run.materialRouting} recipients />}
    {run?.note && <p className="run-progress-note" role="status">{run.note}{run.resumable && (run.status === "failed"
      ? " 打开原任务可重试失败步骤。" : " 打开原任务可继续。")}</p>}
    {run && (run.tasks.length > 0 ? <ol className="run-task-list" aria-label="角色任务及依赖">
      {run.tasks.map(task => {
        const dependencies = task.dependsOn.map(id => tasks.get(id));
        const waiting = dependencies.filter(dependency => dependency?.status !== "done").map(dependency => dependency?.title ?? "未知前序任务");
        const status = task.status === "waiting" && waiting.length === 0 ? "等待调度"
          : task.status === "blocked" ? "依赖受阻" : taskStatus[task.status];
        return <li key={task.id} data-task-id={task.id} data-task-state={task.status}>
          <div className="run-task-heading">
            <TeamAvatar identity={{ name: task.name, roleId: task.roleId }} research />
            <span><strong>{task.title}</strong><small>{task.name} · <span>{status}</span></small></span>
          </div>
          {waiting.length > 0 && (task.status === "waiting" || task.status === "blocked")
            ? <p className="run-dependencies">{task.status === "blocked" ? "缺少前序交付：" : "等待"}{waiting.join("、")}</p>
            : dependencies.length > 0 && <p className="run-dependencies">依赖 · {dependencies.map(dependency => dependency?.title ?? "未知前序任务").join("、")}</p>}
          {task.failure && <p className="run-task-failure">{task.failure}</p>}
          {task.delivery && (task.delivery.text
            ? <details onToggle={event => {
              const item = event.currentTarget;
              if (item.open || item.contains(document.activeElement)) item.scrollIntoView({ block: "nearest" });
            }}>
              <summary><ChevronRight size={14} aria-hidden="true" />已保存交付 · 第 {task.delivery.version} 版</summary>
              <pre>{task.delivery.text}</pre>
            </details>
            : <small className="run-dependencies">第 {task.delivery.version} 版已保存，请在原任务核对。</small>)}
        </li>;
      })}
    </ol> : <p className="run-progress-empty">目前没有已保存的角色任务。</p>)}
  </section>;
}

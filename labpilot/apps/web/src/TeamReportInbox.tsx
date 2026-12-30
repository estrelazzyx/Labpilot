import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownRight, ArrowLeft, ArrowUpRight, ChevronRight, Inbox, X } from "lucide-react";
import type { TeamReportAction, TeamReportInboxState, TeamReportOpen, TeamReportStatus } from "./agent/team-wire";
import { WorkflowEvidence } from "./WorkflowEvidence";
import { ResearchBrief, ResearchChecks } from "./ResearchOverview";
import type { ClientCommand } from "./agent/types";
import { TeamAvatar } from "./TeamIdentity";
import "./team-report.css";

export const reportStatus: Record<TeamReportStatus, string> = {
  completed: "已完成", partial: "部分完成", failed: "失败", cancelled: "已取消", interrupted: "已中断",
};
const kindLabel = { discussion: "团队讨论", workflow: "研究工作流" };
const stamp = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

type OpenReview = TeamReportOpen & { review: NonNullable<TeamReportOpen["review"]> };
type Filter = "all" | "unread";

export function TeamReportInbox({ project, connected, request, requestedReport, openRequest, onDismiss, onOpen }: {
  project: string; connected: boolean;
  request: (command: ClientCommand, timeout?: number) => Promise<unknown>;
  requestedReport?: { id: string };
  openRequest?: number;
  onDismiss: () => void;
  onOpen: (target: TeamReportOpen, turn?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const detailScroll = useRef<HTMLDivElement>(null);
  const selectionRequest = useRef(0);
  const sending = useRef(false);
  const submitted = useRef<{ fingerprint: string; ticket: string }>(null);
  const readRevision = useRef(0);
  const [state, setState] = useState<TeamReportInboxState>();
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState<TeamReportStatus | "">("");
  const [target, setTarget] = useState<OpenReview>();
  const [showDetail, setShowDetail] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [evidenceUnavailable, setEvidenceUnavailable] = useState(false);
  const markEvidenceUnavailable = useCallback(() => setEvidenceUnavailable(true), []);
  const [action, setAction] = useState<TeamReportAction>();
  const [question, setQuestion] = useState("");
  const [attached, setAttached] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const revision = readRevision.current;
        const result = await request({ scope: project, type: "team_reports_list" }, 6000) as TeamReportInboxState;
        if (current && revision === readRevision.current) {
          setState(result);
          setLoadError(false);
        }
      } catch { if (current) setLoadError(true); }
      if (current) timer = setTimeout(() => void read(), 1500);
    };
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [connected, project, request]);

  const select = useCallback(async (id: string) => {
    const sequence = ++selectionRequest.current;
    setEvidenceUnavailable(false);
    setLoading(true); setShowDetail(true); setError(""); setTarget(undefined); setAction(undefined); setAttached([]);
    try {
      const result = await request({ scope: project, type: "team_report_open", messageId: id, withReview: true }) as TeamReportOpen;
      if (sequence !== selectionRequest.current) return;
      if (!result.review) throw new Error("暂时读不到此汇报。");
      readRevision.current++;
      setState(previous => {
        if (!previous?.entries.some(row => row.id === id && !row.seen)) return previous;
        return { unread: Math.max(0, previous.unread - 1), entries: previous.entries.map(row =>
          row.id === id ? { ...row, seen: Date.now() } : row) };
      });
      setTarget({ ...result, review: result.review });
    } catch (cause) {
      if (sequence === selectionRequest.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (sequence === selectionRequest.current) setLoading(false);
    }
  }, [project, request]);

  const open = useCallback(() => {
    if (dialog.current?.open) return;
    setFilter("all"); setStatus(""); setTarget(undefined); setShowDetail(false); setAction(undefined); setError(""); setLoading(false);
    dialog.current?.showModal();
    closeButton.current?.focus();
  }, []);
  const handledOpen = useRef(openRequest);
  useEffect(() => {
    if (!connected || !openRequest || handledOpen.current === openRequest) return;
    handledOpen.current = openRequest;
    open();
  }, [connected, open, openRequest]);
  const close = () => {
    if (sending.current) return;
    selectionRequest.current++;
    dialog.current?.close();
    setTarget(undefined); setShowDetail(false); setAction(undefined);
    onDismiss();
  };
  const handledReport = useRef<{ id: string } | null>(null);
  useEffect(() => {
    if (!requestedReport) { handledReport.current = null; return; }
    if (!connected || handledReport.current === requestedReport) return;
    handledReport.current = requestedReport;
    if (!dialog.current?.open) {
      setFilter("all"); setStatus("");
      dialog.current?.showModal();
    }
    void select(requestedReport.id);
  }, [connected, requestedReport, select]);
  useEffect(() => {
    if (!target || !showDetail) return;
    detailScroll.current?.scrollTo({ top: 0 });
    if (action) questionInput.current?.focus();
    else detailHeading.current?.focus({ preventScroll: true });
  }, [action, showDetail, target]);

  const review = target?.review;
  const evidenceBlocked = evidenceUnavailable || Boolean(review?.evidence?.links.some(link => !link.available));
  const rows = state?.entries.filter(row =>
    (filter === "all" || !row.seen) && (!status || row.status === status)) ?? [];
  const projectName = project.split(/[\\/]/).filter(Boolean).at(-1) ?? project;
  const start = (next: TeamReportAction) => {
    if (!review || evidenceBlocked) return;
    submitted.current = null;
    setError(""); setAttached([]); setAction(next);
    setQuestion(next === "ask" ? "" : ((review.status === "completed" || review.status === "partial"
      ? "请继续核对以下事项，并说明还缺哪些证据。\n" : "请先核对上一轮为何没有完成，再明确下一步。\n") + review.openIssue).trim());
  };
  const visit = (messageId: string, turn?: string) => {
    if (!target) return;
    close();
    onOpen({ chat: target.chat, messageId }, turn);
  };
  const submit = async () => {
    if (!action || !target || !connected || target.chat.archived || !question.trim() || evidenceBlocked || sending.current) return;
    const fingerprint = JSON.stringify([project, target.messageId, action, question.trim(), [...attached].sort()]);
    if (submitted.current?.fingerprint !== fingerprint) submitted.current = { fingerprint, ticket: crypto.randomUUID() };
    sending.current = true; setBusy(true); setError("");
    try {
      const { turn, messageId } = await request({ scope: project, teamId: target.chat.teamId, chatId: target.chat.id,
        type: "team_report_action", reportId: target.messageId, action, text: question, sourceIds: attached, ticket: submitted.current.ticket }) as { turn: string; messageId: string };
      sending.current = false;
      visit(messageId, turn);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { sending.current = false; setBusy(false); }
  };

  const conclusion = review && <section className="report-result">
      <h3>结论</h3><p>{review.conclusion || "这条汇报没有可展示的结论。"}</p>
    </section>;
  const followUp = review && <dl className="report-summary">
      <div><dt>待解决</dt><dd>{review.openIssue || "原汇报未记录待解决事项。"}</dd></div>
      <div><dt>下一步</dt><dd>{review.nextStep || "原汇报未记录下一步。"}</dd></div>
    </dl>;
  const evidence = review?.evidence && target && !action && <WorkflowEvidence
    links={review.evidence.links} compact preferredIndex={review.overview?.lead?.sourceIndex} scope={{ scope: project, teamId: target.chat.teamId, chatId: target.chat.id, turn: review.evidence.turn }}
    request={request} connected={connected} onUnavailable={markEvidenceUnavailable} />;
  const sources = review && <section className="report-evidence" aria-label="核对依据">
    <h3>{action ? "可附带的公开交付" : "核对依据"} <span>{review.sources.length}</span></h3>
    {!review.sources.length && <p className="report-empty-evidence">原汇报没有可引用的公开交付。可到原会话查看执行记录。</p>}
    {review.sources.map(source => <div className="report-source" key={source.id}>
      <details>
        <summary><ChevronRight size={14} aria-hidden="true" />{source.label}</summary>
        <p>{source.text}</p>
        {!action && <button type="button" className="report-link" onClick={() => visit(source.id)}>查看原发言 <ArrowUpRight size={14} /></button>}
      </details>
      {action && <label className="report-source-select">
        <input type="checkbox" disabled={busy} checked={attached.includes(source.id)} aria-label={"附带 " + source.label}
          onChange={event => setAttached(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />
        附带
      </label>}
    </div>)}
  </section>;

  return <div className="team-report-inbox">
    <button type="button" className="team-report-trigger" onClick={open} aria-haspopup="dialog"
      aria-label={state?.unread ? "团队汇报，" + state.unread + " 条未读" : "团队汇报"}>
      <Inbox size={15} aria-hidden="true" /><span>汇报</span>
      {!!state?.unread && <span className="team-report-unread">{state.unread > 99 ? "99+" : state.unread}</span>}
    </button>
    {createPortal(<dialog ref={dialog} className="report-workbench" aria-labelledby="report-workbench-title" data-detail={showDetail}
      onCancel={event => {
        event.preventDefault();
        if (busy) return;
        if (action) { setAction(undefined); setError(""); }
        else if (showDetail && matchMedia("(max-width: 840px)").matches) {
          setShowDetail(false); requestAnimationFrame(() => listHeading.current?.focus());
        } else close();
      }}>
      <header className="report-top">
        <div className="report-top-title"><span className="report-top-icon"><Inbox size={17} aria-hidden="true" /></span>
          <h2 id="report-workbench-title">团队汇报</h2><span title={project} className="report-project">当前项目 <strong>{projectName}</strong></span>
        </div>
        <button type="button" className="report-icon-button" ref={closeButton} onClick={close} disabled={busy} aria-label="关闭汇报工作台"><X size={18} /></button>
      </header>

      <div className="report-columns">
        <aside className="report-list" aria-labelledby="report-list-heading">
          <div className="report-list-head">
            <h3 ref={listHeading} id="report-list-heading" tabIndex={-1}>汇报记录</h3>
            <div className="report-filters">
              <div role="group" aria-label="阅读状态" className="report-segment">
                <button type="button" aria-pressed={filter === "all"} disabled={busy} onClick={() => setFilter("all")}>全部</button>
                <button type="button" aria-pressed={filter === "unread"} disabled={busy} onClick={() => setFilter("unread")}>未读 <span>{state?.unread ?? 0}</span></button>
              </div>
              <select aria-label="执行状态" className="report-status-filter" value={status} disabled={busy}
                onChange={event => setStatus(event.target.value as TeamReportStatus | "")}>
                <option value="">所有状态</option>
                {Object.entries(reportStatus).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          </div>
          {!rows.length && <p className="report-list-empty">{!connected ? "执行环境未连接。" : !state ? loadError ? "暂时读不到汇报，正在重试。" : "正在读取汇报…" : state.entries.length ? "没有符合筛选条件的汇报。" : "团队完成讨论或工作流后，汇报会显示在这里。"}</p>}
          <ul>{rows.map(row => <li key={row.id}>
            <button type="button" className="report-row" data-unread={!row.seen} aria-current={target?.messageId === row.id ? "true" : undefined}
              disabled={!connected || busy} onClick={() => target?.messageId === row.id ? setShowDetail(true) : void select(row.id)}>
              <span className="report-row-meta"><span>{kindLabel[row.kind]}</span><time dateTime={new Date(row.created).toISOString()}>{stamp.format(row.created)}</time></span>
              <strong>{row.title || kindLabel[row.kind]}</strong>
              <span className="report-row-meta"><span className="report-row-team" title={row.team}>{row.team}</span>
                <span className="report-status" data-state={row.status}>{reportStatus[row.status]}</span></span>
              {!row.seen && <span className="team-sr-only">未读</span>}
            </button>
          </li>)}</ul>
        </aside>

        <section className="report-detail" aria-label="汇报详情" aria-busy={loading}>
          <button type="button" className="report-back report-link" disabled={busy} onClick={() => {
            if (action) { setAction(undefined); setError(""); }
            else { setShowDetail(false); requestAnimationFrame(() => listHeading.current?.focus()); }
          }}><ArrowLeft size={15} />{action ? "返回汇报" : "汇报列表"}</button>
          {!review ? <div className="report-placeholder">
            <Inbox size={26} strokeWidth={1.4} aria-hidden="true" />
            <h3>{loading ? "正在读取汇报…" : error ? "汇报暂时无法打开" : "选择一条汇报"}</h3>
            {error && <p role="alert">{error}</p>}
          </div> : <form className="report-reading" onSubmit={event => event.preventDefault()}>
            <div className="report-scroll" ref={detailScroll}>
              <div className="report-detail-inner">
                <div className="report-identity">
                  <TeamAvatar identity={{ name: review.author, roleId: "main" }} />
                  <div><strong>{review.author}</strong><span>{review.team} · {stamp.format(review.created)}</span></div>
                </div>
                <div className="report-detail-heading">
                  <h3 ref={detailHeading} tabIndex={-1}>{action ? action === "ask" ? "追问主 Agent" : "继续处理" : kindLabel[review.kind]}</h3>
                  <span className="report-status" data-state={review.status}>{reportStatus[review.status]}</span>
                </div>
                {action ? <>
                  <label className="report-question">{action === "ask" ? "发给主 Agent 的问题" : "发给原团队的讨论要求"}
                    <textarea ref={questionInput} rows={3} required maxLength={2000} value={question} disabled={busy}
                      onChange={event => setQuestion(event.target.value)} />
                  </label>
                  <details className="report-context"><summary><ChevronRight size={14} />发送上下文 <span>原汇报{attached.length > 0 && " · 公共交付 " + attached.length + " 项"}</span></summary>
                    {conclusion}{followUp}
                  </details>
                  {sources}{evidence}{evidenceBlocked && <p role="status">原证据已失效或暂时无法核对，暂停继续处理。</p>}
                </> : <div className="report-first-read" key={review.reportId}>
                  <section className="report-result" aria-label="结论">
                    <h3>结论</h3>
                    <ResearchBrief overview={review.overview} legacy={review.conclusion} unavailable={evidenceBlocked} />
                  </section>
                  {evidence ?? <section className="research-source-entry" aria-label="原文">
                    <h4>原文</h4>
                    {review.sources[0] ? <button type="button" className="report-link"
                      onClick={() => visit(review.sources[0].id)}>查看原发言</button> : <p>本轮没有可点开的原文。</p>}
                  </section>}
                  <ResearchChecks overview={review.overview} legacy={review.openIssue} />
                  {evidenceBlocked && <p role="status">原证据已失效或暂时无法核对，暂停继续处理。</p>}
                  <details className="research-disclosure report-full-analysis">
                    <summary>展开完整分析</summary>
                    {conclusion}{followUp}{sources}
                    {review.workflowTurn && <button type="button" className="report-link"
                      onClick={() => visit(review.reportId, review.workflowTurn)}>打开原任务板</button>}
                  </details>
                </div>}
              </div>
            </div>
            <footer className="report-footer">
              {error && <p className="report-error" role="alert">{error}</p>}
              {action ? <>
                <span className="report-footer-help">{target?.chat.archived ? "请先恢复归档会话。" : action === "ask" ? "主 Agent 只回复一轮" : "原团队 · 一轮只读讨论"}</span>
                <div key="editor-actions"><button type="button" className="report-button" disabled={busy} onClick={() => { setAction(undefined); setError(""); }}>取消</button>
                  <button type="button" className="report-button report-primary" onClick={() => void submit()} disabled={!connected || busy || !question.trim() || !!target?.chat.archived || evidenceBlocked}>
                    {busy ? "正在发送…" : action === "ask" ? "发送追问" : "启动讨论"}<ArrowDownRight size={15} />
                  </button></div>
              </> : <>
                <button type="button" className="report-link" onClick={() => visit(review.reportId)}>查看原会话 <ArrowUpRight size={14} /></button>
                <div key="review-actions"><button type="button" className="report-button" disabled={!connected || !!target?.chat.archived || evidenceBlocked} onClick={() => start("ask")}>追问主 Agent</button>
                  <button type="button" className="report-button report-primary" disabled={!connected || !!target?.chat.archived || evidenceBlocked} onClick={() => start("continue")}>继续处理 <ChevronRight size={15} /></button></div>
              </>}
            </footer>
          </form>}
        </section>
      </div>
    </dialog>, document.body)}
  </div>;
}

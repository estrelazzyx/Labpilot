import { MaterialRoutingSummary } from "./MaterialRoutingSummary";
import { useCallback, useRef, useState } from "react";
import { MaterialClaims } from "./MaterialClaims";
import { ResearchBrief, ResearchChecks } from "./ResearchOverview";
import type { ResearchWorkflow, WorkflowAction, WorkflowTask } from "./agent/team-wire";
import type { ClientCommand } from "./agent/types";
import { WorkflowEvidence } from "./WorkflowEvidence";
import { KnowledgeSources } from "./KnowledgePanel";

export const workflowStatus: Record<ResearchWorkflow["status"], string> = {
  queued: "等待执行", paused: "已暂停", planning: "正在制定计划", running: "正在执行任务", reviewing: "正在独立审查", reworking: "正在返工",
  summarizing: "正在生成报告", completed: "已完成", partial: "部分完成", failed: "失败", cancelled: "已取消", interrupted: "已中断",
};
export const taskStatus: Record<WorkflowTask["status"], string> = {
  waiting: "等待交接", running: "执行中", done: "已交付", failed: "失败", blocked: "依赖缺失", cancelled: "已取消", interrupted: "已中断",
};

export function ResearchExchange({ run, scope, request, connected }: {
  run: ResearchWorkflow; scope?: { scope: string; teamId: string; chatId: string };
  request?: (command: ClientCommand, timeout?: number) => Promise<unknown>; connected?: boolean;
}) {
  const exchange = run.researchExchange;
  if (!exchange && !run.peerIssues?.length) return null;
  const selected = run.peerIssues?.find(issue => issue.objection.id === exchange?.objection.id);
  const issueLabel = { resolved: "已解决", rejected: "不采纳", unresolved: "仍未解决", unconfirmed: "无法确认",
    pending: "待核实", awaiting: "等待验收", revising: "返修中" };
  const row = exchange?.revision?.observation;
  const note = row && (row.denominator === null ? String(row.numerator)
    : new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 }).format(row.numerator / row.denominator) +
      "（" + row.numerator + "/" + row.denominator + "）");
  return <details className="research-disclosure workflow-exchange">
    <summary>核证对话{exchange && <> · {exchange.reviewer} → {exchange.author}{exchange.revision ? " · 已回复" : " · 待回复"}</>}</summary>
    {exchange && <>
    {exchange.original && <p><strong>{exchange.author} · v{exchange.original.version}</strong> {exchange.original.text}</p>}
    <p><strong>{exchange.reviewer} {exchange.sourceRoleId ? "@" + exchange.author : "· 回复初稿"}</strong> {exchange.objection.text}</p>
    {exchange.objection.question && <p>{exchange.objection.question} {exchange.objection.requestedChange}</p>}
    {exchange.revision && <p><strong>{exchange.author} · 第 2 版</strong> {exchange.revision.verified
      ? "按原文 [" + exchange.revision.ref + "] 更正为 " + note + "。"
      : "提交了回复，尚未核实。"}</p>}
    {exchange.revision?.unresolved?.map((issue, index) => <p key={index}>待核实 · {issue}</p>)}
    {selected?.binding && <p><strong>{exchange.author} @{exchange.reviewer}</strong> 请回验原问题 · v{selected.binding.v2Version} 对照 v{selected.binding.v1Version}</p>}
    {selected && (selected.receipt || selected.failure) && <p><strong>{selected.reviewer} · 回验 {issueLabel[selected.status]}</strong>
      {" "}{selected.receipt?.reason ?? selected.failure}{selected.receipt?.refs.map(ref => " [" + ref + "]").join("")}</p>}
    </>}
    {!!run.peerIssues?.length && <ul aria-label="异议处置">{run.peerIssues.map((issue, index) =>
      <li key={issue.objection.id} data-peer-status={issue.status}><strong>问题 {index + 1} · {issueLabel[issue.status]}</strong>
        {" "}{issue.objection.question} [{issue.objection.ref}]
        {issue.failure && issue !== selected && <small>{" "}{issue.failure}</small>}
        {issue.status === "rejected" && <><small>{" "}{issue.objection.text}</small>
          {scope && request && <WorkflowEvidence links={run.evidence?.filter(link => link.index + 1 === issue.objection.ref) ?? []}
            scope={{ ...scope, turn: run.turn }} request={request} connected={!!connected} inline />}</>}</li>)}</ul>}
  </details>;
}

export function WorkflowBoard({ run, previous, onShowLatest, onControl, disabled, scope, request, connected }: {
  scope?: { scope: string; teamId: string; chatId: string };
  request?: (command: ClientCommand, timeout?: number) => Promise<unknown>; connected?: boolean;
  run: ResearchWorkflow; previous?: boolean; onShowLatest?: () => void; onControl?: (action: WorkflowAction) => void; disabled?: boolean;
}) {
  const [copy, setCopy] = useState("");
  const [unavailable, setUnavailable] = useState<{ turn: string; indexes: number[] }>();
  const markUnavailable = useCallback((index: number) => {
    setUnavailable(current => current?.turn === run.turn
      ? { turn: run.turn, indexes: [...new Set([...current.indexes, index])] }
      : { turn: run.turn, indexes: [index] });
  }, [run.turn]);
  const isUnavailable = (index: number) => unavailable?.turn === run.turn && unavailable.indexes.includes(index);
  const reportField = useRef<HTMLTextAreaElement>(null);
  const nativeSave = (window as Window & { webkit?: { messageHandlers?: { saveResearchReport?: { postMessage: (report: string) => void } } } })
    .webkit?.messageHandlers?.saveResearchReport;
  const resultReady = Boolean(run.handoff?.material && run.summary);
  const issues = run.issues.length > 0 && <details open><summary>待核实事项 · {run.issues.length} 项</summary>
    <ul>{run.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
  </details>;
  const executionDetails = <>
    <small>{run.question}</small>
    <small>{run.handoff ? "资料范围 · 确认的摘录、交付要求、本轮交付" + (run.evidence?.length ? "及已选知识库证据" : "") : "仅生成分析与实验建议。未执行训练或写入项目。"}</small>
    {run.materialRouting && <MaterialRoutingSummary routing={run.materialRouting} recipients />}
  </>;
  const execution = <>
    {run.tasks.length > 0 && <ol aria-label="任务及依赖">{run.tasks.map(task => <li key={task.id} data-task-state={task.status}>
      <strong>{task.title}</strong><small>{task.name} · {task.model} · {taskStatus[task.status]}</small>
      <small>依赖 · {task.dependsOn.map(id => run.tasks.find(item => item.id === id)?.title ?? id).join("、") || "无"}</small>
      {task.issue && <p>{task.issue}</p>}
      <details><summary>任务与交付 · {task.attempts.length} 版</summary>
        <p>{task.brief}</p>
        {task.attempts.map((attempt, index) => <div key={index}>
          <strong>第 {index + 1} 版{attempt.round === 2 ? " · 审查返工" : index > 0 ? " · 重试" : ""}</strong>
          {attempt.handoffs.length > 0 && <small>收到 · {attempt.handoffs.map(item =>
            (run.tasks.find(other => other.id === item.id)?.title ?? item.id) + " v" + item.attempt).join("、")}</small>}
          {attempt.result ? <pre>{attempt.result}</pre> : attempt.issue && <p>{attempt.issue}</p>}
          {!!attempt.refs?.length && <small>原文索引 · {attempt.refs.map(ref => "[" + ref + "]").join(" ")}</small>}
        </div>)}
      </details>
    </li>)}</ol>}
    {run.handoff?.materialMode !== "single" && <><h4>独立审查 · {run.reviewer.name}</h4><small>{run.reviewer.model}</small></>}
    {run.reviews.map((review, index) => <div key={index}>
      <strong>第 {index + 1} 轮 · {review.status === "accept" ? "通过" : review.status === "return"
        ? "退回 " + (run.tasks.find(task => task.id === review.taskId)?.title ?? review.taskId) : "审查失败"}</strong>
      {review.notes.map((note, i) => <p key={i}>{note}</p>)}
    </div>)}
  </>;
  return <section className="team-workflow-board" aria-label="研究任务板" data-workflow-status={run.status} data-workflow-turn={run.turn} data-material-mode={run.handoff?.materialMode}>
    <h3>{run.handoff?.title ?? "研究任务板"}</h3>
    {previous && <button type="button" onClick={onShowLatest}>返回最新工作流</button>}
    <strong>{workflowStatus[run.status]} · {run.simulated ? "本地模拟模型" : "所选模型分析"}</strong>
    {run.groupModelCalls !== undefined && <small>已占用模型调用 · {run.groupModelCalls}/{(run.handoff?.teamEvidenceGate ?? 0) >= 4 ? 13 : run.handoff?.teamEvidenceGate === 3 ? 12 : 11}</small>}
    {run.current && <small>{run.current.name} · {run.current.model}</small>}
    {run.resumable && run.materialPending ? <p role="status">上一步请求可能已发送，结果未知。为避免重复发送，可取消这次运行。</p>
      : run.stopReason && <p role="status">{run.stopReason}</p>}
    {onControl && run.epoch !== undefined && (run.executing || run.resumable) && <div className="team-actions team-workflow-controls">
      {run.executing && <button type="button" disabled={disabled} onClick={() => onControl("pause")}>暂停</button>}
      {run.resumable && !run.materialPending && <button type="button" className="primary" disabled={disabled}
        onClick={() => onControl(run.status === "failed" ? "retry" : "resume")}>{run.awaitingPublication ? "发布交付" : run.status === "failed" ? "重试失败步骤" : "继续工作流"}</button>}
      <button type="button" disabled={disabled} onClick={() => onControl("cancel")}>取消工作流</button>
    </div>}
    {!resultReady && executionDetails}
    {!resultReady && <ResearchExchange run={run} scope={scope} request={request} connected={connected} />}
    {resultReady && <section className="material-workflow-result" aria-label="研究结论" key={run.turn}>
      <h4>研究结论</h4>
      <ResearchBrief overview={run.overview} legacy={run.summary}
        unavailable={!!run.evidence?.some(link => !link.available || isUnavailable(link.index))} />
      {run.evidence?.length && scope && request ? <WorkflowEvidence links={run.evidence} compact preferredIndex={run.overview?.lead?.sourceIndex}
        scope={{ ...scope, turn: run.turn }} request={request} connected={!!connected} onUnavailable={markUnavailable} />
        : <section className="research-source-entry" aria-label="原文"><h4>原文</h4><p>本轮没有可点开的原文。</p></section>}
      <ResearchChecks overview={run.overview} issues={run.issues} />
      {run.materialGateDecisions && <small className="workflow-evidence-gate">
        独立核对 · 更正 {run.materialGateDecisions.filter(item => item.outcome === "corrected").length} · 保留 {run.materialGateDecisions.filter(item => item.outcome === "kept").length} · 待核实 {run.materialGateDecisions.filter(item => item.outcome === "pending").length}
      </small>}
      <details className="research-disclosure workflow-full-analysis">
        <summary>展开完整分析</summary>
        <p>原文链接用于查证出处，结论仍需核实。</p>
        {run.evidence?.some(link => !link.available) && <p role="status">引用原版本已不可用，请重新核对。</p>}
        {run.materialClaims ? <MaterialClaims claims={run.materialClaims} evidence={run.evidence} turn={run.turn} scope={scope}
          request={request} connected={connected} isUnavailable={isUnavailable} onUnavailable={markUnavailable}
          report />
          : <><small>旧版报告 · 待核对</small><p>{run.summary}</p></>}
      </details>
    </section>}
    {!resultReady && run.handoff?.material && !!run.evidence?.length && scope && request && <WorkflowEvidence links={run.evidence}
      scope={{ ...scope, turn: run.turn }} request={request} connected={!!connected} onUnavailable={markUnavailable} />}
    {run.handoff?.materialMode === "single" && <p className="workflow-review-note">单模型路径未发起独立审查。</p>}
    {run.handoff?.materialMode !== "single" && run.reviews.at(-1) && <p className="workflow-review-note">
      {run.materialBaseline ? "已完成独立原文核对，未核实的判断见任务板。"
        : run.reviews.at(-1)?.status === "accept" ? "最近一轮独立审查已通过。" : "最近一轮独立审查已退回。"}
    </p>}
    {run.materialBaseline && <details className="research-disclosure workflow-material-baseline">
      <summary>模型原判断，未核实</summary>
      <p>保留审查前的模型判断和原理由，供对照。</p>
      <MaterialClaims claims={run.materialBaseline.claims} evidence={run.evidence} turn={run.turn} scope={scope}
        request={request} connected={connected} isUnavailable={isUnavailable} onUnavailable={markUnavailable} />
    </details>}
    {resultReady ? <details className="workflow-execution-details"><summary>任务、审查与模型</summary>
      {executionDetails}{execution}
    </details> : execution}
    {!resultReady && issues}
    {!run.handoff?.material && !!run.evidence?.length && scope && request && <WorkflowEvidence links={run.evidence}
      scope={{ ...scope, turn: run.turn }} request={request} connected={!!connected} />}
    {run.sources.length > 0 && <details><summary>检索出处 · {run.sources.length} 条</summary><KnowledgeSources sources={run.sources} /></details>}
    {run.report && <details><summary>Markdown 研究报告</summary>
      <div className="team-actions">
        <button type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(run.report ?? ""); setCopy("已复制"); }
          catch { reportField.current?.focus(); reportField.current?.select(); setCopy("已选中文本，可使用系统复制快捷键。"); }
        }}>复制 Markdown</button>
        <button type="button" onClick={() => {
          if (nativeSave) { nativeSave.postMessage(run.report ?? ""); return; }
          const url = URL.createObjectURL(new Blob([run.report ?? ""], { type: "text/markdown;charset=utf-8" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "LabPilot-research-report.md";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}>导出 Markdown</button>
      </div>
      {copy && <small role="status">{copy}</small>}
      <textarea ref={reportField} rows={12} value={run.report} readOnly aria-label="Markdown 报告正文" />
    </details>}
  </section>;
}

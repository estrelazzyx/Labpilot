import type { ResearchOverview } from "./agent/team-wire";
import "./research-overview.css";

export function ResearchBrief({ overview, legacy, unavailable }: {
  overview?: ResearchOverview; legacy?: string; unavailable?: boolean;
}) {
  const briefLegacy = legacy && [...legacy].length <= 54 && !legacy.includes("\n") ? legacy : undefined;
  return <div className="research-brief">
    {overview?.lead ? <><small>{unavailable ? "来源有变更 · 待核对" : overview.lead.label}</small><p>{overview.lead.text}</p></>
      : <p>{overview ? "已保存 " + overview.total + " 条模型判断，详见完整分析。"
        : briefLegacy || (legacy ? "已保存结论，可展开完整分析。" : "本轮没有可展示的结论。")}</p>}
  </div>;
}

export function ResearchChecks({ overview, issues = [], legacy }: {
  overview?: ResearchOverview; issues?: string[]; legacy?: string;
}) {
  const labels = overview ? [
    overview.conflicts && "来源冲突 " + overview.conflicts + " 条" +
      (overview.conflictUnavailable ? "（其中 " + overview.conflictUnavailable + " 条有失效来源）" : ""),
    overview.insufficient && "证据不足 " + overview.insufficient + " 条",
    overview.needsCheck && "其余待核对 " + overview.needsCheck + " 条",
    overview.issues && "已记录事项 " + overview.issues + " 项",
  ].filter(Boolean) : [];
  const short = legacy && [...legacy].length <= 66 && !legacy.includes("\n");
  return <section className="research-checks" aria-label="待核实事项">
    <h4>待核实事项</h4>
    {labels.length > 0 && <p>{labels.join(" · ")}</p>}
    {legacy && (short ? <p>{legacy}</p> : <details className="research-disclosure">
      <summary>查看已记录的事项</summary><p>{legacy}</p>
    </details>)}
    {issues.length > 0 && <details className="research-disclosure"><summary>查看事项全文 · {issues.length} 项</summary>
      <ul>{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
    </details>}
    {!legacy && issues.length === 0 && labels.length === 0 && <p>本轮未记录额外事项。</p>}
  </section>;
}

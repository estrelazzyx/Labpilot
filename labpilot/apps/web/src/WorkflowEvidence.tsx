import { useEffect, useState } from "react";
import type { ClientCommand } from "./agent/types";
import type { HandoffEvidenceCandidate, KnowledgeSource, WorkflowEvidenceLink } from "./agent/knowledge-wire";
import "./workflow-evidence.css";

type Request = (command: ClientCommand, timeout?: number) => Promise<unknown>;
type Scope = { scope: string; teamId: string; chatId: string; turn: string };
const locator = (item: Pick<WorkflowEvidenceLink, "name" | "from" | "version">) =>
  item.name + " · 第 " + item.from + " 行" + (item.version ? " · 版本 " + item.version : "");

export function WorkflowEvidence({ links, scope, request, connected, onUnavailable, highlights, inline, staticSource, compact, preferredIndex }: {
  links: WorkflowEvidenceLink[]; highlights?: { ref: number; start: number; end: number }[]; inline?: boolean; staticSource?: boolean; compact?: boolean; preferredIndex?: number; scope: Scope; request: Request; connected: boolean; onUnavailable?: (index: number) => void;
}) {
  if (!links.length) return null;
  const render = (link: WorkflowEvidenceLink) => <EvidenceReference key={scope.turn + "/" + link.index} link={link}
    scope={scope} request={request} connected={connected} onUnavailable={onUnavailable} staticSource={staticSource}
    highlight={highlights?.find(item => item.ref === link.index + 1)} />;
  const primary = links.find(link => link.index === preferredIndex) ?? links[0];
  const fullList = primary !== links[0];
  const rest = fullList ? links : links.slice(1);
  return <section className={"workflow-evidence" + (compact ? " compact-workflow-evidence" : "")} aria-label="本轮确认的知识库引用">
    {!inline && <h4>{compact && preferredIndex !== undefined ? "结论引用的原文" : "本轮确认的知识库引用"}</h4>}
    {(compact ? [primary] : links).map(render)}
    {compact && rest.length > 0 && <details className="additional-workflow-evidence">
      <summary>{fullList ? "全部原文" : "其余原文"} · {rest.length} 条</summary>{rest.map(render)}
    </details>}
  </section>;
}

function EvidenceReference({ link, scope, request, connected, onUnavailable, highlight, staticSource }: {
  link: WorkflowEvidenceLink; highlight?: { start: number; end: number }; scope: Scope; request: Request; connected: boolean; onUnavailable?: (index: number) => void; staticSource?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<KnowledgeSource>();
  const [error, setError] = useState("");
  const { scope: project, teamId, chatId, turn } = scope;
  useEffect(() => {
    setSource(undefined);
    setError("");
    if (!link.available || !open || !connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const item = await request({ type: "team_workflow_evidence", scope: project, teamId, chatId, turn, index: link.index }, 4000) as KnowledgeSource;
        if (!current) return;
        setSource(item);
        if (!staticSource) timer = setTimeout(() => void read(), 2500);
      } catch {
        if (current) {
          setSource(undefined);
          setError("原版本已不可用，或暂时无法核对访问权限。");
          onUnavailable?.(link.index);
        }
      }
    };
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [chatId, connected, link.available, link.index, onUnavailable, open, project, request, staticSource, teamId, turn]);
  const excerpt = source?.excerpt;
  const mark = excerpt && highlight && highlight.start >= 0 && highlight.end <= excerpt.length && highlight.start < highlight.end
    ? highlight : undefined;
  return <article>
    <strong title={locator(link)}><span className="workflow-evidence-name">[{link.index + 1}] {link.name}</span>
      <span className="workflow-evidence-line"> · 第 {link.from} 行{link.version ? " · 版本 " + link.version : ""}</span></strong>
    {link.available && connected
      ? <><button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "收起原摘录" : "查看原摘录"}</button>
        {open && (error ? <small role="status">{error}</small> : source ? <pre>{mark ? <>{excerpt?.slice(0, mark.start)}<mark>{excerpt?.slice(mark.start, mark.end)}</mark>{excerpt?.slice(mark.end)}</> : excerpt}</pre> : <small>正在核对原版本…</small>)}</>
      : <small role="status">{connected ? "原版本不可用" : "连接后可核对原版本"}</small>}
  </article>;
}

export function HandoffEvidencePicker({ ticket, teamId, chatId, library, recipients, request, selected, onChange, disabled }: {
  ticket: string; teamId: string; chatId: string; library: string; recipients: string[];
  request: Request; selected: HandoffEvidenceCandidate[]; onChange: (entries: HandoffEvidenceCandidate[]) => void; disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<HandoffEvidenceCandidate[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const find = async () => {
    if (!query.trim() || disabled || busy) return;
    setBusy(true);
    setError("");
    setResults(undefined);
    try {
      setResults(await request({ type: "desktop_handoff_evidence", ticket, teamId, chatId, query: query.trim() }) as HandoffEvidenceCandidate[]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const entries = [...new Map([...selected, ...(results ?? [])].map(row => [row.id, row])).values()];
  return <details className="handoff-evidence-picker">
    <summary>知识库证据 · 已选 {selected.length}/2</summary>
    <small>来源 · {library}</small>
    <small>可能收到 · {recipients.join("、")}</small>
    <div className="handoff-evidence-search">
      <input type="search" aria-label="检索团队知识库" maxLength={120} value={query} disabled={disabled}
        onChange={event => setQuery(event.target.value)} placeholder="搜索证据关键词"
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault(); void find();
          }
        }} />
      <button type="button" disabled={!query.trim() || disabled || busy} onClick={() => void find()}>{busy ? "检索中…" : "检索"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {results?.length === 0 && <small>未找到可用的安全摘录。单行短文档和疑似含凭据的片段不提供。</small>}
    {entries.map(item => {
      const checked = selected.some(row => row.id === item.id);
      return <article key={item.id}>
        <label><input type="checkbox" checked={checked} disabled={disabled || (!checked && selected.length >= 2)}
          onChange={event => onChange(event.target.checked ? [...selected, item] : selected.filter(row => row.id !== item.id))} />
          {locator({ ...item, version: item.version ?? "" })}</label>
        <pre>{item.excerpt}</pre>
      </article>;
    })}
  </details>;
}

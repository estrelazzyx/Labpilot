import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Copy, FileText, Users, X } from "lucide-react";
import { lexer, type MarkedToken, type Token, type Tokens } from "marked";
import "./dialogue-reply.css";

function ReplyCopy({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const fallback = useRef<HTMLDialogElement>(null);
  const [manual, setManual] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!manual) return;
    const dialog = fallback.current;
    dialog?.showModal();
    dialog?.querySelector("textarea")?.select();
    return () => dialog?.close();
  }, [manual]);

  return <>
    <button type="button" className="reply-copy" aria-label={label} title={label} onClick={async () => {
      clearTimeout(timer.current);
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        timer.current = window.setTimeout(() => setCopied(false), 1800);
      } catch {
        setCopied(false);
        setManual(true);
      }
    }}>
      {copied ? <Check size={14} /> : <Copy size={14} />}
      <span aria-live="polite">{copied ? "已复制" : "复制"}</span>
    </button>
    {manual && <dialog ref={fallback} className="manual-copy" aria-label="手动复制" onClose={() => setManual(false)}>
      <header>无法自动复制，请按 ⌘C 复制选中的内容
        <button type="button" aria-label="关闭" onClick={() => setManual(false)}><X size={16} /></button>
      </header>
      <textarea readOnly value={value} aria-label="待复制内容" />
    </dialog>}
  </>;
}

// Only build known React elements. Links, remote images and HTML stay literal text.
function renderTokens(tokens: Token[], depth = 0): ReactNode {
  const children = (nested: Token[]) => renderTokens(nested, depth + 1);
  return tokens.map((item, index) => {
    if (depth > 20) return item.raw;
    const token = item as MarkedToken;
    switch (token.type) {
      case "space": return null;
      case "br": return <br key={index} />;
      case "hr": return <hr key={index} />;
      case "text": return token.tokens ? children(token.tokens) : token.text;
      case "escape": return token.text;
      case "codespan": return <code key={index}>{token.text}</code>;
      case "strong": return <strong key={index}>{children(token.tokens)}</strong>;
      case "em": return <em key={index}>{children(token.tokens)}</em>;
      case "del": return <del key={index}>{children(token.tokens)}</del>;
      case "heading": return <h3 key={index} data-depth={token.depth}>{children(token.tokens)}</h3>;
      case "paragraph": return <p key={index}>{children(token.tokens)}</p>;
      case "blockquote": return <blockquote key={index}>{children(token.tokens)}</blockquote>;
      case "list": {
        const items = token.items.map((entry, i) => <li key={i}>{children(entry.tokens)}</li>);
        return token.ordered ? <ol key={index} start={token.start === "" ? 1 : token.start}>{items}</ol> : <ul key={index}>{items}</ul>;
      }
      case "table": {
        const row = (cells: Tokens.TableCell[], i: number) => <tr key={i}>{cells.map((cell, j) => {
          const Cell = cell.header ? "th" : "td";
          return <Cell key={j} style={{ textAlign: cell.align || "left" }}>{children(cell.tokens)}</Cell>;
        })}</tr>;
        return <div key={index} className="reply-table" role="region" aria-label="回复表格"><table>
          <thead>{row(token.header, 0)}</thead><tbody>{token.rows.map(row)}</tbody>
        </table></div>;
      }
      case "code": return <div className="reply-code" key={index}>
        <header><span>{token.lang?.split(/\s/)[0] || "代码"}</span><ReplyCopy value={token.text} label="复制代码" /></header>
        <pre role="region" aria-label="回复代码"><code>{token.text}</code></pre>
      </div>;
      default: return token.raw;
    }
  });
}

function formatReply(text: string) {
  if (text.length > 60_000) return null;
  try {
    const tokens = lexer(text, { gfm: true });
    const structured = tokens.some(t =>
      ["heading", "code", "blockquote", "table", "list", "hr"].includes(t.type) ||
      (t.type === "paragraph" && t.tokens?.some((part: Token) => ["strong", "em", "del", "codespan"].includes(part.type))));
    return structured ? renderTokens(tokens) : null;
  } catch {
    return null;
  }
}

export function DialogueReply({ text, onHandoff }: { text: string; onHandoff?: (selection: string) => void }) {
  const source = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [raw, setRaw] = useState(false);
  const formatTrigger = useRef<HTMLButtonElement | null>(null);
  const formatted = useMemo(() => formatReply(text), [text]);
  const rich = !!formatted && !raw;
  const folded = !expanded && overflows;

  useLayoutEffect(() => {
    const element = source.current;
    if (!element) return;
    const measure = () => {
      if (!element.clientWidth) return;
      const line = parseFloat(getComputedStyle(element).lineHeight);
      setOverflows(element.scrollHeight > line * (rich ? 14 : 3) + 1);
      for (const region of element.querySelectorAll<HTMLElement>(".reply-table, .reply-code pre")) {
        region.tabIndex = !folded && region.scrollWidth > region.clientWidth + 1 ? 0 : -1;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, rich, folded]);

  useLayoutEffect(() => {
    // Only reposition after an explicit mode switch, never when history is restored.
    formatTrigger.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    formatTrigger.current = null;
  }, [raw]);

  return <>
    <div ref={source} className="dialogue-reply-text" data-rich={rich} data-folded={!rich && folded} data-clipped={rich && folded}>
      {/* WebKit skips custom highlights on bare text inside the clamped block. */}
      {rich ? formatted : <span>{text}</span>}
    </div>
    <div className="reply-actions">
      {overflows && <button className="dialogue-fold" type="button" aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}>
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}{expanded ? "收起回复" : "展开回复"}
      </button>}
      <ReplyCopy value={text} label="复制回复原文" />
      {formatted && <button type="button" className="reply-format" aria-pressed={raw} onClick={event => {
        formatTrigger.current = event.currentTarget;
        setRaw(value => !value);
        setExpanded(true);
      }}><FileText size={14} />{raw ? "查看排版" : "查看原文"}</button>}
      {onHandoff && <button type="button" className="dialogue-handoff-entry" onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const selection = window.getSelection();
          const inside = selection?.anchorNode && selection.focusNode && source.current?.contains(selection.anchorNode) &&
            source.current.contains(selection.focusNode);
          onHandoff(inside ? selection.toString() : "");
        }}><Users size={14} />交给团队</button>}
    </div>
  </>;
}

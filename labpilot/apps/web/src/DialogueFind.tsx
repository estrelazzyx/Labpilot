import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { DEFAULT_APP_KEYBINDINGS } from "./DesktopNavigation";
import "./dialogue-find.css";

type Hit = { box: HTMLElement; start: Text; from: number; end: Text; to: number };

// Match what is displayed, including text split by emphasis. Never index controls, metadata or attachments.
function findText(pane: HTMLElement, term: string) {
  const hits: Hit[] = [];
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  for (const box of pane.querySelectorAll<HTMLElement>(".message-list .user-bubble, .message-list .dialogue-reply-text")) {
    let block: Element | null = null;
    let text = "";
    const nodes: { node: Text; offset: number }[] = [];
    const flush = () => {
      let cursor = 0;
      for (const match of text.matchAll(pattern)) {
        const from = match.index!, to = from + match[0].length;
        while (nodes[cursor + 1]?.offset <= from) cursor++;
        const first = nodes[cursor];
        while (nodes[cursor + 1]?.offset < to) cursor++;
        const last = nodes[cursor];
        hits.push({ box, start: first.node, from: from - first.offset, end: last.node, to: to - last.offset });
      }
      text = "";
      nodes.length = 0;
    };
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (!parent || !node.length || parent.closest("button, dialog, header, .draft-attachments, .typing")) continue;
      const group = parent.closest("p, h3, li, td, th, pre") ?? box;
      if (block !== group) { flush(); block = group; }
      nodes.push({ node, offset: text.length });
      text += node.data;
    }
    flush();
  }
  return hits;
}

function valid(hit: Hit | undefined): hit is Hit {
  return !!hit?.start.isConnected && hit.end.isConnected && hit.from <= hit.start.length && hit.to <= hit.end.length;
}

function rangeFor(hit: Hit) {
  const range = document.createRange();
  range.setStart(hit.start, hit.from);
  range.setEnd(hit.end, hit.to);
  return range;
}

function FindBar({ pane, onClose }: { pane: HTMLElement; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [position, setPosition] = useState(0);
  const current = Math.min(position, hits.length - 1);
  const move = (step: number) => {
    if (hits.length) setPosition((current + step + hits.length) % hits.length);
  };
  const term = query.trim();
  useLayoutEffect(() => {
    if (!term) { setHits([]); return; }
    const scan = () => setHits(findText(pane, term));
    scan();
    // Streaming and switching a reply between Markdown and source can replace the text nodes.
    const observer = new MutationObserver(scan);
    observer.observe(pane, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [pane, term]);

  useLayoutEffect(() => {
    // Keep extremely common queries navigable without registering thousands of live ranges.
    if (!hits.length || hits.length > 300 || typeof Highlight === "undefined" || !CSS.highlights) return;
    CSS.highlights.set("dialogue-matches", new Highlight(...hits.filter(valid).map(rangeFor)));
    return () => { CSS.highlights.delete("dialogue-matches"); };
  }, [hits]);

  useLayoutEffect(() => {
    const hit = hits[current];
    if (!valid(hit)) return;
    const { box } = hit;
    box.dataset.findActive = "true";
    const range = rangeFor(hit);
    if (typeof Highlight !== "undefined" && CSS.highlights) {
      CSS.highlights.set("dialogue-current", new Highlight(range));
    }
    const scroller = hit.start.parentElement?.closest<HTMLElement>(".reply-table, .reply-code pre");
    const left = scroller?.scrollLeft;
    let adjusted: number | undefined;
    const reveal = () => {
      const rect = range.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      if (!rect.height || !bounds.height) return;
      if (scroller) {
        const frame = scroller.getBoundingClientRect();
        if (rect.left < frame.left || rect.right > frame.right) {
          scroller.scrollLeft += rect.left - frame.left - Math.max(8, (frame.width - rect.width) / 2);
          adjusted = scroller.scrollLeft;
        }
      }
      if (rect.top < bounds.top + 12 || rect.bottom > bounds.bottom - 12) {
        pane.scrollTop += rect.top - bounds.top - Math.max(4, (bounds.height - rect.height) / 2);
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(pane);
    return () => {
      observer.disconnect();
      if (scroller && left !== undefined && scroller.scrollLeft === adjusted) scroller.scrollLeft = left;
      delete box.dataset.findActive;
      CSS.highlights?.delete("dialogue-current");
    };
  }, [current, hits, pane]);

  return <div role="search" aria-label="查找当前对话" className="dialogue-find" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); onClose(); }
    else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    }
  }}>
    <Search size={16} aria-hidden="true" />
    <input autoFocus id="dialogue-find-query" aria-label="查找对话正文" autoComplete="off"
      placeholder="查找对话正文" maxLength={120} value={query} onChange={event => {
        setQuery(event.currentTarget.value);
        setPosition(0);
      }} />
    <span role="status" aria-live="polite">{!term ? "" : hits.length ? (current + 1) + " / " + hits.length : "无匹配"}</span>
    <button type="button" disabled={!hits.length} aria-label="上一处匹配" title="上一处 · Shift + Enter" onClick={() => move(-1)}><ChevronUp size={17} /></button>
    <button type="button" disabled={!hits.length} aria-label="下一处匹配" title="下一处 · Enter" onClick={() => move(1)}><ChevronDown size={17} /></button>
    <button type="button" aria-label="关闭查找" title="关闭 · Esc" onClick={onClose}><X size={16} /></button>
  </div>;
}

export function useDialogueFind(enabled: boolean, scope: string, pane: RefObject<HTMLElement | null>,
  followsLatest: RefObject<boolean>) {
  const [opened, setOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const saved = useRef<{ top: number; latest: boolean; target: HTMLElement; scope: string } | null>(null);
  const active = enabled && opened && saved.current?.scope === scope;
  const open = (target?: HTMLElement) => {
    if (active) {
      const field = document.querySelector<HTMLInputElement>("#dialogue-find-query");
      field?.focus();
      field?.select();
      return;
    }
    if (!pane.current || !trigger.current) return;
    saved.current = { top: pane.current.scrollTop, latest: followsLatest.current, target: target ?? trigger.current, scope };
    followsLatest.current = false;
    setOpened(true);
  };
  useLayoutEffect(() => {
    const previous = saved.current;
    if (active || !previous) return;
    saved.current = null;
    setOpened(false);
    if (previous.scope !== scope || !pane.current) return;
    followsLatest.current = previous.latest;
    pane.current.scrollTop = previous.latest ? pane.current.scrollHeight : previous.top;
    if (enabled && previous.target.isConnected) previous.target.focus({ preventScroll: true });
  }, [active, enabled, followsLatest, pane, scope]);

  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey ||
        event.metaKey === event.ctrlKey || event.key.toLowerCase() !== DEFAULT_APP_KEYBINDINGS.findConversation.key ||
        document.querySelector('dialog[open], [aria-modal="true"]') ||
        (event.target instanceof Element && event.target.closest(".desktop-terminal-dock, .inspector"))) return;
      event.preventDefault();
      open(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [enabled, scope, active]);

  return {
    active,
    button: enabled && <button ref={trigger} className="dialogue-find-trigger" type="button" aria-label="查找当前对话"
      aria-keyshortcuts="Meta+F Control+F" aria-expanded={active} title={"查找当前对话 · " + DEFAULT_APP_KEYBINDINGS.findConversation.label}
      onClick={() => active ? setOpened(false) : open()}><Search size={16} aria-hidden="true" /></button>,
    bar: active && pane.current && <FindBar pane={pane.current} onClose={() => setOpened(false)} />,
  };
}

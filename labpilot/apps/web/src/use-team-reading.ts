import { useCallback, useLayoutEffect, useRef, useState } from "react";

type TextPoint = { index: number; offset: number };
type ReadingAnchor = { id: string; offset: number; text?: TextPoint };

function textPosition(body: HTMLElement, index: number) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const length = node.textContent?.length ?? 0;
    if (index < length) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      return range.getBoundingClientRect().top;
    }
    index -= length;
    node = walker.nextNode();
  }
}

function readAnchor(log: HTMLElement): ReadingAnchor | undefined {
  const viewport = log.getBoundingClientRect();
  const row = [...log.querySelectorAll<HTMLElement>(":scope > [data-message-id]")].find(message => {
    const rect = message.getBoundingClientRect();
    return rect.bottom > viewport.top && rect.top < viewport.bottom;
  });
  if (!row?.dataset.messageId) return;
  const anchor: ReadingAnchor = { id: row.dataset.messageId, offset: row.getBoundingClientRect().top - viewport.top };
  const body = row.querySelector<HTMLElement>(":scope > p");
  const box = body?.getBoundingClientRect();
  if (!body || !box || box.top > viewport.top || box.bottom < viewport.top + 6) return anchor;
  const caret = document.caretRangeFromPoint?.(box.left + 5, viewport.top + 6);
  if (!caret || !body.contains(caret.startContainer)) return anchor;
  const prefix = document.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(caret.startContainer, caret.startOffset);
  const index = prefix.toString().length;
  const top = textPosition(body, index);
  if (top !== undefined) anchor.text = { index, offset: top - viewport.top };
  return anchor;
}

export function useTeamReading(completed: readonly string[] | undefined, historical = false, onAnchor?: (id?: string) => void) {
  const transcript = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const outsideLatest = useRef(historical);
  outsideLatest.current = historical;
  const readingAnchor = useRef<ReadingAnchor | undefined>(undefined);
  const lastScrollTop = useRef<number | undefined>(undefined);
  const priorReplies = useRef<Set<string> | undefined>(undefined);
  const resize = useRef<ResizeObserver | undefined>(undefined);
  const observed = useRef(new Set<Element>());
  const [away, setAway] = useState(false);
  const [unread, setUnread] = useState(0);

  const restore = useCallback(() => {
    const log = transcript.current;
    if (!log?.clientHeight || getComputedStyle(log).visibility === "hidden") return;
    if (following.current) log.scrollTop = log.scrollHeight;
    else if (readingAnchor.current) {
      const anchor = readingAnchor.current;
      const row = document.getElementById("team-entry-" + anchor.id);
      if (row?.parentElement === log) {
        const viewportTop = log.getBoundingClientRect().top;
        const body = row.querySelector<HTMLElement>(":scope > p");
        const textTop = anchor.text && body && textPosition(body, anchor.text.index);
        if (typeof textTop === "number" && body && textTop < body.getBoundingClientRect().bottom) {
          log.scrollTop += textTop - viewportTop - (anchor.text?.offset ?? 0);
        } else log.scrollTop += row.getBoundingClientRect().top - viewportTop - anchor.offset;
      } else readingAnchor.current = readAnchor(log);
    }
    // Our scroll writes also emit scroll events, so only a different offset starts a new reading anchor.
    lastScrollTop.current = log.scrollTop;
  }, []);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (!log) return;
    resize.current = new ResizeObserver(restore);
    resize.current.observe(log, { box: "border-box" });
    return () => {
      resize.current?.disconnect();
      resize.current = undefined;
      observed.current.clear();
    };
  }, [restore]);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (!log) return;
    const rows = new Set(Array.from(log.children));
    for (const row of observed.current) if (!rows.has(row)) resize.current?.unobserve(row);
    for (const row of rows) if (!observed.current.has(row)) resize.current?.observe(row, { box: "border-box" });
    observed.current = rows;
    restore();
    if (!completed) return;
    const previous = priorReplies.current;
    priorReplies.current = new Set(completed);
    if (!previous || (following.current && !historical)) return;
    const additions = completed.filter(id => !previous.has(id)).length;
    if (additions) setUnread(count => count + additions);
  });

  const readHere = useCallback(() => {
    const log = transcript.current;
    if (!log?.clientHeight) return;
    following.current = !outsideLatest.current && log.scrollHeight <= log.clientHeight + 20;
    readingAnchor.current = readAnchor(log);
    lastScrollTop.current = log.scrollTop;
    setAway(!following.current);
    onAnchor?.(following.current ? undefined : readingAnchor.current?.id);
  }, [onAnchor]);
  const jumpToLatest = () => {
    following.current = true;
    readingAnchor.current = undefined;
    setAway(false);
    setUnread(0);
    onAnchor?.();
    restore();
  };
  const onScroll = () => {
    const log = transcript.current;
    if (!log?.clientHeight || Math.abs(log.scrollTop - (lastScrollTop.current ?? -2)) < 1) return;
    if (!historical && log.scrollHeight - log.clientHeight - log.scrollTop <= 20) jumpToLatest();
    else readHere();
  };
  const jumpTo = useCallback((node: Element, block: "start" | "center") => {
    const log = transcript.current;
    if (!log?.contains(node)) return;
    const target = node.getBoundingClientRect();
    log.scrollTop += target.top - log.getBoundingClientRect().top - (block === "center" ? (log.clientHeight - target.height) / 2 : 0);
    readHere();
  }, [readHere]);
  return { transcript, away, unread, readHere, jumpToLatest, onScroll, jumpTo };
}

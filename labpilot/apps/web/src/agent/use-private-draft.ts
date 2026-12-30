import { useEffect, useRef, useState } from "react";
import { emptyPrivateDraft, isPrivateDraft, type PrivateDraft } from "./private-draft-wire";
import type { ClientCommand } from "./types";

type Entry = { draft: PrivateDraft; pending: boolean };
export type PrivateDraftCache = Map<string, Entry>;
type Request = (command: ClientCommand) => Promise<unknown>;

function journal(scope: string): PrivateDraft | undefined {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem("labpilot.privateDraft:" + scope) ?? "null");
    return isPrivateDraft(value) ? value : undefined;
  } catch { return undefined; }
}

function writeJournal(scope: string, draft: PrivateDraft | undefined) {
  try {
    const key = "labpilot.privateDraft:" + scope;
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}

export function usePrivateDraft(scope: string, desktop: boolean, connected: boolean, request: Request, cache: PrivateDraftCache) {
  const [draft, setDraft] = useState(emptyPrivateDraft);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const live = useRef({ connected, request });
  live.current = { connected, request };

  const save = (entry: Entry) => {
    if (!desktop) return;
    if (!live.current.connected) {
      setProblem("草稿等待重连后保存。");
      return;
    }
    void live.current.request({ type: "desktop_draft_put", key: JSON.parse(scope), text: entry.draft.text,
      privateDraft: entry.draft }).then(() => {
      if (cache.get(scope) !== entry) return;
      entry.pending = false;
      writeJournal(scope, undefined);
      setProblem("");
    }).catch(() => {
      if (cache.get(scope) === entry) setProblem("草稿和范围尚未同步。可重试。");
    });
  };

  useEffect(() => {
    if (!scope) return;
    if (!desktop) {
      setDraft(cache.get(scope)?.draft ?? journal(scope) ?? emptyPrivateDraft);
      setReady(true);
      return;
    }
    setReady(false);
    if (!connected) return;
    let current = true;
    setProblem("");
    void request({ type: "desktop_draft_get", key: JSON.parse(scope), privateDraft: true }).then(result => {
      if (!current) return;
      if (!isPrivateDraft(result)) {
        setProblem("Bridge 尚不支持恢复私聊草稿范围。请更新 Bridge 后重试。");
        return;
      }
      const stored = journal(scope);
      const cached = cache.get(scope);
      const entry = cached?.pending ? cached : stored ? { draft: stored, pending: true } : { draft: result, pending: false };
      cache.set(scope, entry);
      setDraft(entry.draft);
      setReady(true);
      if (entry.pending) save(entry);
    }).catch(() => { if (current) setProblem("无法核对私聊草稿范围。请重试。"); });
    return () => { current = false; };
  }, [scope, desktop, connected, request, cache, attempt]);

  const change = (patch: Partial<Omit<PrivateDraft, "version">>, expected?: PrivateDraft) => {
    if (!scope) return;
    const current = cache.get(scope)?.draft ?? draft;
    if (expected && current !== expected) return;
    const entry = { draft: { ...current, ...patch }, pending: desktop };
    cache.set(scope, entry);
    setDraft(entry.draft);
    if (!writeJournal(scope, entry.draft)) setProblem("无法写入此窗口的草稿备份。");
    save(entry);
  };
  const retry = () => {
    const entry = cache.get(scope);
    if (ready && entry?.pending) save(entry);
    else setAttempt(value => value + 1);
  };
  return { draft, ready, problem, change, retry };
}

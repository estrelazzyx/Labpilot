import { useEffect, useRef, useState } from "react";
import type { ClientCommand } from "./types";

type Entry = { text: string; saved: boolean };

export function useDesktopDraft(scope: string, connected: boolean, request: (command: ClientCommand) => Promise<unknown>,
  restore: (text: string) => void) {
  const entries = useRef(new Map<string, Entry>());
  const [problem, setProblem] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const active = useRef({ scope, connected, request, restore });
  active.current = { scope, connected, request, restore };

  const save = (key: string, entry: Entry) => {
    if (!active.current.connected) {
      setProblem("草稿暂未保存，重连后会重试。");
      return;
    }
    void active.current.request({ type: "desktop_draft_put", key: JSON.parse(key), text: entry.text }).then(() => {
      if (entries.current.get(key) !== entry) return;
      entry.saved = true;
      if (active.current.scope === key) setProblem("");
    }).catch(() => {
      if (active.current.scope === key && entries.current.get(key) === entry) setProblem("草稿未保存。可重试或复制文字。");
    });
  };

  useEffect(() => {
    if (!scope || !connected) return;
    const previous = entries.current.get(scope);
    if (previous) {
      active.current.restore(previous.text);
      if (!previous.saved) save(scope, previous);
      else setProblem("");
      return;
    }
    let current = true;
    setProblem("");
    void request({ type: "desktop_draft_get", key: JSON.parse(scope) }).then(result => {
      if (current && active.current.scope === scope && !entries.current.has(scope) && typeof result === "string") {
        active.current.restore(result);
      }
    }).catch(() => {
      if (current) setProblem("无法读取本地草稿。");
    });
    return () => { current = false; };
  }, [scope, connected, request, loadAttempt]);

  const change = (text: string, key = active.current.scope) => {
    if (!key) return;
    const entry = { text, saved: false };
    entries.current.delete(key);
    entries.current.set(key, entry);
    if (entries.current.size > 48) entries.current.delete(entries.current.keys().next().value!);
    save(key, entry);
  };
  return { change, problem, retry: () => {
    const entry = entries.current.get(scope);
    if (entry) save(scope, entry);
    else setLoadAttempt(attempt => attempt + 1);
  } };
}

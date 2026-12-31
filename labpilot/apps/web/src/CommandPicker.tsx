import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Command, FileText, Puzzle, Sparkles } from "lucide-react";
import type { BridgeCommand } from "./agent/types";
import "./command-picker.css";

const kinds = {
  extension: { icon: Puzzle, label: "扩展" },
  prompt: { icon: FileText, label: "模板" },
  skill: { icon: Sparkles, label: "技能" },
};

function reveal(panel: HTMLDivElement | null) {
  const row = panel?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!panel || !row) return;
  const start = row.offsetTop;
  const end = start + row.offsetHeight;
  if (start < panel.scrollTop) panel.scrollTop = start;
  else if (end > panel.scrollTop + panel.clientHeight) panel.scrollTop = end - panel.clientHeight;
}

export function useCommandPicker(input: string, commands: BridgeCommand[], enabled: boolean,
  choose: (command: BridgeCommand) => void) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  const query = enabled && focused && !dismissed && /^\/\S*$/.test(input) ? input.slice(1).toLowerCase() : null;
  const matches = query === null ? [] : commands.filter(command => command.name.toLowerCase().includes(query));
  const open = matches.length > 0;
  const active = Math.min(index, matches.length - 1);

  useLayoutEffect(() => {
    const popup = menu.current;
    const composer = popup?.closest(".composer");
    if (!popup || !composer) return;
    const fit = () => {
      const { top, bottom } = composer.getBoundingClientRect();
      const above = top - 16;
      const below = innerHeight - bottom - 16;
      const useBelow = above < 160 && below > above;
      const available = useBelow ? below : above;
      popup.dataset.below = String(useBelow);
      popup.dataset.tight = String(available < 150);
      popup.style.maxHeight = Math.min(268, Math.max(48, available)) + "px";
      reveal(list.current);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(composer);
    const transcript = composer.closest(".desktop-dialogue-surface")?.querySelector(".chat-scroll");
    if (transcript) observer.observe(transcript);
    window.addEventListener("resize", fit);
    return () => { observer.disconnect(); window.removeEventListener("resize", fit); };
  }, [open]);

  useLayoutEffect(() => { reveal(list.current); }, [active, query, open]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey ||
      event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    if (event.key === "Escape") setDismissed(true);
    else if (event.key === "ArrowDown") setIndex((active + 1) % matches.length);
    else if (event.key === "ArrowUp") setIndex((active + matches.length - 1) % matches.length);
    else if (event.key === "Tab" || event.key === "Enter") choose(matches[active]);
    else return false;
    event.preventDefault();
    return true;
  };

  const reset = () => { setDismissed(false); setIndex(0); };
  const fieldProps = {
    onFocus: () => { setFocused(true); reset(); },
    onBlur: () => setFocused(false),
    "aria-autocomplete": "list" as const,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant": open ? id + "-" + active : undefined,
  };
  const popup = open && <div className="slash-menu command-picker" ref={menu}
    onMouseDown={event => event.preventDefault()}>
    <header><Command size={13} aria-hidden="true" />可用命令 · {matches.length}
      <small>↑ ↓ 选择　Tab 补全　Esc 关闭</small>
    </header>
    <div className="command-results" ref={list} id={id} role="listbox" aria-label="输入命令">
      {matches.map((command, i) => {
        const { icon: Icon, label } = kinds[command.source];
        const description = command.name === "labpilot-agents" && command.source === "extension"
          ? "查看已安装的只读研究与代码助手" : command.description;
        return <button type="button" role="option" key={command.source + "-" + command.name}
          id={id + "-" + i} aria-selected={i === active} tabIndex={-1} title={description}
          onPointerMove={() => setIndex(i)} onClick={() => choose(command)}>
          <Icon size={15} aria-hidden="true" /><code>/{command.name}</code><span>{description}</span><i>{label}</i>
        </button>;
      })}
    </div>
  </div>;
  return { onKeyDown, fieldProps, popup, reset };
}

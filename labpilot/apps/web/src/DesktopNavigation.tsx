import { useEffect, useRef, useState } from "react";
import { Activity, Folder, FolderOpen, Inbox, MessageSquare, PackageCheck, Plus, Search, SearchX, Settings2, UserRound, Users, X } from "lucide-react";
import "./command-palette.css";
import type { DesktopEntry, DesktopGroup, DesktopView } from "./agent/desktop-wire";

export const DEFAULT_APP_KEYBINDINGS = { commandPalette: { key: "k", label: /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K" }, findConversation: { key: "f", label: "⌘F" } };

type PaletteCommand = "new" | "runs" | "settings" | "reports" | "dialogue" | "deliverables";
export type PaletteAction = DesktopView | { [Kind in PaletteCommand]: { kind: Kind } }[PaletteCommand];
type Category = "all" | "conversation" | "team" | "command" | "project";
type Item = { id: string; title: string; detail: string; category: Exclude<Category, "all">; action: PaletteAction; keywords?: string };
const categories: ReadonlyArray<[Category, string]> = [
  ["all", "当前项目"], ["conversation", "对话"], ["team", "团队"], ["command", "命令"], ["project", "切换项目"],
];
const categoryPrompts: Record<Category, string> = {
  all: "搜索会话、团队或命令", conversation: "搜索当前项目的对话", team: "搜索团队和成员会话",
  command: "搜索命令", project: "输入要切换的项目名称",
};
const itemId = (target: DesktopView) => target.kind === "session" ? target.project + "/" + target.session
  : target.kind === "team" ? target.project + "/" + target.teamId + "/" + (target.chatId ?? "") : target.project;

export function DesktopProjects({ groups, project, active, onNavigate }: {
  groups: DesktopGroup[]; project: string; active?: DesktopView; onNavigate: (target: DesktopView) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

  const row = (entry: DesktopEntry) =>
    <button className="desktop-thread" key={itemId(entry)} aria-current={active && itemId(active) === itemId(entry) ? "page" : undefined} title={entry.title} onClick={() => onNavigate(entry)}>
      {entry.kind === "team" ? <Users size={13} /> : <MessageSquare size={13} />}
      <span><strong>{entry.pinned ? "★ " : ""}{entry.title}</strong></span>
      <time dateTime={new Date(entry.modified).toISOString()}>{date.format(entry.modified)}</time>
    </button>;

  return <nav className="desktop-project-list" aria-label="项目与会话">
    <h2>项目会话</h2>
    {groups.map(group => {
      const open = expanded[group.project] ?? group.project === project;
      const preview = group.entries.filter(entry => Number.isFinite(entry.modified) && entry.modified > 0 && !entry.archived)
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.modified - a.modified).slice(0, 16);
      return <section key={group.project} className={group.project === project ? "active" : undefined}>
        <div className="desktop-project-row">
          <button type="button" aria-expanded={open} aria-label={(open ? "收起 " : "展开 ") + group.title}
            onClick={() => setExpanded(current => ({ ...current, [group.project]: !open }))}>{open ? "⌄" : "›"}</button>
          <button type="button" title={group.project} onClick={() => onNavigate({ kind: "project", project: group.project })}><Folder size={15} /><span>{group.title}</span></button>
        </div>
        {open && <div className="desktop-project-threads">
          {preview.length ? preview.map(entry => row(entry)) : <small>还没有会话</small>}
        </div>}
      </section>;
    })}
  </nav>;
}

export function CommandPalette({ groups, project, reports, onClose, onAction, busy }: {
  groups: DesktopGroup[]; project: string; reports: boolean; onClose: () => void; onAction: (action: PaletteAction) => void; busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState(0);
  const [category, setCategory] = useState<Category>("all");
  const queryParts = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const group = groups.find(item => item.project === project);
  const commands: Item[] = [
    { id: "new", title: "新建对话", detail: "命令", category: "command", action: { kind: "new" }, keywords: "new chat 会话" },
    { id: "dialogue", title: "返回普通对话", detail: "工作区", category: "command", action: { kind: "dialogue" }, keywords: "conversation chat" },
    { id: "team", title: "打开团队工作区", detail: "工作区", category: "command", action: { kind: "team_home", project }, keywords: "team" },
    { id: "deliverables", title: "项目交付物", detail: "命令", category: "command", action: { kind: "deliverables" }, keywords: "任务模板 delivery" },
    { id: "runs", title: "运行中心", detail: "命令", category: "command", action: { kind: "runs" }, keywords: "任务 进度 run" },
    ...(reports ? [{ id: "reports", title: "查看团队汇报", detail: "命令", category: "command", action: { kind: "reports" }, keywords: "收件箱 report" } as const] : []),
    { id: "settings", title: "打开设置", detail: "命令", category: "command", action: { kind: "settings" }, keywords: "偏好 settings 模型" },
  ];
  const projectItems: Item[] = groups.map(item => ({ id: "project/" + item.project, title: item.title,
    detail: item.project === project ? "当前项目" : "项目", category: "project", action: { kind: "project", project: item.project } }));
  const threads: Item[] = (group?.entries ?? []).filter(entry => !entry.archived).map(entry => ({
    id: itemId(entry), title: entry.title, detail: entry.kind === "team" ? (entry.chatId ? entry.teamName ?? "团队会话" : "团队") : "普通对话",
    category: entry.kind === "team" ? "team" : "conversation", action: entry,
  }));
  const matches = (category === "project" ? projectItems : [...commands, ...threads])
    .filter(item => (category === "all" || item.category === category) &&
      queryParts.every(part => [item.title, item.detail, item.keywords].join(" ").toLocaleLowerCase().includes(part)));
  const active = Math.min(position, Math.max(0, matches.length - 1));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => { if (element?.open) element.close(); };
  }, []);
  useEffect(() => {
    dialog.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [active, category, query, matches.length]);

  return <dialog ref={dialog} className="desktop-palette" aria-label="命令面板"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
        event.preventDefault();
        onClose();
      }
    }}
    onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <div className="desktop-palette-body">
      <div className="palette-search"><Search size={19} aria-hidden="true" />
        <input ref={input} type="search" role="combobox" aria-label={categoryPrompts[category]}
        aria-autocomplete="list" aria-expanded="true" aria-controls="desktop-palette-results" aria-activedescendant={matches.length ? "desktop-result-" + active : undefined}
        placeholder={categoryPrompts[category]} value={query} onChange={event => { setQuery(event.target.value); setPosition(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (matches.length && (event.key === "PageDown" || event.key === "PageUp")) {
            event.preventDefault();
            const list = dialog.current?.querySelector<HTMLElement>('[role="listbox"]');
            const height = list?.querySelector<HTMLElement>('[role="option"]')?.offsetHeight || 1;
            const page = Math.max(1, Math.floor((list?.clientHeight ?? 0) / height) - 1);
            const next = active + (event.key === "PageDown" ? page : -page);
            setPosition(Math.min(matches.length - 1, Math.max(0, next)));
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!matches.length) return;
            event.preventDefault();
            setPosition((active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }
          if (event.key === "Enter" && matches[active] && !busy) { event.preventDefault(); onAction(matches[active].action); }
        }} />
        {query && <button type="button" className="palette-clear" aria-label="清空搜索" title="清空搜索"
          onClick={() => { setQuery(""); setPosition(0); input.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
        <kbd>Esc</kbd>
      </div>
      <div className="palette-scope">
        <span title={project}><FolderOpen size={14} aria-hidden="true" />{group?.title ?? "当前项目"}</span>
        <nav aria-label="按类型筛选">{categories.map(([key, title]) => <button key={key} type="button" aria-pressed={category === key}
          onClick={() => { setCategory(key); setPosition(0); input.current?.focus(); }}>{title}</button>)}</nav>
      </div>
      <div id="desktop-palette-results" role="listbox">
        {matches.map((item, index) => {
          const Icon = item.action.kind === "new" ? Plus : item.action.kind === "runs" ? Activity : item.action.kind === "settings" ? Settings2
            : item.action.kind === "deliverables" ? PackageCheck : item.action.kind === "reports" ? Inbox
            : item.action.kind === "team_home" ? Users : item.category === "project" ? Folder
            : item.category === "team" ? ("chatId" in item.action ? UserRound : Users) : MessageSquare;
          return <button key={item.id} id={"desktop-result-" + index} type="button" role="option"
            aria-selected={index === active} tabIndex={-1} disabled={busy} onMouseMove={event => {
              if (event.movementX || event.movementY) setPosition(index);
            }} onClick={() => onAction(item.action)}>
            <Icon size={16} aria-hidden="true" /><strong title={item.title}>{item.title}</strong><small title={item.detail}>{item.detail}</small>
          </button>;
        })}
        {!matches.length && <p className="palette-empty"><SearchX size={23} aria-hidden="true" />
          {query ? "没有匹配结果，试试其他关键词或切换分类。" : "这个分类下还没有记录。"}</p>}
      </div>
      <footer><span role="status">{matches.length} 项结果</span>
        <span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span></footer>
    </div>
  </dialog>;
}

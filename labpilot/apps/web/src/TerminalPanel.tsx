import { useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ChevronDown, ChevronUp, SquareTerminal, X } from "lucide-react";
import type { BridgeMessage, PermissionMode } from "./agent/types";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";

export type TerminalCommand = (
  | { type: "terminal_open"; cols?: number; rows?: number }
  | { type: "terminal_input"; data: string }
  | { type: "terminal_resize"; cols: number; rows: number }
  | { type: "terminal_close" }
) & { project?: string; lease?: string; confirmed?: boolean };

export interface TerminalPanelProps {
  connected: boolean;
  permission: PermissionMode;
  project: string;
  endpoint: string;
  desktop?: boolean;
  theme?: "light" | "dark";
  collapsed?: boolean;
  onCollapse?: () => void;
  onClose?: () => void;
  request: (command: TerminalCommand) => Promise<unknown>;
  subscribe: (listener: (message: BridgeMessage) => void) => () => void;
}

const themes: Record<"light" | "dark", ITheme> = {
  dark: { background: "#171820", foreground: "#e8eaf1", cursor: "#b2b7ff", selectionBackground: "#41466a",
    black: "#171820", brightBlack: "#a6abba", red: "#f1a2a6", green: "#9bd2ad", yellow: "#eacf8e", blue: "#9abbf0" },
  light: { background: "#f3f4f7", foreground: "#20222b", cursor: "#4943bd", selectionBackground: "#dfe3fb",
    black: "#282a34", brightBlack: "#565b70", red: "#9b3448", green: "#216346", yellow: "#765415", blue: "#27569a",
    magenta: "#754589", cyan: "#25626b", white: "#3d4258", brightWhite: "#20222b", brightRed: "#952c44",
    brightGreen: "#216346", brightYellow: "#765415", brightBlue: "#27569a", brightMagenta: "#754589", brightCyan: "#25626b" },
};

export function TerminalPanel({ connected, permission, project, endpoint, desktop = false, theme = "dark", collapsed = false,
  request, subscribe, onClose, onCollapse }: TerminalPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const running = useRef(false);
  const api = useRef({ request, subscribe });
  api.current = { request, subscribe };
  const [status, setStatus] = useState("已停止");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmStart, setConfirmStart] = useState(false);
  const [lease] = useState(() => desktop ? crypto.randomUUID() : "");
  const activeTheme = useRef(theme);
  activeTheme.current = theme;
  const isCollapsed = useRef(collapsed);
  isCollapsed.current = collapsed;
  const allowed = connected && !!project && (desktop || permission === "full");
  const commandScope = desktop ? { project, lease } : {};

  useEffect(() => {
    if (!host.current) return;
    const term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'Menlo, Monaco, "DejaVu Sans Mono", monospace', letterSpacing: 0, scrollback: 2000, disableStdin: true,
      theme: themes[activeTheme.current] });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    terminal.current = term;
    // Terminal output must never read or write the browser clipboard through OSC 52.
    const clipboard = term.parser.registerOscHandler(52, () => true);
    let pendingBytes = 0;
    let active = true;
    const report = (cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); };
    const input = term.onData(data => {
      if (!running.current) return;
      if (new TextEncoder().encode(data).length > 16384) { setError("粘贴内容过大，每次最多发送 16 KiB。"); return; }
      void api.current.request({ type: "terminal_input", data, ...commandScope }).catch(report);
    });
    const resize = term.onResize(({ cols, rows }) => {
      if (running.current) void api.current.request({ type: "terminal_resize", cols, rows, ...commandScope }).catch(report);
    });
    const observer = new ResizeObserver(() => {
      if (isCollapsed.current) return;
      const size = fit.proposeDimensions();
      if (size) term.resize(Math.min(500, Math.max(2, size.cols)), Math.min(300, Math.max(2, size.rows)));
    });
    observer.observe(host.current);
    const unsubscribe = api.current.subscribe(message => {
      if (message.kind !== "event") return;
      const event = message.payload;
      if (desktop && event.lease !== lease) return;
      if (event.type === "terminal_output" && typeof event.data === "string") {
        try {
          const bytes = Uint8Array.from(atob(event.data), character => character.charCodeAt(0));
          pendingBytes += bytes.length;
          if (pendingBytes > 2 * 1024 * 1024) {
            running.current = false;
            term.options.disableStdin = true;
            setError("终端输出超出显示缓冲区限制，终端已停止。");
            void api.current.request({ type: "terminal_close", ...commandScope }).catch(report);
            return;
          }
          term.write(bytes, () => { pendingBytes -= bytes.length; });
        } catch { setError("终端输出格式无效。"); }
      } else if (event.type === "terminal_opened") {
        running.current = true;
        term.options.disableStdin = false;
        setStatus("运行中");
        term.focus();
      } else if (event.type === "terminal_exit") {
        running.current = false;
        term.options.disableStdin = true;
        setStatus(`已退出（${event.code ?? event.signal ?? "已关闭"}）`);
      } else if (event.type === "terminal_error" && typeof event.message === "string") {
        setError(event.message);
      }
    });
    return () => {
      active = false;
      running.current = false;
      unsubscribe(); observer.disconnect(); input.dispose(); resize.dispose(); clipboard.dispose(); term.dispose();
      terminal.current = null;
      void api.current.request({ type: "terminal_close", ...commandScope }).catch(() => {});
    };
  }, [project, endpoint, lease]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = themes[theme];
  }, [theme]);

  useEffect(() => {
    if (!allowed) {
      running.current = false;
      if (terminal.current) terminal.current.options.disableStdin = true;
      setStatus("已停止");
      setConfirmStart(false);
    }
  }, [allowed]);

  const control = async (open: boolean) => {
    setBusy(true); setError("");
    try {
      if (open) {
        terminal.current?.reset();
        await request({ type: "terminal_open", cols: terminal.current?.cols ?? 80, rows: terminal.current?.rows ?? 24,
          ...commandScope, ...(desktop ? { confirmed: true } : {}) });
      } else await request({ type: "terminal_close", ...commandScope });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  return <section className="terminal-panel" aria-label={desktop ? "手动终端" : "交互式终端"} data-terminal-theme={theme}>
    <div className="terminal-toolbar"><SquareTerminal size={15} /><strong>{desktop ? "手动终端" : "终端"}</strong>
      <span role="status">{!connected ? "连接已断开" : status}</span>
      {desktop && <code title={project}>{project.split("/").filter(Boolean).at(-1) || "未选择项目"}</code>}
      <button disabled={!allowed || busy || running.current || confirmStart || collapsed}
        onClick={() => desktop ? setConfirmStart(true) : void control(true)}>启动终端</button>
      <button disabled={!connected || busy || !running.current} onClick={() => void control(false)}>停止</button>
      {onCollapse && <button type="button" aria-label={collapsed ? "展开终端" : "收起终端"}
        title={collapsed ? "展开终端" : "收起终端"} aria-expanded={!collapsed} onClick={onCollapse}>
        {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>}
      {onClose && <button type="button" aria-label="关闭终端面板" title="关闭终端面板" onClick={onClose}><X size={15} /></button>}
    </div>
    {!desktop && <div className="terminal-location"><span title={endpoint}>{endpoint}</span><code title={project}>{project || "未选择项目"}</code></div>}
    {confirmStart && !collapsed && <div className="terminal-confirm"><span>在「{project.split("/").filter(Boolean).at(-1)}」打开本地 shell。应用以当前 macOS 用户身份执行你输入的命令。</span>
      <button type="button" disabled={!allowed || busy} onClick={() => { setConfirmStart(false); void control(true); }}>确认启动</button>
      <button type="button" onClick={() => setConfirmStart(false)}>取消</button></div>}
    {!connected ? <p className="terminal-notice">{desktop ? "连接断开后终端已关闭，重连后可重新启动。" : "连接 Bridge 后，即可在对应机器上运行命令。"}</p>
      : !desktop && permission !== "full" ? <p className="terminal-notice">请选择「完全访问」以启动交互式终端。命令将以 Bridge 运行用户的身份直接执行。</p>
      : !desktop ? <p className="terminal-notice">命令在当前连接的 Bridge 所在机器上执行。关闭此面板将停止终端。</p> : null}
    {error && <p className="terminal-error" role="alert">{error}</p>}
    <div className="terminal-screen" hidden={collapsed} ref={host} />
  </section>;
}

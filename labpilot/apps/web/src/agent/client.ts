import type { BridgeMessage, ClientCommand, ExtensionUIResponse, ImageContent, ModelInfo, RpcEvent, RpcMessage, RpcResponse, RpcState, ThinkingLevel } from "./types";

import { encodeCommand } from "./bridge-wire";
import { decodeKnowledgeQuestion, type KnowledgeSource } from "./knowledge-wire";
import type { AppearanceMode, ReadingPreferences } from "./appearance";

declare global {
  interface Window {
    labpilotDesktop?: { token: string; appearance?: AppearanceMode; reading?: ReadingPreferences };
  }
}

type Listener = (message: BridgeMessage) => void;

export class AgentBridge {
  private socket?: WebSocket;
  private readonly listeners = new Set<Listener>();
  private nextId = 1;
  private reconnectTimer?: number;
  private disposed = false;
  private resume?: string;
  private readonly pending = new Map<string, { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: number }>();

  get endpoint(): string {
    const local = `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`;
    return window.labpilotDesktop ? local : localStorage.getItem("labpilot.bridgeEndpoint") || local;
  }

  reconnect(endpoint: string, token: string): void {
    if (window.labpilotDesktop) throw new Error("桌面版由应用管理本机服务连接。");
    localStorage.setItem("labpilot.bridgeEndpoint", endpoint);
    localStorage.setItem(`labpilot.bridgeToken:${endpoint}`, token);
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.closeSocket();
    this.rejectPending();
    this.emitError("正在连接执行环境…");
    this.connect();
  }

  connect(): void {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    this.closeSocket();
    this.disposed = false;
    const endpoint = this.endpoint;
    this.socket = new WebSocket(endpoint);
    this.socket.onopen = () => {
      const token = window.labpilotDesktop?.token ?? localStorage.getItem(`labpilot.bridgeToken:${endpoint}`) ?? (localStorage.getItem("labpilot.bridgeEndpoint") ? "" : localStorage.getItem("labpilot.bridgeToken"));
      if (window.labpilotDesktop && !this.resume) {
        try {
          this.resume = sessionStorage.getItem("labpilot.workspaceConnection") ?? crypto.randomUUID();
          sessionStorage.setItem("labpilot.workspaceConnection", this.resume);
        } catch { this.resume ??= crypto.randomUUID(); }
      }
      if (token) this.socket?.send(JSON.stringify({ type: "auth", token, resume: this.resume }));
    };
    this.socket.onmessage = event => {
      try {
        const parsed = JSON.parse(String(event.data)) as BridgeMessage;
        if (parsed.kind === "response" && parsed.payload.id) {
          const pending = this.pending.get(parsed.payload.id);
          if (pending) {
            window.clearTimeout(pending.timer);
            this.pending.delete(parsed.payload.id);
            if (parsed.payload.success) pending.resolve(parsed.payload.data);
            else pending.reject(new Error(parsed.payload.error ?? "Request failed."));
          }
        }
        this.listeners.forEach(listener => listener(parsed));
      } catch {
        this.emitError("Agent bridge returned invalid data.");
      }
    };
    this.socket.onerror = () => { if (!window.labpilotDesktop) this.emitError("Agent bridge connection failed."); };
    this.socket.onclose = () => {
      this.socket = undefined;
      this.rejectPending();
      if (!this.disposed) this.listeners.forEach(listener => listener({ kind: "disconnected", payload: { message: "连接已断开，正在重连…" } }));
      if (!this.disposed) this.reconnectTimer = window.setTimeout(() => this.connect(), 1_500);
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(command: ClientCommand): string {
    const id = String(this.nextId++);
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error("Agent bridge is offline.");
    this.socket.send(encodeCommand({ ...command, id }));
    return id;
  }

  request(command: ClientCommand, timeoutMs = 60_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      try {
        const id = this.send(command);
        const timer = window.setTimeout(() => {
          this.pending.delete(id);
          reject(new Error("Request timed out."));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
      } catch (error) { reject(error); }
    });
  }

  private rejectPending(): void {
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error("Agent bridge disconnected."));
    }
    this.pending.clear();
  }

  respond(response: ExtensionUIResponse): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error("Agent bridge is offline.");
    this.socket.send(JSON.stringify(response));
  }

  dispose(): void {
    this.disposed = true;
    this.rejectPending();
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.closeSocket();
    this.listeners.clear();
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;

    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState <= WebSocket.OPEN) socket.close();
  }

  private emitError(message: string): void {
    this.listeners.forEach(listener => listener({ kind: "error", payload: { message } }));
  }
}

export function asResponse(message: BridgeMessage): RpcResponse | undefined {
  return message.kind === "response" ? message.payload : undefined;
}

export function asEvent(message: BridgeMessage): RpcEvent | undefined {
  return message.kind === "event" ? message.payload : undefined;
}

export function messageText(message: RpcMessage): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map(item => typeof item === "object" && item && "text" in item ? String(item.text) : "")
    .join("");
}

export const imageFormats = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function isLocalImage(value: unknown): value is ImageContent {
  if (!value || typeof value !== "object") return false;
  const image = value as Partial<ImageContent>;
  return image.type === "image" && typeof image.mimeType === "string" && imageFormats.includes(image.mimeType)
    && typeof image.data === "string" && image.data.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data);
}

export type DisplayMessage = {
  id: string;
  role: "user" | "assistant" | "tool" | "thinking";
  text: string;
  images?: ImageContent[];
  sources?: KnowledgeSource[];
  dialogueHandoffRef?: string;
  toolName?: string;
  done?: boolean;
  error?: boolean;
  status?: string;
};

export function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(item => {
    if (typeof item === "string") return item;
    if (typeof item === "object" && item && "text" in item) return String(item.text);
    return "";
  }).filter(Boolean).join("\n");
  if (typeof value === "object" && value) {
    if ("content" in value) return resultText(value.content);
    return JSON.stringify(value, null, 2);
  }
  return "";
}

function assistantResult(message: RpcMessage, fallback = ""): Pick<DisplayMessage, "text" | "done" | "error" | "status"> {
  const text = messageText(message) || fallback;
  const failed = message.stopReason === "error" || message.stopReason === "aborted" || Boolean(message.errorMessage);
  const status = failed
    ? `${message.stopReason === "aborted" ? "回复已停止" : "回复失败"}${message.errorMessage ? `：${message.errorMessage}` : "。可修改输入后重新发送。"}`
    : message.stopReason === "length" ? "回复达到输出限制，可能不完整。"
    : !text ? message.stopReason === "toolUse" ? "模型请求了工具调用。" : "模型未返回文本。" : undefined;
  return { text, done: true, error: failed, status };
}

export function historyMessages(messages: RpcMessage[], grounded = false): DisplayMessage[] {
  let sources: KnowledgeSource[] | undefined;
  return messages.flatMap((message, index) => {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") return [];
    const text = messageText(message);
    const images = message.role === "user" && Array.isArray(message.content) ? message.content.filter(isLocalImage) : [];
    const question = grounded && message.role === "user" ? decodeKnowledgeQuestion(text) : undefined;
    if (message.role === "user") sources = question?.sources;
    return [{
      id: `history-${index}`,
      role: message.role === "toolResult" ? "tool" : message.role,
      text: question?.question ?? (text || resultText(message.content) || (images.length ? "[" + images.length + " 张图片]" : "")),
      ...(images.length ? { images } : {}),
      done: true,
      error: message.isError,
      toolName: message.toolName,
      dialogueHandoffRef: message.dialogueHandoffRef,
      ...(message.role === "assistant" ? { ...assistantResult(message), sources } : {}),
    } satisfies DisplayMessage];
  });
}

export function startAssistantMessage(previous: DisplayMessage[], message: RpcMessage, sources?: KnowledgeSource[]): DisplayMessage[] {
  if (message.role !== "assistant") return previous;
  // The start event can already contain text that RPC will send again as deltas.
  return [...previous, { id: `assistant-${Date.now()}`, role: "assistant", text: "", ...(sources ? { sources } : {}) }];
}

export function finishMessage(previous: DisplayMessage[], message: RpcMessage): DisplayMessage[] {
  if (message.role !== "assistant") return previous;
  const reverseIndex = [...previous].reverse().findIndex(item => item.role === "assistant" && !item.done);
  const index = reverseIndex < 0 ? -1 : previous.length - 1 - reverseIndex;
  const finished = previous.map((item, itemIndex) => itemIndex === index
    ? { ...item, ...assistantResult(message, item.text) }
    : item.role === "thinking" && !item.done ? { ...item, done: true } : item);
  if (index < 0) finished.push({ id: `assistant-end-${Date.now()}`, role: "assistant", ...assistantResult(message) });
  return finished;
}

export function settleMessages(previous: DisplayMessage[], reason = "回复中断，未收到完整结果。可重新发送。"): DisplayMessage[] {
  return previous.map(item => item.done || item.role === "user" ? item : {
    ...item, done: true,
    ...(item.role !== "thinking" ? { error: true, status: reason } : {}),
  });
}

export function thinkingUnavailableReason(model: ModelInfo | undefined, levels: ThinkingLevel[]): string {
  if (!model) return "请先选择模型。";
  if (model.reasoning === false) return "当前模型配置未启用思考能力；模型可能不支持，或「支持思考」未开启。";
  if (levels.length === 0) return "尚未获取到可用思考级别。";
  if (levels.every(level => level === "off")) return "当前模型仅允许 off，无法调整思考深度。";
  return "";
}

export async function setThinkingLevelVerified(bridge: Pick<AgentBridge, "request">, level: ThinkingLevel): Promise<{ state: RpcState; levels: ThinkingLevel[]; error: string }> {
  await bridge.request({ type: "set_thinking_level", level });
  const state = await bridge.request({ type: "get_state" }) as RpcState;
  const { levels } = await bridge.request({ type: "get_available_thinking_levels" }) as { levels: ThinkingLevel[] };
  return { state, levels, error: state.thinkingLevel === level ? "" : `思考级别未应用：请求 ${level}，实际为 ${state.thinkingLevel}。${thinkingUnavailableReason(state.model, levels)}` };
}

export type { RpcEvent, RpcMessage, RpcState };

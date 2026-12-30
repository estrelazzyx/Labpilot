import type { PrivateDraft } from "./private-draft-wire";
import type { DesktopCommand, DesktopLocations } from "./desktop-wire";
import type { AccountCommand } from "../ProviderAccounts";
import type { TerminalCommand } from "../TerminalPanel";
import type { KnowledgeLibrary } from "./knowledge-wire";
import type { TeamCommand } from "./team-wire";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ExtensionUIResponse =
  | { id: string; type: "extension_ui_response"; confirmed: boolean }
  | { id: string; type: "extension_ui_response"; value: string }
  | { id: string; type: "extension_ui_response"; cancelled: true };

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export type RpcCommand =
  | (DesktopCommand & { id: string })
  | (TeamCommand & { id: string })
  | (AccountCommand & { id: string })
  | (TerminalCommand & { id: string })
  | { id: string; type: "new_session" }
  | { id: string; type: "get_state" }
  | { id: string; type: "get_messages" }
  | { id: string; type: "get_available_models" }
  | { id: string; type: "get_available_thinking_levels" }
  | { id: string; type: "prompt"; message: string; submission?: string; images?: ImageContent[]; streamingBehavior?: "steer" | "followUp" }
  | { id: string; type: "desktop_submission"; submission: string }
  | { id: string; type: "desktop_draft_get"; key: string[]; privateDraft?: true }
  | { id: string; type: "desktop_draft_put"; key: string[]; text: string; privateDraft?: PrivateDraft }
  | { id: string; type: "steer"; message: string; images?: ImageContent[] }
  | { id: string; type: "follow_up"; message: string; images?: ImageContent[] }
  | { id: string; type: "abort"; sessionId?: string }
  | { id: string; type: "set_model"; provider: string; modelId: string }
  | { id: string; type: "set_thinking_level"; level: ThinkingLevel }
  | { id: string; type: "switch_session"; sessionPath: string }
  | { id: string; type: "set_session_name"; name: string }
  | { id: string; type: "list_sessions" }
  | { id: string; type: "set_project"; path: string }
  | { id: string; type: "add_project"; path: string }
  | { id: string; type: "browse_directories"; path?: string }
  | { id: string; type: "begin_project_import"; name: string }
  | { id: string; type: "import_project_file"; importId: string; path: string; content: string }
  | { id: string; type: "finish_project_import"; importId: string }
  | { id: string; type: "cancel_project_import"; importId: string }
  | { id: string; type: "create_project"; path: string }
  | { id: string; type: "set_permission"; mode: PermissionMode }
  | { id: string; type: "get_model_settings" }
  | { id: string; type: "knowledge_list" }
  | { id: string; type: "knowledge_create"; name: string }
  | { id: string; type: "knowledge_open"; libraryId: string | null }
  | { id: string; type: "knowledge_documents"; libraryId: string }
  | { id: string; type: "knowledge_import"; libraryId: string; name: string; content: string }
  | { id: string; type: "knowledge_search"; libraryId: string; query: string }
  | { id: string; type: "knowledge_ask"; libraryId: string; question: string }
  | { id: string; type: "get_usage_stats" }
  | { id: string; type: "get_commands" }
  | { id: string; type: "save_model_provider"; provider: ModelProviderDraft; createOnly?: boolean }
  | { id: string; type: "delete_model_provider"; providerId: string };

export type ClientCommand = RpcCommand extends infer Command
  ? Command extends { id: string }
    ? Omit<Command, "id">
    : never
  : never;

export type PermissionMode = "read-only" | "confirm" | "full";
export type ProviderApi = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
export type CredentialStatus = "stored" | "oauth" | "models.json" | "missing";

export interface ModelDraft {
  id: string;
  name: string;
  reasoning: boolean;
  imageInput: boolean;
  contextWindow: number;
  maxTokens: number;
}

export interface ModelProviderDraft {
  id: string;
  name: string;
  baseUrl: string;
  api: ProviderApi;
  authHeader: boolean;
  apiKey?: string;
  environmentVariable?: string;
  models: ModelDraft[];
}

export interface ModelProviderSettings extends Omit<ModelProviderDraft, "apiKey" | "environmentVariable"> {
  credential: CredentialStatus;
}

export interface ModelSettings {
  configPath: string;
  providers: ModelProviderSettings[];
}

export interface UsageStats {
  totals: { sessions: number; messages: number; tokens: number; costUsd: number };
  longestChatMinutes: number;
  peakDayTokens: number;
  currentStreakDays: number;
  longestStreakDays: number;
  models: Array<{ key: string; tokens: number; messages: number }>;
  days: Array<{ day: string; tokens: number; messages: number; byModel: Record<string, number> }>;
}

export interface BridgeCommand {
  name: string;
  description: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: { path: string; source: string; scope: "user" | "project" | "temporary"; origin: "package" | "top-level"; baseDir?: string };
}

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
}

export interface RpcState {
  sessionId: string;
  sessionFile?: string;
  sessionName?: string;
  model?: ModelInfo;
  thinkingLevel: ThinkingLevel;
  isStreaming: boolean;
  isCompacting?: boolean;
  messageCount: number;
  pendingMessageCount?: number;
}

export interface RpcMessage {
  dialogueHandoffRef?: string;
  role: "user" | "assistant" | "toolResult" | "system";
  content: unknown;
  timestamp?: number;
  stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted";
  errorMessage?: string;
  isError?: boolean;
  toolName?: string;
}

export interface SessionSummary {
  path: string;
  name: string;
  modified: number;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  entries: Array<{ name: string; path: string }>;
  roots?: Array<{ name: string; path: string }>;
}

export interface BridgeReady extends DesktopLocations {
  project: string;
  projects: string[];
  permission: PermissionMode;
  library?: KnowledgeLibrary | null;
  interrupted?: boolean;
}

export interface ExtensionUIRequest {
  type: "extension_ui_request";
  id: string;
  method: "select" | "confirm" | "input" | "editor" | "notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text";
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  text?: string;
  notifyType?: "info" | "warning" | "error";
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
}

export interface RpcResponse {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface RpcEvent {
  type: string;
  [key: string]: unknown;
}

export type BridgeMessage =
  | { kind: "response"; payload: RpcResponse }
  | { kind: "event"; payload: RpcEvent }
  | { kind: "ready"; payload: BridgeReady }
  | { kind: "disconnected"; payload: { message: string } }
  | { kind: "error"; payload: { message: string } };

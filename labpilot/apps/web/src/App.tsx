import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  Activity,
  ArrowUp,
  Bot,
  Compass,
  MessageSquare,
  Users,
  Check,
  ChevronDown,
  ChevronRight,
  Files,
  ListChecks,
  BookOpen,
  CircleStop,
  Folder,
  GitBranch,
  Menu,
  PanelLeft,
  Ellipsis,
  SunMoon,
  Paperclip,
  Plus,
  Search,
  Send,
  Settings2,
  Shield,
  Sparkles,
  SquareTerminal,
  X,
} from "lucide-react";
import { AgentBridge, asEvent, asResponse, resultText, historyMessages, messageText, startAssistantMessage, finishMessage, settleMessages, thinkingUnavailableReason, setThinkingLevelVerified, type DisplayMessage } from "./agent/client";
import type {
  BridgeCommand,
  BridgeReady,
  ExtensionUIRequest,
  ImageContent,
  ModelInfo,
  ModelProviderDraft,
  ModelSettings,
  PermissionMode,
  RpcEvent,
  RpcMessage,
  RpcState,
  SessionSummary,
  ThinkingLevel,
  UsageStats,
} from "./agent/types";
import type { AccountCommand, AccountEvent, AccountResult } from "./ProviderAccounts";
import { ProjectPicker } from "./ProjectPicker";
import { SettingsWorkspace } from "./SettingsWorkspace";
import { OfflineResearchExample } from "./OfflineResearchExample";
import { FirstModelSetup } from "./FirstModelSetup";
import { useAppearance } from "./agent/appearance";
import { ConnectionPanel } from "./ConnectionPanel";
import { TerminalPanel } from "./TerminalPanel";
import { KnowledgePanel, KnowledgeSources } from "./KnowledgePanel";
import { CommandPalette, DEFAULT_APP_KEYBINDINGS, DesktopProjects, type PaletteAction } from "./DesktopNavigation";
import { DesktopGit } from "./DesktopGit";
import { RunCenter } from "./RunCenter";
import { ProjectWork } from "./ProjectWork";
import { desktopSpace } from "./agent/desktop-wire";
import { useCommandPicker } from "./CommandPicker";
import { MaterialResearch } from "./MaterialResearch";
import { DialogueReply } from "./DialogueReply";
import { DialogueHandoff, type HandoffSource } from "./DialogueHandoff";
import { ChatImages, DraftAction, imageTypes, useDraftImages } from "./DraftImages";
import { useDesktopDraft } from "./agent/desktop-draft";
import type { PrivateDraftCache } from "./agent/use-private-draft";
import type { DesktopGroup, DesktopLocations, DesktopSpace, DesktopView, DialogueHandoffResult, DeliverableDetail } from "./agent/desktop-wire";
import { TeamWorkspace, type TeamDraftCache } from "./TeamWorkspace";
import { decodeKnowledgeQuestion, stripUnknownCitations, type KnowledgeLibrary, type KnowledgeSource } from "./agent/knowledge-wire";
import { RecentConversations, ResearchLandscape, ResearchStarters } from "./ResearchStart";
import "./styles.css";
import "./workspace-layout.css";
import "./desktop-workspace.css";
import "./workbench-theme.css";
import "./team-workbench.css";
import "./desktop-shell.css";
import "./workbench-surfaces.css";
import "./team-navigation.css";
import "./mac-workbench.css";
import { useDialogueFind } from "./DialogueFind";

const desktopTools = [["context", "上下文"], ["knowledge", "知识库"], ["git", "Git 改动"]] as const;
const webTools = [["terminal", "终端"], ["connection", "连接"], ["context", "上下文"], ["knowledge", "知识库"]] as const;
type InspectorTab = (typeof desktopTools | typeof webTools)[number][0];

type DialogueDraft = {
  input: string;
  images: ImageContent[];
  position?: { selection: [number, number, HTMLTextAreaElement["selectionDirection"]]; top: number; atEnd: boolean };
};

const starterPrompts = [
  ["了解项目", "梳理这个项目的结构，说明核心模块与运行方式。"],
  ["实现功能", "帮我实现一个新功能，先讨论方案再开始修改。"],
  ["审查代码", "审查当前项目的代码，找出值得改进的问题。"],
  ["排查问题", "帮我定位并修复问题，先检查相关代码和错误信息。"],
] as const;

const permissionLabels: Record<PermissionMode, string> = {
  "read-only": "只读",
  confirm: "操作前确认",
  full: "完全访问",
};

export default function App() {
  const desktop = Boolean(window.labpilotDesktop);
  const appearance = useAppearance();
  const [desktopGroups, setDesktopGroups] = useState<DesktopGroup[]>([]);
  const [palette, setPalette] = useState<false | "all" | "conversation">(false);
  const [desktopRoute, setDesktopRoute] = useState<DesktopView>();
  const [desktopRouteEpoch, setDesktopRouteEpoch] = useState(0);
  const [navigating, setNavigating] = useState(false);
  const desktopDialogue = useRef<DesktopView | undefined>(undefined);
  const teamLocation = useRef<DesktopView | undefined>(undefined);
  const [teamMounted, setTeamMounted] = useState(false);
  const teamDrafts = useRef<TeamDraftCache>(new Map());
  const privateDrafts = useRef<PrivateDraftCache>(new Map());
  const expandedTeamMessages = useRef(new Set<string>());
  const dialogueDraftKey = useRef("");
  const blankSession = useRef<string | undefined>(undefined);
  const [draftScope, setDraftScope] = useState("");
  const dialogueDrafts = useRef(new Map<string, DialogueDraft>());
  const desktopReady = useRef(false);
  const navigationLock = useRef<"local" | "cross-project" | null>(null);
  const focusNewDraft = useRef(false);
  const paletteTrigger = useRef<HTMLButtonElement>(null);
  const paletteReturn = useRef<HTMLElement | null>(null);
  const runTrigger = useRef<HTMLButtonElement>(null);
  const [reportOpenRequest, setReportOpenRequest] = useState(0);
  const [projectWorkOpen, setProjectWorkOpen] = useState(false);
  const [externalReport, setExternalReport] = useState<{ project: string; chatId: string; id: string }>();
  const projectWorkTrigger = useRef<HTMLButtonElement>(null);
  const [teamReportTarget, setTeamReportTarget] = useState<HTMLDivElement | null>(null);
  const [teamNavigation, setTeamNavigation] = useState<HTMLDivElement | null>(null);
  const [teamHeading, setTeamHeading] = useState<HTMLDivElement | null>(null);
  const [teamFocusRequest, setTeamFocusRequest] = useState(0);
  const focusTeamChat = useCallback(() => {
    if (window.matchMedia("(max-width: 850px)").matches) setSidebarOpen(false);
    setTeamFocusRequest(request => request + 1);
  }, []);
  useLayoutEffect(() => {
    if (teamFocusRequest) teamHeading?.querySelector<HTMLElement>(".team-chat-heading")?.focus({ preventScroll: true });
  }, [teamFocusRequest, teamHeading]);
  const bridge = useMemo(() => new AgentBridge(), []);
  const knowledgeRequest = useCallback((command: Parameters<AgentBridge["request"]>[0]) => bridge.request(command), [bridge]);
  const providerAccounts = useMemo(() => ({
    sendCommand: async (command: AccountCommand) => await bridge.request(command) as AccountResult,
    subscribe: (listener: (event: AccountEvent) => void) => bridge.subscribe(message => {
      if (message.kind === "event" && message.payload.type.startsWith("provider_account_")) listener(message.payload as unknown as AccountEvent);
    }),
  }), [bridge]);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [materialOpen, setMaterialOpen] = useState(false);
  const materialTrigger = useRef<HTMLButtonElement>(null);
  const [handoffSource, setHandoffSource] = useState<HandoffSource>();
  const [workflowReceipts, setWorkflowReceipts] = useState(() => new Map<string, DialogueHandoffResult>());
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageContent[]>([]);
  const currentDraft = useRef({ input, images });
  currentDraft.current = { input, images };
  const draft = useDesktopDraft(draftScope, connected, knowledgeRequest, setInput);
  const draftWriter = useRef(draft.change);
  draftWriter.current = draft.change;
  const pendingPrompt = useRef<{ id: string; text: string; key: string; images: ImageContent[] } | undefined>(undefined);
  const [state, setState] = useState<RpcState | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [showFirstModel, setShowFirstModel] = useState(false);
  const [showOfflineExample, setShowOfflineExample] = useState(false);
  const offlineExampleTrigger = useRef<HTMLButtonElement>(null);
  const firstModelTrigger = useRef<HTMLButtonElement>(null);
  const thinkingPending = useRef(false);
  const [thinkingBusy, setThinkingBusy] = useState(false);
  const [thinkingFeedback, setThinkingFeedback] = useState("");
  const [levels, setLevels] = useState<ThinkingLevel[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [project, setProject] = useState("");
  const [library, setLibrary] = useState<KnowledgeLibrary | null>(null);
  const scope = useRef({ project: "", library: null as KnowledgeLibrary | null });
  const activeSources = useRef<KnowledgeSource[] | undefined>(undefined);
  const [projects, setProjects] = useState<string[]>([]);
  const [permission, setPermission] = useState<PermissionMode>("read-only");
  const [showModels, setShowModels] = useState(false);
  const [showLevels, setShowLevels] = useState(false);
  const [showPermissions, setShowPermissions] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [terminalCollapsed, setTerminalCollapsed] = useState(false);
  const terminalTrigger = useRef<HTMLButtonElement>(null);
  const toolsMenu = useRef<HTMLDetailsElement>(null);
  const [showRunCenter, setShowRunCenter] = useState(false);
  const [workflowTarget, setWorkflowTarget] = useState<{ project: string; teamId: string; chatId: string; turn: string }>();
  const [showTeams, setShowTeams] = useState(() => new URLSearchParams(window.location.search).get("workspace") === "team");
  const teamRequest = useCallback((command: Parameters<AgentBridge["request"]>[0], timeout?: number) => bridge.request(command, timeout), [bridge]);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("terminal");
  const inspectorReturn = useRef<HTMLElement | null>(null);
  const inspectorTabs = useRef<HTMLDivElement>(null);
  const tools = desktop ? desktopTools : webTools;
  const [inspectorPicker, setInspectorPicker] = useState<"model" | "permission" | null>(null);
  const [sending, setSending] = useState(false);
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const connectionVersion = useRef(0);
  const composerOptionsRef = useRef<HTMLDivElement>(null);
  const inspectorControlsRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [showSettings, setShowSettings] = useState(false);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const [settingsEntry, setSettingsEntry] = useState<"accounts" | "models" | "appearance">("models");
  const [returnToTeam, setReturnToTeam] = useState(false);
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(null);
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null);
  const [bridgeCommands, setBridgeCommands] = useState<BridgeCommand[]>([]);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 850);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const [compactSidebar, setCompactSidebar] = useState(() => window.innerWidth <= 850);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 850px)");
    const sync = () => {
      // Avoid a transient open drawer that makes the active conversation inert.
      if (query.matches) setSidebarOpen(false);
      setCompactSidebar(query.matches);
    };
    query.addEventListener("change", sync);
    sync();
    return () => query.removeEventListener("change", sync);
  }, []);
  const sidebarDrawer = desktop && compactSidebar && sidebarOpen;
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const imageScope = JSON.stringify([connectionEpoch, project, desktop ? draftScope : state?.sessionId,
    library?.id, navigating, showTeams, connected]);
  const attachments = useDraftImages(imageScope, !!library || navigating || sending || showTeams, images,
    batch => setImages(current => [...current, ...batch]));
  const [notice, setNotice] = useState("");
  const [extensionRequests, setExtensionRequests] = useState<ExtensionUIRequest[]>([]);
  const extensionRequest = extensionRequests[0] ?? null;
  const [extensionValue, setExtensionValue] = useState("");
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const chatScroll = useRef<HTMLElement>(null);
  const followsLatest = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const editInput = (text: string) => {
    if (desktop && navigationLock.current) return;
    currentDraft.current = { ...currentDraft.current, input: text };
    setInput(text);
    // First-reply registration can advance the key before React commits the new draft scope.
    draftWriter.current(text, dialogueDraftKey.current);
  };

  useEffect(() => { setExtensionValue(extensionRequest?.prefill ?? ""); }, [extensionRequest?.id]);

  const sendCommand = (command: Parameters<AgentBridge["send"]>[0]) => {
    try {
      setError("");
      if (["new_session", "switch_session", "set_project"].includes(command.type)) { setExtensionRequests([]); setNotice(""); }
      return bridge.send(command);
    } catch (cause) {
      setError((cause as Error).message);
      return undefined;
    }
  };

  const refreshDesktop = useCallback(() => {
    if (!desktop || navigationLock.current === "cross-project") return;
    void bridge.request({ type: "desktop_index" }).then(result => setDesktopGroups(result as DesktopGroup[])).catch(() => {});
  }, [bridge, desktop]);

  const bindSessionDraft = useCallback((project: string, session: string) => {
    blankSession.current = undefined;
    const key = JSON.stringify(["dialogue", project, session]);
    const previous = dialogueDraftKey.current;
    if (previous === key) return;
    dialogueDrafts.current.delete(previous);
    if (currentDraft.current.input && !pendingPrompt.current) {
      draftWriter.current(currentDraft.current.input, key);
      draftWriter.current("", previous);
    }
    dialogueDraftKey.current = key;
    setDraftScope(key);
  }, []);

  const visitDesktop = useCallback((view: DesktopView) => {
    if (view.kind === "team") teamLocation.current = view;
    if (!desktopReady.current) return;
    void bridge.request({ type: "desktop_visit", view }).then(() => {
      if (view.kind === "session" && scope.current.project === view.project && !scope.current.library) {
        bindSessionDraft(view.project, view.session);
        desktopDialogue.current = view;
      }
      refreshDesktop();
    }).catch(() => { /* A new ordinary session may not yet be on disk. */ });
  }, [bridge, bindSessionDraft, refreshDesktop]);

  const applyDesktopLocations = (locations: DesktopLocations, projectPath: string, nextLibrary: KnowledgeLibrary | null, ready: boolean) => {
    const team = locations.desktopTeam;
    if (JSON.stringify(teamLocation.current) !== JSON.stringify(team)) {
      teamLocation.current = team;
      setDesktopRoute(team);
      setDesktopRouteEpoch(value => value + 1);
    }
    const teamActive = desktopSpace(locations.desktopView) === "team";
    if (teamActive) setTeamMounted(true);
    setShowTeams(teamActive);
    if (ready) {
      const view = locations.desktopDialogue;
      blankSession.current = undefined;
      const key = JSON.stringify(["dialogue", projectPath, nextLibrary ? "library/" + nextLibrary.id : view?.kind === "session" ? view.session : ""]);
      if (dialogueDraftKey.current !== key) {
        if (dialogueDraftKey.current && (currentDraft.current.input || currentDraft.current.images.length)) {
          dialogueDrafts.current.delete(dialogueDraftKey.current);
          const saved: DialogueDraft = { ...currentDraft.current };
          const field = inputRef.current;
          if (field && field.value === saved.input) {
            // The dialogue can be hidden behind the team view when switching projects.
            const { top, atEnd } = draftViewport.current;
            saved.position = {
              selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
              top: field.clientHeight ? field.scrollTop : top,
              atEnd: field.selectionStart === field.value.length && (field.clientHeight
                ? field.scrollTop >= field.scrollHeight - field.clientHeight - 2 : atEnd),
            };
          }
          dialogueDrafts.current.set(dialogueDraftKey.current, saved);
          if (dialogueDrafts.current.size > 16) dialogueDrafts.current.delete(dialogueDrafts.current.keys().next().value!);
        } else dialogueDrafts.current.delete(dialogueDraftKey.current);
        dialogueDraftKey.current = key;
        setDraftScope(key);
        const saved = dialogueDrafts.current.get(key);
        setInput(saved?.input ?? "");
        setImages(saved?.images ?? []);
        setMessages([]);
        followsLatest.current = true;
        setShowLatest(false);
      }
      desktopDialogue.current = view;
    }
    setNavigating(false);
    navigationLock.current = null;
  };

  const refreshSession = () => {
    sendCommand({ type: "get_state" });
    sendCommand({ type: "get_messages" });
    sendCommand({ type: "get_available_models" });
    sendCommand({ type: "get_available_thinking_levels" });
    sendCommand({ type: "list_sessions" });
    sendCommand({ type: "get_commands" });
  };

  const acceptPrompt = (submitted: NonNullable<typeof pendingPrompt.current>) => {
    if (pendingPrompt.current?.id !== submitted.id) return;
    pendingPrompt.current = undefined;
    if (dialogueDraftKey.current === submitted.key && currentDraft.current.input === submitted.text &&
      currentDraft.current.images === submitted.images) {
      currentDraft.current = { input: "", images: [] };
      setInput("");
      setImages([]);
      draftWriter.current("", submitted.key);
    }
  };

  useEffect(() => {
    const unsubscribe = bridge.subscribe(message => {
      if (message.kind === "ready") {
        const ready = message.payload as BridgeReady;
        setConnected(true);
        setReconnecting(false);
        setNotice(ready.interrupted ? "上次回复未确认完成。已保存的内容仍可查看。" : "");
        setExtensionRequests([]);
        setError("");
        const nextLibrary = ready.library ?? null;
        if (scope.current.project !== ready.project || scope.current.library?.id !== nextLibrary?.id) {
          setModelsLoaded(false);
          connectionVersion.current++;
          setSending(false);
          setThinkingBusy(false);
          if (!desktop) setInput("");
          setMessages([]);
          setSessions([]);
          if (!desktop) setImages([]);
          setState(null);
          activeSources.current = undefined;
        }
        scope.current = { project: ready.project, library: nextLibrary };
        setLibrary(nextLibrary);
        setProject(ready.project);
        setProjects(ready.projects);
        setPermission(ready.permission);
        if (desktop) {
          desktopReady.current = true;
          applyDesktopLocations(ready, ready.project, nextLibrary, true);
          refreshDesktop();
        }
        refreshSession();
        const submitted = pendingPrompt.current;
        if (submitted) {
          void bridge.request({ type: "desktop_submission", submission: submitted.id }).then(result => {
            if (result && (result as { pending?: boolean }).pending) return;
            if (result && (result as { success?: boolean }).success) acceptPrompt(submitted);
            else if (pendingPrompt.current?.id === submitted.id) {
              pendingPrompt.current = undefined;
              setNotice(ready.interrupted ? "上次回复已中断，草稿仍在。" : "未能确认上一条消息，草稿仍在。");
            }
          }).catch(() => {});
        }
        return;
      }
      if (message.kind === "disconnected") {
        desktopReady.current = false;
        navigationLock.current = null;
        setNavigating(false);
        setConnected(false);
        setReconnecting(true);
        setExtensionRequests([]);
        if (!desktop) {
          setMessages(previous => settleMessages(previous, "连接中断，无法确认回复结果。"));
          setState(previous => previous ? { ...previous, isStreaming: false } : previous);
        }
        return;
      }
      if (message.kind === "error") {
        if (desktop && desktopReady.current) {
          setError(message.payload.message);
          return;
        }
        desktopReady.current = false;
        navigationLock.current = null;
        setNavigating(false);
        setConnected(false);
        setNotice("");
        setExtensionRequests([]);
        setMessages(previous => settleMessages(previous, "连接中断，无法确认回复结果。"));
        setState(previous => previous ? { ...previous, isStreaming: false } : previous);
        setError(message.payload.message);
        return;
      }

      const response = asResponse(message);
      if (response) {
        if (desktop && (response.command.startsWith("team_") || response.command.startsWith("desktop_draft_") || response.command.startsWith("desktop_handoff_") || response.command.startsWith("desktop_material_") ||
          ["desktop_run_index", "desktop_visit", "desktop_submission"].includes(response.command))) return;
        if (!response.success) {
          setError(response.error ?? `${response.command} failed.`);
          if (["save_model_provider", "delete_model_provider"].includes(response.command)) setSettingsBusy(false);
          return;
        }
        if (response.command === "get_state") {
          const next = response.data as RpcState;
          setState(next);
          const view = desktopDialogue.current;
          if (desktop && !scope.current.library && (view?.kind === "project" || view?.kind === "draft")) {
            blankSession.current = next.sessionFile?.split("/").at(-1);
          }
          if (desktop && !scope.current.library && !next.isStreaming && next.messageCount > 0 && next.sessionFile &&
            (desktopDialogue.current?.kind !== "session" || desktopDialogue.current.session !== next.sessionFile.split("/").at(-1))) {
            visitDesktop({ kind: "session", project: scope.current.project, session: next.sessionFile.split("/").at(-1)! });
          }
        }
        if (response.command === "get_messages") {
          const data = response.data as { messages: RpcMessage[]; live?: { text: string; truncated: boolean };
            interrupted?: { text?: string; truncated?: boolean } };
          const history = historyMessages(data.messages ?? [], Boolean(scope.current.library));
          const recovered = data.interrupted?.text;
          if (recovered && !history.some(message => message.role === "assistant" && message.text.startsWith(recovered))) {
            history.push({ id: "recovered-reply", role: "assistant", text: recovered, done: true, error: true,
              status: data.interrupted?.truncated ? "回复已中断，仅保留开头。" : "回复已中断。这是中断前保存的部分。" });
          }
          if (data.live) history.push({ id: "live-reply", role: "assistant", text: data.live.text,
            status: data.live.truncated ? "部分已输出内容将在回复完成后显示。" : undefined });
          setMessages(history);
        }
        if (response.command === "get_available_models") {
          const available = (response.data as { models: ModelInfo[] }).models ?? [];
          setModels(available);
          setModelsLoaded(true);
          if (desktop && available.length === 0) {
            try { bridge.send({ type: "get_model_settings" }); } catch { /* Reconnect refreshes the model list. */ }
          }
        }
        if (response.command === "get_available_thinking_levels") {
          setLevels((response.data as { levels: ThinkingLevel[] }).levels ?? []);
        }
        if (["get_model_settings", "save_model_provider", "delete_model_provider"].includes(response.command)) {
          setModelSettings(response.data as ModelSettings);
          setSettingsBusy(false);
        }
        if (response.command === "get_usage_stats") {
          setUsageStats(response.data as UsageStats);
        }
        if (response.command === "get_commands") {
          setBridgeCommands((response.data as { commands: BridgeCommand[] }).commands ?? []);
        }
        if (response.command === "list_sessions") {
          setSessions((response.data as { sessions: SessionSummary[] }).sessions ?? []);
        }
        if (["add_project", "create_project", "finish_project_import"].includes(response.command)) {
          const data = response.data as { project: string; projects: string[] };
          setProjects(data.projects);
          setProject(data.project);
          setMessages([]);
          sendCommand({ type: "set_project", path: data.project });
        }
        if (["new_session", "switch_session", "set_model"].includes(response.command)) {
          refreshSession();
        }
        if (response.command === "set_permission") {
          setPermission((response.data as { mode: PermissionMode }).mode);
        }
        return;
      }

      const event = asEvent(message);
      if (desktop && event?.type === "ordinary_submission") {
        const submitted = pendingPrompt.current;
        if (submitted && submitted.id === event.submission) {
          if (event.success) acceptPrompt(submitted);
          else {
            pendingPrompt.current = undefined;
            setError(String(event.error ?? "发送失败，草稿仍在。"));
          }
        }
        return;
      }
      if (desktop && event?.type === "desktop_view") {
        // A visit from the previous project may still be in flight. A project switch
        // starts a new RPC process and only its ready event can complete navigation.
        if (navigationLock.current === "cross-project") return;
        applyDesktopLocations(event as DesktopLocations, scope.current.project, scope.current.library, false);
        return;
      }
      if (event) handleEvent(event);
    });
    bridge.connect();
    return () => {
      unsubscribe();
      bridge.dispose();
    };
  }, [bridge]);

  useEffect(() => {
    if (showSettings) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (toolsMenu.current && !toolsMenu.current.contains(target)) toolsMenu.current.open = false;
      if (!composerOptionsRef.current?.contains(target)) {
        setShowModels(false); setShowLevels(false); setShowPermissions(false);
      }
      if (!inspectorControlsRef.current?.contains(target)) setInspectorPicker(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowModels(false); setShowLevels(false); setShowPermissions(false); setInspectorPicker(null);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [showSettings]);

  useEffect(() => {
    if (!showTeams && followsLatest.current && chatScroll.current) {
      chatScroll.current.scrollTop = chatScroll.current.scrollHeight;
    }
  }, [messages, showTeams]);

  const handleEvent = (event: RpcEvent) => {
    if (event.type === "message_start") {
      const message = event.message as RpcMessage;
      if (message.role === "user" && scope.current.library) {
        activeSources.current = decodeKnowledgeQuestion(messageText(message))?.sources;
      }
      const sources = activeSources.current;
      setMessages(previous => startAssistantMessage(previous, message, sources));
      return;
    }
    if (event.type === "message_update") {
      const delta = event.assistantMessageEvent as { type?: string; delta?: string };
      if (delta.type === "text_delta") {
        setMessages(previous => {
          const reversedIndex = [...previous].reverse().findIndex(item => item.role === "assistant" && !item.done);
          const index = reversedIndex < 0 ? -1 : previous.length - 1 - reversedIndex;
          if (index < 0) return previous;
          return previous.map((item, itemIndex) => itemIndex === index ? { ...item, text: item.text + (delta.delta ?? "") } : item);
        });
      }
      if (delta.type === "thinking_delta") {
        setMessages(previous => {
          const last = previous.at(-1);
          if (last?.role === "thinking" && !last.done) {
            return [...previous.slice(0, -1), { ...last, text: last.text + (delta.delta ?? "") }];
          }
          return [...previous, { id: `thinking-${Date.now()}`, role: "thinking", text: delta.delta ?? "" }];
        });
      }
      return;
    }
    if (event.type === "message_end") {
      setMessages(previous => finishMessage(previous, event.message as RpcMessage));
      return;
    }
    if (event.type === "tool_execution_start") {
      setMessages(previous => [...previous, {
        id: String(event.toolCallId),
        role: "tool",
        toolName: String(event.toolName),
        text: resultText(event.args),
      }]);
      return;
    }
    if (event.type === "tool_execution_update" || event.type === "tool_execution_end") {
      setMessages(previous => previous.map(item => item.id === String(event.toolCallId) ? {
        ...item,
        text: resultText(event.result ?? event.partialResult) || item.text,
        done: event.type === "tool_execution_end",
        error: Boolean(event.isError),
      } : item));
      return;
    }
    if (event.type === "agent_start") {
      setState(previous => previous ? { ...previous, isStreaming: true } : previous);
      return;
    }
    if (event.type === "agent_end") {
      // A successful first reply has been filed. A project change or disconnect can
      // overtake the desktop_visit acknowledgement, so new edits need its key now.
      const reply = Array.isArray(event.messages) ? event.messages.at(-1) as RpcMessage : undefined;
      if (blankSession.current && reply?.role === "assistant" && (reply.stopReason === "stop" || reply.stopReason === "length")) {
        bindSessionDraft(scope.current.project, blankSession.current);
      }
      setMessages(previous => settleMessages(previous));
      setState(previous => previous ? { ...previous, isStreaming: false } : previous);
      sendCommand({ type: "get_state" });
      return;
    }
    if (event.type === "agent_settled") {
      sendCommand({ type: "get_state" });
      if (desktop && !scope.current.library) sendCommand({ type: "get_messages" });
      sendCommand({ type: "list_sessions" });
      return;
    }
    if (event.type === "extension_error") {
      setError(String(event.error ?? event.message ?? "扩展命令执行失败"));
      return;
    }
    if (event.type === "extension_ui_request") {
      const request = event as unknown as ExtensionUIRequest;
      if (request.method === "notify") {
        if (request.notifyType === "error") setError(request.message ?? "");
        else setNotice(request.message ?? "");
      } else if (request.method === "setStatus" && request.statusKey) {
        setStatuses(previous => ({ ...previous, [request.statusKey!]: request.statusText ?? "" }));
      } else if (request.method === "set_editor_text") {
        editInput(request.text ?? "");
      } else if (["confirm", "select", "input", "editor"].includes(request.method)) {
        setExtensionRequests(previous => previous.some(item => item.id === request.id) ? previous : [...previous, request]);
      }
    }
  };

  const sendPrompt = async () => {
    const text = input.trim();
    if ((!text && images.length === 0) || !connected || !canSendInput || sending || attachments.reading || pendingPrompt.current || (desktop && navigationLock.current) ||
      ((library || desktop) && state?.isStreaming) || (library && !text)) return;
    const original = input;
    const attachedImages = images;
    const version = connectionVersion.current;
    const messageId = `user-${Date.now()}`;
    setSending(true);
    setError("");
    setNotice("");
    followsLatest.current = true;
    setShowLatest(false);
    setMessages(previous => [...previous, { id: messageId, role: "user", text: text || `[${images.length} 张图片]`, images: attachedImages, done: true }]);
    const tracked = desktop && !library ? { id: crypto.randomUUID(), text: original, images: attachedImages, key: dialogueDraftKey.current } : undefined;
    if (tracked) pendingPrompt.current = tracked;
    else if (!desktop) { setInput(""); setImages([]); }
    try {
      if (library) {
        const result = await bridge.request({ type: "knowledge_ask", libraryId: library.id, question: text }) as { noMatches?: boolean } | undefined;
        if (result?.noMatches) {
          setMessages(previous => previous.filter(message => message.id !== messageId));
          setInput(current => current || original);
          setNotice("知识库中没有匹配资料。");
        } else if (desktop && currentDraft.current.input === original) {
          setInput("");
          setImages([]);
          draftWriter.current("");
        }
      } else {
        await bridge.request({ type: "prompt", message: text, images: attachedImages, submission: tracked?.id,
          ...(state?.isStreaming ? { streamingBehavior: "followUp" as const } : {}) });
        if (tracked) acceptPrompt(tracked);
      }
    } catch (cause) {
      if (version !== connectionVersion.current) return;
      setMessages(previous => previous.filter(message => message.id !== messageId));
      const reason = (cause as Error).message;
      if (tracked && reason !== "Agent bridge disconnected." && reason !== "Request timed out.") pendingPrompt.current = undefined;
      if (!desktop) {
        setInput(current => current ? `${original}\n${current}` : original);
        setImages(current => [...attachedImages, ...current]);
      }
      if (reason !== "Agent bridge disconnected.") setError(reason);
    } finally {
      if (version === connectionVersion.current) {
        setSending(false);
        try { bridge.send({ type: "get_state" }); } catch { /* The connection listener reports disconnects. */ }
      }
    }
  };

  const setThinking = async (level: ThinkingLevel) => {
    if (!connected || thinkingPending.current) return;
    const version = connectionVersion.current;
    thinkingPending.current = true;
    setThinkingBusy(true);
    setThinkingFeedback("");
    try {
      const result = await setThinkingLevelVerified(bridge, level);
      if (version !== connectionVersion.current) return;
      setState(result.state);
      setLevels(result.levels);
      setThinkingFeedback(result.error || `当前思考级别：${result.state.thinkingLevel}`);
    } catch (cause) {
      if (version === connectionVersion.current) setThinkingFeedback(`无法确认思考级别：${(cause as Error).message}`);
    } finally {
      thinkingPending.current = false;
      if (version === connectionVersion.current) setThinkingBusy(false);
    }
  };

  const newChat = () => {
    setMessages([]);
    sendCommand({ type: "new_session" });
  };

  const refreshSettings = () => {
    sendCommand({ type: "get_model_settings" });
    sendCommand({ type: "get_usage_stats" });
    sendCommand({ type: "get_commands" });
  };

  const showProviderSettings = (section: "accounts" | "models" | "appearance", fromTeam: boolean, trigger: HTMLElement) => {
    settingsTrigger.current = trigger;
    setSettingsEntry(section);
    setReturnToTeam(fromTeam);
    setShowSettings(true);
  };
  const openSettings = (event: MouseEvent<HTMLButtonElement>) => showProviderSettings("models", false, event.currentTarget);
  const closeTerminal = () => {
    setShowTerminal(false);
    setTerminalCollapsed(false);
    terminalTrigger.current?.focus({ preventScroll: true });
  };
  const openTool = (tab: "git" | "context") => {
    if (toolsMenu.current) toolsMenu.current.open = false;
    if (showInspector && inspectorTab === tab) closeInspector();
    else openInspector(tab, toolsMenu.current?.querySelector("summary"));
  };
  const toggleTeams = () => {
    setShowTeams(current => !current);
    setShowInspector(false);
    if (window.innerWidth <= 850) setSidebarOpen(false);
  };

  const saveProvider = (provider: ModelProviderDraft) => {
    setSettingsBusy(true);
    if (!sendCommand({ type: "save_model_provider", provider })) setSettingsBusy(false);
  };

  const configureFirstModel = async (provider: ModelProviderDraft) => {
    let saved = false;
    let unsubscribe: (() => void) | undefined;
    let timer: number | undefined;
    const reloaded = new Promise<void>((resolve, reject) => {
      unsubscribe = bridge.subscribe(message => {
        if (message.kind === "ready") resolve();
        if (message.kind === "disconnected") reject(new Error("本机服务连接已中断。"));
      });
      timer = window.setTimeout(() => reject(new Error("等待本机服务重新加载超时。")), 15_000);
    });
    try {
      await Promise.all([
        bridge.request({ type: "save_model_provider", provider, createOnly: true }, 15_000).then(() => { saved = true; }),
        reloaded,
      ]);
      const modelId = provider.models[0].id;
      const available = await bridge.request({ type: "get_available_models" }, 10_000) as { models: ModelInfo[] };
      if (!available.models.some(model => model.provider === provider.id && model.id === modelId)) {
        return { ready: false, saved, message: "配置已保存，模型尚不可用。请在完整模型设置中核对服务商凭据和接口协议。" };
      }
      await bridge.request({ type: "set_model", provider: provider.id, modelId }, 10_000);
      const current = await bridge.request({ type: "get_state" }, 10_000) as RpcState;
      if (current.model?.provider !== provider.id || current.model.id !== modelId) throw new Error("当前对话未切换到所选模型。");
      setNotice("模型已选中。发送第一条消息验证连接。");
      window.requestAnimationFrame(() => inputRef.current?.focus());
      return { ready: true };
    } catch (cause) {
      return { ready: false, saved, message: (saved ? "配置已保存，模型还未就绪。" : "保存未获确认。请在完整模型设置中核对。") +
        ((cause instanceof Error && cause.message === "本机服务连接已中断。") ? "本机服务连接已中断。" : "") };
    } finally {
      unsubscribe?.();
      window.clearTimeout(timer);
    }
  };

  const deleteProvider = (providerId: string) => {
    setSettingsBusy(true);
    sendCommand({ type: "delete_model_provider", providerId });
  };

  const thinkingReason = thinkingUnavailableReason(state?.model, levels);
  const hasConfiguredModel = models.some(model => model.provider === state?.model?.provider && model.id === state?.model?.id);
  const needsFirstModel = desktop && !library && modelsLoaded && models.length === 0;
  const hasSavedProvider = Boolean(modelSettings?.providers.length);
  const canSendInput = hasConfiguredModel || bridgeCommands.some(command => command.source === "extension" && input.trim().split(/\s/)[0] === `/${command.name}`);
  const visibleSessions = sessions.filter(session => session.name.toLowerCase().includes(search.toLowerCase()));
  const applySlashCommand = (command: BridgeCommand) => {
    editInput(`/${command.name} `);
    setShowSettings(false);
    inputRef.current?.focus();
  };
  const commandPicker = useCommandPicker(input, bridgeCommands, !library && !showTeams && !showSettings && !navigating, applySlashCommand);
  const openInspector = (tab: InspectorTab, trigger?: HTMLElement | null) => {
    inspectorReturn.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setShowRunCenter(false);
    setInspectorPicker(null);
    setInspectorTab(tab);
    setShowInspector(true);
  };
  const closeInspector = () => {
    setInspectorPicker(null);
    setShowInspector(false);
    if (!desktop) return;
    const trigger = inspectorReturn.current;
    requestAnimationFrame(() => {
      if (document.querySelector("dialog[open], [aria-modal=true]")) return;
      const visible = trigger?.isConnected && trigger.getClientRects().length && trigger !== document.body;
      (visible ? trigger : toolsMenu.current?.querySelector("summary"))?.focus({ preventScroll: true });
    });
  };
  useLayoutEffect(() => {
    if (desktop && showInspector) {
      inspectorTabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    }
  }, [desktop, showInspector, inspectorTab]);
  const connectEnvironment = (endpoint: string, token: string) => {
    connectionVersion.current++;
    setConnectionEpoch(connectionVersion.current);
    setThinkingFeedback(""); setThinkingBusy(false);
    setConnected(false); setState(null); setModels([]); setLevels([]); setMessages([]);
    scope.current = { project: "", library: null }; activeSources.current = undefined; setLibrary(null);
    setProject(""); setProjects([]); setSessions([]); setStatuses({}); setModelSettings(null);
    setUsageStats(null); setBridgeCommands([]); setExtensionRequests([]); setSettingsBusy(false);
    setPermission("read-only"); setSending(false); setImages([]); setInput(""); setError(""); setNotice("");
    setShowSettings(false); setShowModels(false); setShowLevels(false); setShowPermissions(false); setInspectorPicker(null);
    bridge.reconnect(endpoint, token);
  };

  // Wait for the dialog's own close() cleanup, which can restore the old WebKit
  // focus. A later animation frame could steal focus from the next interaction.
  const panelReturn = useRef<(() => HTMLElement | null) | null>(null);
  useEffect(() => {
    const target = panelReturn.current;
    if (!target) return;
    panelReturn.current = null;
    if (!document.querySelector("dialog:modal, [aria-modal=true]")) target()?.focus({ preventScroll: true });
  }, [palette, showRunCenter, projectWorkOpen, showOfflineExample, materialOpen]);

  const closePalette = useCallback(() => {
    panelReturn.current = () => {
      const previous = paletteReturn.current;
      return previous?.isConnected && previous.getClientRects().length ? previous : paletteTrigger.current;
    };
    setPalette(false);
  }, []);
  const openPalette = useCallback((category: "all" | "conversation" = "all", trigger?: HTMLElement) => {
    paletteReturn.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setPalette(category);
    refreshDesktop();
  }, [refreshDesktop]);
  useEffect(() => {
    if (!desktop) return;
    const keybinding = DEFAULT_APP_KEYBINDINGS.commandPalette;
    const listener = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== keybinding.key || event.metaKey === event.ctrlKey ||
        event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
      const modal = document.querySelector("dialog[open], [aria-modal=true]");
      if (modal && !modal.classList.contains("desktop-palette")) return;
      event.preventDefault();
      if (modal) closePalette();
      else openPalette();
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [closePalette, desktop, openPalette]);

  const selectDesktopSpace = async (space: DesktopSpace, selected = project) => {
    if (!connected || navigationLock.current || (selected !== project && (sending || state?.isStreaming))) return;
    navigationLock.current = selected === project ? "local" : "cross-project";
    setNavigating(true);
    setShowRunCenter(false);
    setShowInspector(false);
    try {
      await bridge.request({ type: "desktop_space", space, project: selected });
      if (window.innerWidth <= 850) setSidebarOpen(false);
    }
    catch (failure) {
      navigationLock.current = null;
      setNavigating(false);
      setError((failure as Error).message);
    }
  };
  // desktop_open is acknowledged before the new conversation is ready to save drafts.
  useLayoutEffect(() => {
    if (navigating || !focusNewDraft.current) return;
    focusNewDraft.current = false;
    if (connected && !showTeams && desktopDialogue.current?.kind === "draft") {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [connected, navigating, showTeams]);

  const navigateDesktop = async (target: DesktopView, workflowTurn?: string, reportId?: string) => {
    const preservesRpc = desktopSpace(target) === "team" && target.project === project;
    if (!connected || navigationLock.current || (!preservesRpc && (sending || state?.isStreaming))) return;
    navigationLock.current = target.project === project ? "local" : "cross-project";
    focusNewDraft.current = target.kind === "draft";
    setNavigating(true);
    setError("");
    try {
      await bridge.request({ type: "desktop_open", view: target });
      if (window.innerWidth <= 850) setSidebarOpen(false);
      setExternalReport(reportId && target.kind === "team" && target.chatId ? { project: target.project, chatId: target.chatId, id: reportId } : undefined);
      setWorkflowTarget(workflowTurn && target.kind === "team" && target.chatId
        ? { project: target.project, teamId: target.teamId, chatId: target.chatId, turn: workflowTurn } : undefined);
      setShowRunCenter(false);
      if (target.kind === "draft") setPalette(false);
      else if (palette) closePalette();
    } catch (failure) {
      focusNewDraft.current = false;
      navigationLock.current = null;
      setNavigating(false);
      if (palette) closePalette();
      setError((failure as Error).message);
    }
  };
  const openRuns = () => {
    if (window.innerWidth <= 850) setSidebarOpen(false);
    setShowRunCenter(true);
    setShowInspector(false);
    setShowTerminal(false);
  };
  const closeRuns = () => {
    panelReturn.current = () => runTrigger.current;
    setShowRunCenter(false);
  };
  const closeProjectWork = () => {
    panelReturn.current = () => projectWorkTrigger.current;
    setProjectWorkOpen(false);
  };
  const openDelivery = (item: DeliverableDetail, continueReport: boolean) => {
    if (item.view.project !== project || !connected || navigating || (continueReport && !item.canContinue)) return;
    setProjectWorkOpen(false);
    if (continueReport || (item.key.kind === "report" && !item.workflow)) {
      void navigateDesktop(item.view, undefined, continueReport ? item.continuationReportId : item.key.item);
    } else void navigateDesktop(item.view, item.key.turn);
  };
  const activateDesktop = (target: PaletteAction) => {
    if (target.kind === "new") void navigateDesktop({ kind: "draft", project });
    else if (target.kind === "project" || target.kind === "dialogue" || target.kind === "team_home") {
      closePalette();
      void selectDesktopSpace(target.kind === "team_home" || (target.kind === "project" && showTeams) ? "team" : "dialogue",
        target.kind === "project" ? target.project : project);
    } else if (target.kind === "runs") {
      setPalette(false);
      openRuns();
    } else if (target.kind === "deliverables") {
      setPalette(false);
      setProjectWorkOpen(true);
    } else if (target.kind === "reports") {
      setPalette(false);
      if (showTeams) setReportOpenRequest(value => value + 1);
    } else if (target.kind === "settings") {
      setPalette(false);
      const trigger = paletteReturn.current ?? paletteTrigger.current;
      if (trigger) showProviderSettings("models", showTeams, trigger);
    } else void navigateDesktop(target);
  };
  const currentGroup = desktopGroups.find(group => group.project === project);
  const selectedTeam = teamLocation.current;
  const teamName = selectedTeam?.kind === "team" && selectedTeam.project === project
    ? currentGroup?.entries.find(entry => entry.kind === "team" && entry.teamId === selectedTeam.teamId)?.teamName
    : undefined;
  const selectedDialogue = desktopDialogue.current;
  const dialogueName = selectedDialogue?.kind === "session" && selectedDialogue.project === project
    ? currentGroup?.entries.find(entry => entry.kind === "session" && entry.session === selectedDialogue.session)?.title
    : undefined;
  const firstPrompt = messages.find(message => message.role === "user")?.text.trim().slice(0, 100);
  const conversationTitle = showTeams ? teamName || "团队工作区"
    : library?.name || state?.sessionName || dialogueName || firstPrompt || "新建对话";
  const workspaceName = showTeams ? "团队" : library ? "知识库" : "普通对话";
  const launchTask = desktop && messages.length === 0 && !library;
  const activeProjectName = currentGroup?.title || project.split("/").filter(Boolean).at(-1);

  const finder = useDialogueFind(desktop && !showTeams && !navigating && !sidebarDrawer && messages.length > 0,
    draftScope, chatScroll, followsLatest);
  const measuredChat = useRef({ width: 0, height: 0 });
  const draftViewport = useRef({ width: 0, height: 0, overflow: 0, top: 0, atEnd: true });
  const draftAtEnd = useCallback((field: HTMLTextAreaElement) => {
    const last = draftViewport.current;
    const resized = last.width !== field.clientWidth || last.height !== field.clientHeight;
    return field.selectionStart === field.value.length && (resized ? last.atEnd : field.scrollTop >= last.overflow - 2);
  }, []);
  const rememberDraftView = useCallback((field: HTMLTextAreaElement) => {
    const width = field.clientWidth, height = field.clientHeight, overflow = field.scrollHeight - height;
    draftViewport.current = { width, height, overflow, top: field.scrollTop, atEnd: field.scrollTop >= overflow - 2 };
  }, []);
  const composerDocked = desktop && showTerminal && !terminalCollapsed && !showRunCenter && !library;
  const sizeComposer = useCallback(() => {
    const field = inputRef.current;
    if (!field?.clientWidth) return;
    // Measure at the normal two-row height so deleting text also shrinks the field.
    const previous = field.scrollTop;
    const atEnd = draftAtEnd(field);
    field.style.height = "";
    if (field.value && field.scrollHeight > field.clientHeight + 1) field.style.height = field.scrollHeight + "px";
    if (field.scrollHeight > field.clientHeight) field.scrollTop = atEnd ? field.scrollHeight : previous;
    rememberDraftView(field);
    // WebKit may clamp the transcript while measuring even if the final field height is unchanged.
    const pane = chatScroll.current;
    if (pane && followsLatest.current && pane.clientHeight) pane.scrollTop = pane.scrollHeight;
  }, [draftAtEnd, rememberDraftView]);
  useLayoutEffect(() => {
    if (desktop && !showTeams) sizeComposer();
  }, [desktop, showTeams, input, launchTask, composerDocked, sizeComposer]);
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!desktop || showTeams || !field?.clientWidth) return;
    const saved = dialogueDrafts.current.get(draftScope);
    dialogueDrafts.current.delete(draftScope);
    if (!saved?.position || saved.input !== field.value) return;
    // Apply once after sizing, without moving focus away from the navigation control.
    field.setSelectionRange(...saved.position.selection);
    field.scrollTop = saved.position.atEnd ? field.scrollHeight : saved.position.top;
    rememberDraftView(field);
  }, [desktop, showTeams, draftScope, rememberDraftView]);
  useLayoutEffect(() => {
    const field = inputRef.current;
    const pane = chatScroll.current;
    if (!desktop || !field || !pane) return;
    // WebKit can clamp scrollTop and emit scroll before ResizeObserver sees a window resize.
    const onScroll = () => {
      const last = draftViewport.current;
      if (field.clientWidth === last.width && field.clientHeight === last.height) {
        last.top = field.scrollTop;
        last.atEnd = field.scrollTop >= last.overflow - 2;
      }
    };
    // WebKit can reset scrollTop to zero when a selection is replaced. Follow the caret only
    // for edits that finish at the end, never for a resize, restored draft or middle edit.
    const onInput = (event: Event) => {
      if (event instanceof InputEvent && !event.isComposing && document.activeElement === field &&
        draftViewport.current.overflow > 0 && field.selectionStart === field.value.length) {
        field.scrollTop = field.scrollHeight;
      }
    };
    field.addEventListener("input", onInput);
    field.addEventListener("scroll", onScroll);
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!field.clientWidth) return;
      // Only follow an end caret if the reader was already looking at the final line.
      const atEnd = draftAtEnd(field);
      if (draftViewport.current.width !== field.clientWidth) {
        // Reflow on the next frame so a change to the observed height does not cause an observer loop.
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          sizeComposer();
        });
      }
      if (atEnd) field.scrollTop = field.scrollHeight;
      rememberDraftView(field);
      measuredChat.current = { width: pane.clientWidth, height: pane.clientHeight };
      if (followsLatest.current && pane.clientHeight) pane.scrollTop = pane.scrollHeight;
    });
    observer.observe(field);
    observer.observe(pane);
    return () => {
      field.removeEventListener("input", onInput);
      field.removeEventListener("scroll", onScroll);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [desktop, draftAtEnd, rememberDraftView, sizeComposer]);

  const projectPicker = <ProjectPicker key={connectionEpoch} project={project} projects={projects} connected={connected}
    request={command => bridge.request(command)} onSwitch={path => {
      if (desktop) void selectDesktopSpace(showTeams ? "team" : "dialogue", path);
      else if (sendCommand({ type: "set_project", path })) setMessages([]);
    }} />;

  return <div className="desktop-shell" data-desktop={desktop ? "true" : undefined}>
    {sidebarDrawer && <div className="desktop-sidebar-scrim" aria-hidden="true" onClick={() => {
      setSidebarOpen(false);
      sidebarToggle.current?.focus();
    }} />}
    <aside className={`app-sidebar ${sidebarOpen ? "" : "collapsed"}`} aria-label={desktop ? "工作台侧栏" : undefined}
      onKeyDown={event => {
        if (sidebarDrawer && event.key === "Escape" && !event.defaultPrevented &&
          !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          setSidebarOpen(false);
          sidebarToggle.current?.focus();
        }
      }}>
      <div className="sidebar-brand"><span className="brand-symbol">{desktop ? <Compass size={21} strokeWidth={1.7} /> : <SquareTerminal size={19} />}</span>
        {sidebarOpen && <strong>LabPilot <small>工作台</small></strong>}
        <button ref={sidebarToggle} type="button" aria-label="切换侧栏" aria-expanded={sidebarOpen} onClick={event => {
          // WebKit does not always focus buttons on a mouse click. Keep Escape inside the drawer.
          if (desktop && compactSidebar && !sidebarOpen) event.currentTarget.focus({ preventScroll: true });
          setSidebarOpen(!sidebarOpen);
        }}>{desktop ? <PanelLeft size={17} /> : <Menu size={17} />}</button>
      </div>
      {desktop ? <button className="new-chat" type="button" aria-label="新建对话" title="新建对话" disabled={!connected || navigating || sending || !!state?.isStreaming}
        onClick={() => activateDesktop({ kind: "new" })}><Plus size={17} /><span>新建对话</span></button>
        : sidebarOpen && <button className="new-chat" disabled={!connected || navigating || !!state?.isStreaming}
          onClick={() => { setShowTeams(false); newChat(); }}><Plus size={17} /> 新建任务</button>}
      {desktop && <nav className="desktop-spaces" aria-label="工作区导航">
        <button type="button" aria-label="普通对话" title="普通对话" aria-pressed={!showTeams} disabled={!connected || navigating}
          onClick={() => void selectDesktopSpace("dialogue")}><MessageSquare size={16} /><span>普通对话</span>
          {showTeams && extensionRequests.length > 0 && <small aria-label="有操作待确认">待确认</small>}</button>
        <button type="button" aria-label="团队" title="团队" aria-pressed={showTeams} disabled={!connected || navigating}
          onClick={() => void selectDesktopSpace("team")}><Users size={17} /><span>团队</span></button>
        <button ref={paletteTrigger} type="button" className="workbench-search" aria-label="搜索会话、团队或命令"
          title={"搜索 · " + DEFAULT_APP_KEYBINDINGS.commandPalette.label} onClick={() => openPalette()}>
          <Search size={16} /><span>搜索</span><kbd>{DEFAULT_APP_KEYBINDINGS.commandPalette.label}</kbd>
        </button>
      </nav>}
      {sidebarOpen && <>
        {desktop ? <>
          {!showTeams && <DesktopProjects key={project} groups={desktopGroups} project={project} active={desktopDialogue.current} onNavigate={activateDesktop} />}</> : <>
        <div className="chat-search"><Search size={15} /><input aria-label="搜索会话" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索会话" /></div>
        <div className="side-section">项目空间 <span>{projects.length}</span></div>
        <div className="sidebar-projects">{projects.map(path => <button title={path} key={path} disabled={!connected} className={`side-link ${path === project ? "active" : ""}`} onClick={() => { if (sendCommand({ type: "set_project", path })) setMessages([]); }}><Folder size={15} /><span>{path.split("/").filter(Boolean).at(-1) || "/"}</span></button>)}{!projects.length && <span className="muted">从顶部选择项目开始</span>}</div>
        <div className="side-section">最近会话 <span>{visibleSessions.length}</span></div>
        <div className="recent-list">{visibleSessions.length ? visibleSessions.map(session => <button disabled={!connected} className={`recent ${state?.sessionFile === session.path ? "active" : ""}`} key={session.path} onClick={() => { setShowTeams(false); sendCommand({ type: "switch_session", sessionPath: session.path }); }}><span>{session.name}</span><small>{new Date(session.modified).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}</small></button>) : <span className="muted">{search ? "没有匹配的会话" : "新任务会保存在这里"}</span>}</div>
        </>}
        {desktop && showTeams && <div className="desktop-team-navigation team-workspace" ref={setTeamNavigation} />}
        {!desktop && <div className="sidebar-bottom">
          <button className="side-link" aria-pressed={showTeams} onClick={toggleTeams}>团队工作台</button>
          <button className="side-link" onClick={() => { setShowTeams(false); openInspector("knowledge"); }}>知识库</button>
          <button className="side-link" onClick={() => openInspector("connection")}><SquareTerminal size={16} /> 连接执行环境<span className={`connection-dot ${connected ? "on" : ""}`} /></button>
          <button className="side-link" onClick={openSettings}><Settings2 size={16} /> 设置</button>
          <span className="profile"><Bot size={15} /><span>LabPilot 助手<small>{connected ? "执行环境已连接" : "等待连接"}</small></span></span>
        </div>}
      </>}
      {desktop && <div className="sidebar-bottom">
        <button ref={projectWorkTrigger} className="side-link project-work-trigger" type="button" aria-label="项目交付物" title="项目交付物"
          disabled={!connected || !project || navigating} onClick={() => {
            if (compactSidebar) setSidebarOpen(false);
            setProjectWorkOpen(true);
          }}><Files size={16} /><span>交付物</span></button>
        <button className="side-link" type="button" aria-label="知识库" title="知识库" onClick={event => {
          const trigger = event.currentTarget;
          if (window.innerWidth <= 850) setSidebarOpen(false);
          if (showTeams) void selectDesktopSpace("dialogue").then(() => openInspector("knowledge", trigger));
          else openInspector("knowledge", trigger);
        }}><BookOpen size={16} /><span>知识库</span></button>
        <button className="side-link" type="button" aria-label="设置" title="设置" onClick={event => {
          if (window.innerWidth <= 850) setSidebarOpen(false);
          showProviderSettings("models", showTeams, event.currentTarget);
        }}><Settings2 size={16} /><span>设置</span></button>
      </div>}
    </aside>

    <main className="chat-shell" data-team-header={desktop && showTeams ? "" : undefined} inert={sidebarDrawer}>
      <header className="chat-header"><div className="header-context">{desktop ? <div className="workbench-location">
        <div className="workbench-path">{projectPicker}<ChevronRight size={12} aria-hidden="true" />{!showTeams && <span className="workspace-kind">{workspaceName}</span>}</div>
        {showTeams && <div ref={setTeamHeading} className="team-heading-slot team-workspace team-workspace-native" />}
        <h1 className={showTeams ? "team-heading-fallback" : undefined} title={conversationTitle}>{conversationTitle}</h1>
      </div> : <>{projectPicker}<span className="header-divider" /><span className="chat-title">
        {showTeams ? "团队工作台" : library?.name || state?.sessionName || "新任务"}
      </span></>}</div><div className="header-actions">{desktop && <>
        {finder.button}
        <div className="workbench-activity" role="group" aria-label="会话面板">
          {showTeams && <div className="workbench-reports" ref={setTeamReportTarget} />}
          <button ref={runTrigger} className="desktop-run-trigger" type="button" aria-expanded={showRunCenter}
            aria-controls={showRunCenter ? "workbench-run-panel" : undefined} aria-label="运行中心" title="运行中心"
            onClick={showRunCenter ? closeRuns : openRuns}><ListChecks size={17} aria-hidden="true" /><span>运行中心</span></button>
        </div>
      </>}
      {!desktop && showTeams && <div ref={setTeamReportTarget} />}
        {!desktop && <button className="header-team-toggle" aria-label="团队工作台" aria-pressed={showTeams} onClick={toggleTeams}>团队</button>}
        {(!desktop || !showTeams || !connected || (modelsLoaded && !models.length)) &&
          <span className={`connection ${connected ? "on" : ""}`} data-ready={connected && (showTeams ? models.length > 0 : hasConfiguredModel)}>{connected ? (showTeams ? models.length ? "已连接" : "待配置模型" : state?.isStreaming ? "正在执行" : hasConfiguredModel ? "就绪" : "待配置模型") : "未连接"}</span>}
        <button ref={terminalTrigger} type="button" aria-label="打开终端" title={library ? "知识库只读问答不可使用终端" : "手动终端"}
          disabled={Boolean(library) || (!desktop && showTeams)}
          aria-expanded={desktop ? showTerminal && !terminalCollapsed && !showRunCenter && !library : showInspector && inspectorTab === "terminal"}
          onClick={() => {
            if (desktop) {
              if (showTerminal) setTerminalCollapsed(value => !value);
              else { setShowRunCenter(false); setTerminalCollapsed(false); setShowTerminal(true); }
            } else if (showInspector && inspectorTab === "terminal") setShowInspector(false);
            else openInspector("terminal");
          }}><SquareTerminal size={18} /></button>
        {desktop ? <details className="workspace-tools" ref={toolsMenu} onKeyDown={event => {
          if (event.key === "Escape" && event.currentTarget.open) {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
          <summary aria-label="工作台工具" title="工作台工具"><Ellipsis size={19} /></summary>
          <div className="workspace-tool-list">
            <button type="button" aria-label="Git 改动" aria-pressed={showInspector && inspectorTab === "git"}
              disabled={!connected || navigating} onClick={() => openTool("git")}><GitBranch size={15} /> Git 改动</button>
            <button type="button" aria-label="打开上下文" aria-pressed={showInspector && inspectorTab === "context"}
              onClick={() => openTool("context")}><Settings2 size={15} /> 当前上下文</button>
            <button type="button" onClick={event => {
              const summary = event.currentTarget.closest("details")?.querySelector("summary");
              if (toolsMenu.current) toolsMenu.current.open = false;
              showProviderSettings("appearance", showTeams, summary ?? event.currentTarget);
            }}><SunMoon size={15} /> 外观</button>
          </div>
        </details> : <button aria-label="打开上下文" title="上下文" onClick={() => openInspector("context")}><Settings2 size={17} /></button>}
      </div></header>
      {(showTeams || (desktop && teamMounted)) && <div className="desktop-team-surface" hidden={!showTeams}>
        <TeamWorkspace key={JSON.stringify([connectionEpoch, project, desktopRoute, desktopRouteEpoch])} project={project} connected={connected && !navigating && showTeams}
          initialTeam={desktopRoute?.kind === "team" && desktopRoute.project === project ? desktopRoute : undefined} onDesktopVisit={visitDesktop}
          workflowTarget={workflowTarget?.project === project ? workflowTarget : undefined}
          onWorkflowOpened={() => setWorkflowTarget(undefined)}
          drafts={desktop ? teamDrafts.current : undefined} privateDrafts={privateDrafts.current} expandedMessages={expandedTeamMessages.current}
          models={models} modelsLoaded={modelsLoaded} request={teamRequest} desktop={desktop} navigationTarget={teamNavigation} headingTarget={showTeams ? teamHeading : null} onDesktopChatSelect={focusTeamChat}
          runCenterOpen={showRunCenter} reportTarget={teamReportTarget} reportOpenRequest={reportOpenRequest} externalReport={externalReport?.project === project ? externalReport : undefined}
          onReportDismiss={() => setExternalReport(undefined)} onReportVisit={() => setShowRunCenter(false)}
          onOpenProviders={(section, trigger) => showProviderSettings(section, true, trigger)} />
      </div>}
      <div className="desktop-dialogue-surface" data-launch-task={launchTask}
        data-docked={composerDocked} hidden={showTeams}>
      {finder.bar}
      <section ref={chatScroll} className="chat-scroll" aria-label="普通对话" onScroll={event => {
        const pane = event.currentTarget;
        if (finder.active || !pane.clientHeight) return;
        // A pending scroll event may see the new window size before ResizeObserver adjusts the bottom.
        if (desktop && followsLatest.current && (pane.clientWidth !== measuredChat.current.width ||
          pane.clientHeight !== measuredChat.current.height)) return;
        followsLatest.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 70;
        setShowLatest(!followsLatest.current);
      }}>
        {messages.length === 0 ? <div className="empty-chat">{!desktop && <div className="welcome-eyebrow"><span className="agent-mark"><Sparkles size={21} /></span>你的项目，下一步</div>}
          {launchTask && <ResearchLandscape />}
          {launchTask && <div className="launcher-project" title={project}><Folder size={15} aria-hidden="true" /><span>{activeProjectName || "未选择项目"}</span></div>}
          <h1>{launchTask ? needsFirstModel ? "从一个问题开始" : "今天想研究什么？" : desktop && library ? "向知识库提问" : "从一个想法开始"}</h1>
          {needsFirstModel ? <><p>{hasSavedProvider ? "已有配置，但当前没有可用模型。" : "添加模型开始对话，也可离线试用。"}</p>
            <div className="first-model-actions"><button ref={firstModelTrigger} className="first-model-trigger" type="button" disabled={!connected || modelSettings === null}
              onClick={event => hasSavedProvider ? openSettings(event) : setShowFirstModel(true)}>
              {hasSavedProvider ? <><Settings2 size={16} /> 检查模型设置</> : <><Plus size={16} /> 添加第一个模型</>}
            </button>{modelSettings !== null && !hasSavedProvider && <button ref={offlineExampleTrigger} className="offline-example-trigger"
              type="button" onClick={() => setShowOfflineExample(true)}>试用示例 · 无需配置</button>}</div></> :
            <><p>{desktop ? library ? "输入问题后可核对回答引用的资料。" : "直接提问，或选择一项任务开始。" : "理解代码、实现功能或排查问题。告诉 LabPilot 助手你想完成什么。"}</p><div className="prompt-grid">{starterPrompts.map(([label, prompt]) => <button key={label} onClick={() => { editInput(prompt); inputRef.current?.focus(); }}><Sparkles size={16} /><strong>{label}</strong><ChevronRight size={14} /></button>)}</div></>}
        </div> : <div className="message-list">{messages.map(message =>
          message.role === "user" && message.images?.length ?
            <div key={message.id} className="message user"><div className="user-bubble">
              {message.text}
              <ChatImages images={message.images} />
            </div></div> :
            <MessageView key={message.id} message={message} compact={desktop} onInspect={() => openInspector("context")}
              workflowReceipt={message.dialogueHandoffRef ? workflowReceipts.get(message.dialogueHandoffRef) : undefined}
              onOpenWorkflow={receipt => void navigateDesktop(receipt.view, receipt.turn)}
              onHandoff={desktop && connected && !library && !state?.isStreaming && !navigating && message.dialogueHandoffRef ? setHandoffSource : undefined} />)}</div>}
      </section>
      <footer className="composer-area" inert={desktop && navigating} aria-busy={desktop && navigating}>
        {((showLatest && !finder.active) || reconnecting || state?.isStreaming) && <div className="dialogue-live">
          <span role="status">{reconnecting ? "连接已断开，正在重连…" : state?.isStreaming ? "正在生成回复" : ""}</span>
          {showLatest && !finder.active && <button type="button" onClick={() => {
            followsLatest.current = true;
            setShowLatest(false);
            if (chatScroll.current) chatScroll.current.scrollTop = chatScroll.current.scrollHeight;
          }}>返回最新消息</button>}
        </div>}
        {draft.problem && <div className="composer-error composer-notice" role="status"><span>{draft.problem}</span><button type="button" onClick={draft.retry}>重试</button></div>}
        {thinkingFeedback && <div className="composer-error composer-notice" role="status">{thinkingFeedback}</div>}
        {notice && <div className="composer-error composer-notice" role="status"><span>{notice}</span><button aria-label="关闭通知" onClick={() => setNotice("")}><X size={15} /></button></div>}
        {error && <div className="composer-error" role="alert"><span>{error}</span><button aria-label="关闭错误提示" onClick={() => setError("")}><X size={15} /></button></div>}
        {attachments.problem && <div className="composer-error" role="alert"><span>{attachments.problem}</span>
          <button aria-label="关闭错误提示" onClick={attachments.dismiss}><X size={15} /></button></div>}
        <div className="composer" {...(desktop ? attachments.dropTarget : {})}>
          {desktop && attachments.dragging && <div className="draft-drop" role="status">
            <Paperclip size={21} aria-hidden="true" />松开以添加图片
          </div>}
          <textarea ref={inputRef} {...commandPicker.fieldProps} onPaste={attachments.paste} aria-label="向 LabPilot 助手发送消息" value={input} maxLength={desktop ? 12_000 : undefined} onChange={event => { commandPicker.reset(); editInput(event.target.value); }} onKeyDown={event => {
          if (commandPicker.onKeyDown(event)) return;
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          void sendPrompt();
        }} placeholder={launchTask ? "描述你的问题、目标或实验设想…" : models.length ? "发消息，或输入 / 调用命令" : "配置模型后开始对话"} rows={2} />
          {commandPicker.popup}
          {images.length > 0 && <ChatImages key={imageScope} images={images} disabled={attachments.disabled}
            remove={index => {
              setImages(current => current.filter((_, item) => item !== index));
              inputRef.current?.focus();
            }} />}
          {attachments.reading && <div className="draft-reading" role="status">正在读取图片…</div>}
          <div className="composer-bottom">{desktop && !library && <div className="material-research-entry"><button ref={materialTrigger} type="button"
          disabled={!connected || navigating || sending || !!state?.isStreaming} onClick={() => setMaterialOpen(true)}>
          <Search size={15} aria-hidden="true" />用资料研究</button></div>}
            <label className="icon-action" title={library ? "知识库问答仅支持文字" : desktop ? "添加图片，也可粘贴或拖入输入框" : "添加图片，也可直接粘贴"}>
              <Paperclip size={18} aria-hidden="true" />
              <input type="file" accept={imageTypes} multiple aria-label="添加图片" disabled={attachments.disabled}
                onChange={event => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  void attachments.add(files);
                }} />
            </label>
            <div className="composer-options" ref={composerOptionsRef}>
              <Picker open={showPermissions} label={permissionLabels[permission]} ariaLabel="Permission mode" icon={<Shield size={13} />} onToggle={() => { setShowPermissions(!showPermissions); setShowModels(false); setShowLevels(false); }}>{(Object.keys(permissionLabels) as PermissionMode[]).map(mode => <button disabled={Boolean(library) && mode !== "read-only"} key={mode} className={permission === mode ? "selected" : ""} onClick={() => { sendCommand({ type: "set_permission", mode }); setShowPermissions(false); }}><strong>{permissionLabels[mode]}</strong><small>{mode === "read-only" ? "仅允许安全读取工具" : mode === "confirm" ? "编辑或运行命令前确认" : "允许已配置的全部工具"}</small></button>)}</Picker>
              <Picker open={showModels} label={hasConfiguredModel ? state?.model?.name || state?.model?.id || "选择模型" : "选择模型"} ariaLabel="对话模型" onToggle={() => { setShowModels(!showModels); setShowPermissions(false); setShowLevels(false); }}>{models.length ? models.map(model => <button key={`${model.provider}/${model.id}`} className={state?.model?.provider === model.provider && state.model.id === model.id ? "selected" : ""} onClick={() => { sendCommand({ type: "set_model", provider: model.provider, modelId: model.id }); setShowModels(false); }}><strong>{model.name || model.id}</strong><small>{model.provider} · {model.id}</small></button>) : <><span className="menu-empty">尚未配置模型</span><button className="configure-models" onClick={openSettings}><Settings2 size={14} /> 配置模型</button></>}</Picker>
              <Picker open={showLevels} label={thinkingBusy ? "确认中…" : thinkingReason ? "思考不可用" : state?.thinkingLevel || "thinking"} ariaLabel="Thinking level" onToggle={() => { setShowLevels(!showLevels); setShowModels(false); setShowPermissions(false); }} className="level-picker">{thinkingReason && <span className="menu-empty">{thinkingReason}</span>}{levels.map(level => <button disabled={!connected || thinkingBusy || Boolean(thinkingReason)} key={level} className={state?.thinkingLevel === level ? "selected" : ""} onClick={() => { void setThinking(level); setShowLevels(false); }}>{level}</button>)}</Picker>
            </div>
            {desktop && <DraftAction key={imageScope} input={input} images={images} disabled={attachments.reading || sending}
              update={next => {
                editInput(next.input);
                setImages(next.images);
                inputRef.current?.focus();
              }} />}
            <button className="send-button" aria-label={state?.isStreaming ? "停止对话回复" : "发送消息"} onClick={state?.isStreaming ? () => sendCommand({ type: "abort", sessionId: state.sessionId }) : sendPrompt} disabled={!connected || (!state?.isStreaming && (sending || attachments.reading || (desktop && navigating) || (!input.trim() && images.length === 0) || !canSendInput))}>{state?.isStreaming ? <CircleStop size={18} /> : desktop ? <ArrowUp size={19} strokeWidth={2.2} /> : <Send size={17} />}</button>
          </div>
        </div>
        {launchTask && hasConfiguredModel && !input && !images.length && !sending && !state?.isStreaming
          ? <ResearchStarters onChoose={text => { editInput(text); inputRef.current?.focus(); }} />
          : <div className="composer-hint">{sending ? "正在提交…" : hasConfiguredModel ? "Enter 发送 · Shift + Enter 换行" : models.length ? "选择模型后开始对话" :
          needsFirstModel && messages.length === 0 ? null : <button onClick={openSettings}>尚未配置模型 · 打开模型设置</button>}</div>}
        {launchTask && !composerDocked && hasConfiguredModel && currentGroup && <RecentConversations group={currentGroup}
          disabled={!connected || navigating || sending || !!state?.isStreaming || attachments.reading}
          onNavigate={activateDesktop} onBrowse={trigger => openPalette("conversation", trigger)} />}
      </footer>
      </div>
      {desktop && showTerminal && !showRunCenter && !library && <div className="desktop-terminal-dock" data-collapsed={terminalCollapsed}>
        <TerminalPanel key={project} desktop theme={appearance.theme} collapsed={terminalCollapsed}
          onCollapse={() => setTerminalCollapsed(value => !value)} onClose={closeTerminal} connected={connected}
          permission={permission} project={project} endpoint={bridge.endpoint} request={knowledgeRequest} subscribe={listener => bridge.subscribe(listener)} />
      </div>}
    </main>
      {showRunCenter && desktop && <RunCenter key={project} project={project} connected={connected} busy={navigating}
        ordinaryBusy={sending || !!state?.isStreaming} request={teamRequest}
        onOpen={(target, turn) => void navigateDesktop(target, turn)} onClose={closeRuns} error={error} />}

    {showInspector && <aside className="inspector" inert={sidebarDrawer} aria-label="工作区工具" onKeyDown={event => {
      if (!desktop || event.key !== "Escape" || event.defaultPrevented || inspectorPicker ||
        event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      closeInspector();
    }}>
      <div className="inspector-head">
        <div className="inspector-tabs" ref={inspectorTabs} role="tablist" aria-label="工作区工具">
          {tools.map(([tab, label], index) => <button type="button" key={tab} id={`inspector-tab-${tab}`} role="tab"
            aria-selected={inspectorTab === tab} aria-controls={`inspector-panel-${tab}`} tabIndex={inspectorTab === tab ? 0 : -1}
            onClick={() => setInspectorTab(tab)} onKeyDown={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
                event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              const next = event.key === "Home" ? 0 : event.key === "End" ? tools.length - 1 :
                event.key === "ArrowLeft" ? (index + tools.length - 1) % tools.length :
                event.key === "ArrowRight" ? (index + 1) % tools.length : undefined;
              if (next === undefined) return;
              event.preventDefault();
              setInspectorTab(tools[next][0]);
              inspectorTabs.current?.querySelectorAll("button")[next]?.focus();
            }}>{label}</button>)}
        </div>
        <button type="button" aria-label="关闭工具面板" onClick={closeInspector}><X size={16} /></button>
      </div>
      <div className="inspector-content" role="tabpanel" id={`inspector-panel-${inspectorTab}`} aria-labelledby={`inspector-tab-${inspectorTab}`}>
        {inspectorTab === "terminal" && library && <p className="knowledge-panel">知识库会话仅提供只读问答。</p>}
        {!desktop && inspectorTab === "terminal" && !library && <TerminalPanel key={connectionEpoch} theme={appearance.theme} connected={connected} permission={permission} project={project} endpoint={bridge.endpoint} request={command => bridge.request(command)} subscribe={listener => bridge.subscribe(listener)} />}
        {inspectorTab === "git" && desktop && connected && !navigating && <DesktopGit key={project} project={project} request={teamRequest} />}
        {inspectorTab === "knowledge" && <KnowledgePanel key={JSON.stringify([connectionEpoch, project])} active={library} connected={connected} request={knowledgeRequest} />}
        {inspectorTab === "connection" && <ConnectionPanel endpoint={bridge.endpoint} connected={connected} onConnect={connectEnvironment} />}
        {inspectorTab === "context" && <div className="inspector-body"><div className="context-heading"><span>当前任务</span><strong>{state?.sessionName || "新任务"}</strong></div><InspectorCard icon={<Folder size={16} />} title="项目目录" value={project || "未连接"} />
          <div className="inspector-controls" ref={inspectorControlsRef}>
            <div className="inspector-control"><label>模型</label><Picker open={inspectorPicker === "model"} label={hasConfiguredModel ? state?.model?.name || state?.model?.id || "选择模型" : "选择模型"} ariaLabel="上下文模型" onToggle={() => setInspectorPicker(inspectorPicker === "model" ? null : "model")}>{models.map(model => <button disabled={!connected} key={`${model.provider}/${model.id}`} className={state?.model?.provider === model.provider && state.model.id === model.id ? "selected" : ""} onClick={() => { sendCommand({ type: "set_model", provider: model.provider, modelId: model.id }); setInspectorPicker(null); }}><strong>{model.name || model.id}</strong><small>{model.provider} · {model.id}</small></button>)}<button onClick={openSettings}><Settings2 size={14} /> 配置模型</button></Picker></div>
            <div className="inspector-control"><label>操作权限</label><Picker open={inspectorPicker === "permission"} label={permissionLabels[permission]} ariaLabel="上下文权限" icon={<Shield size={14} />} onToggle={() => setInspectorPicker(inspectorPicker === "permission" ? null : "permission")}>{(Object.keys(permissionLabels) as PermissionMode[]).map(mode => <button disabled={!connected || Boolean(library) && mode !== "read-only"} key={mode} className={permission === mode ? "selected" : ""} onClick={() => { sendCommand({ type: "set_permission", mode }); setInspectorPicker(null); }}>{permissionLabels[mode]}</button>)}</Picker></div>
          </div><InspectorCard icon={<Bot size={16} />} title="会话状态" value={!connected ? "未连接" : state?.isStreaming ? "正在执行任务" : "等待任务"} />{Object.entries(statuses).filter(([, value]) => value).map(([key, value]) => <InspectorCard key={key} icon={<SquareTerminal size={16} />} title={key} value={value} />)}{error && <div className="inspector-error">{error}</div>}</div>}
      </div></aside>}

    {projectWorkOpen && desktop && <ProjectWork key={project} project={project} connected={connected}
      request={teamRequest} onClose={closeProjectWork} onOpen={openDelivery} />}
    {palette && desktop && <CommandPalette initialCategory={palette} groups={desktopGroups} project={project} reports={showTeams} onClose={closePalette} onAction={activateDesktop}
      busy={!connected || navigating || !!state?.isStreaming} />}
    {showOfflineExample && <OfflineResearchExample onClose={() => {
      panelReturn.current = () => offlineExampleTrigger.current; setShowOfflineExample(false);
    }} onSetup={() => { setShowOfflineExample(false); setShowFirstModel(true); }} />}
    {showFirstModel && <FirstModelSetup trigger={firstModelTrigger.current} connected={connected}
      onClose={() => setShowFirstModel(false)} onSave={configureFirstModel} onAdvanced={section => {
        setShowFirstModel(false);
        if (firstModelTrigger.current) showProviderSettings(section, false, firstModelTrigger.current);
      }} />}
    {showSettings && <SettingsWorkspace appearance={appearance} restoreFocusTo={settingsTrigger.current} initialSection={settingsEntry} backLabel={returnToTeam ? "返回团队工作台" : "返回工作区"} onUseCommand={applySlashCommand} providerAccounts={providerAccounts} settings={modelSettings} models={models} levels={levels} currentModel={state?.model} currentThinking={state?.thinkingLevel} usage={usageStats} commands={bridgeCommands} project={project} connected={connected} permission={permission} busy={settingsBusy} error={error} onClose={() => setShowSettings(false)} onSaveProvider={saveProvider} onDeleteProvider={deleteProvider} onSetModel={(provider, modelId) => sendCommand({ type: "set_model", provider, modelId })} thinkingBusy={thinkingBusy} thinkingFeedback={thinkingFeedback} onSetThinkingLevel={setThinking} onSetPermission={mode => sendCommand({ type: "set_permission", mode })} onRefreshSettings={refreshSettings} />}

    {materialOpen && !showTeams && <MaterialResearch key={project} connected={connected} request={teamRequest}
      onTeam={() => { setMaterialOpen(false); void selectDesktopSpace("team"); }}
      onRun={(view, turn) => { setMaterialOpen(false); void navigateDesktop(view, turn); }}
      onClose={() => { panelReturn.current = () => materialTrigger.current; setMaterialOpen(false); }} />}
    {handoffSource && !showTeams && <DialogueHandoff source={handoffSource} connected={connected} request={teamRequest}
      onClose={() => setHandoffSource(undefined)} onOpen={(view, turn) => void navigateDesktop(view, turn)}
      onSubmitted={result => {
        if (result.mode !== "workflow") return;
        setWorkflowReceipts(previous => {
          const next = new Map(previous);
          next.delete(handoffSource.ref);
          next.set(handoffSource.ref, result);
          if (next.size > 20) next.delete(next.keys().next().value!);
          return next;
        });
      }} />}
    {extensionRequest && !showTeams && <ExtensionDialog request={extensionRequest} value={extensionValue} setValue={setExtensionValue} onRespond={response => { try { bridge.respond({ type: "extension_ui_response", id: extensionRequest.id, ...response }); setExtensionRequests(previous => previous.filter(request => request.id !== extensionRequest.id)); } catch (cause) { setError((cause as Error).message); } }} />}
  </div>;
}

function Picker({ open, label, ariaLabel, icon, onToggle, children, className = "" }: { open: boolean; label: string; ariaLabel: string; icon?: React.ReactNode; onToggle: () => void; children: React.ReactNode; className?: string }) {
  return <div className={`picker-wrap ${className}`}><button className="option" aria-label={ariaLabel} title={label} aria-expanded={open} aria-haspopup="menu" onClick={onToggle}>{icon}<span>{label}</span><ChevronDown size={13} /></button>{open && <div className="dropdown">{children}</div>}</div>;
}

function MessageView({ message, compact, onInspect, onHandoff, workflowReceipt, onOpenWorkflow }: {
  message: DisplayMessage; compact: boolean; onInspect: () => void; onHandoff?: (source: HandoffSource) => void;
  workflowReceipt?: DialogueHandoffResult; onOpenWorkflow: (receipt: DialogueHandoffResult) => void;
}) {
  const foldable = compact && message.role === "assistant" && message.done && !message.error;
  if (message.role === "user") return <div className="message user"><div className="user-bubble">{message.text}</div></div>;
  if (message.role === "thinking") return <details className="thinking"><summary>Thinking</summary><p>{message.text}</p></details>;
  if (message.role === "tool") return <button className={`tool-card ${message.error ? "failed" : ""}`} onClick={onInspect}><div><SquareTerminal size={15} /><strong>{message.toolName || "Tool result"}</strong><span>{message.error ? "failed" : message.done ? "completed" : "running"}</span></div><pre>{message.status || message.text || (message.done ? "无输出" : "Waiting for output…")}</pre></button>;
  const text = message.sources ? stripUnknownCitations(message.text, message.sources.length) : message.text;
  return <div className="message assistant"><div className="assistant-avatar">{compact ? <Compass size={17} aria-hidden="true" /> : <Bot size={15} />}</div><div className="assistant-message">
    {foldable && text ?
      <DialogueReply text={text} onHandoff={onHandoff && message.dialogueHandoffRef ? selected =>
        onHandoff({ ref: message.dialogueHandoffRef!, text, selected }) : undefined} /> :
      <span className="dialogue-reply-text">{text || (!message.done && <span className="typing">● ● ●</span>)}</span>}
    {workflowReceipt && <button className="dialogue-workflow-receipt" type="button"
      onClick={() => onOpenWorkflow(workflowReceipt)}><Activity size={13} />任务已提交 · 查看进度</button>}
    {message.status && <p role={message.error ? "alert" : "status"}>{message.status}</p>}{message.done && message.sources && <KnowledgeSources sources={message.sources} />}</div></div>;
}

function InspectorCard({ icon, title, value }: { icon: React.ReactNode; title: string; value: string }) {
  return <div className="inspector-card">{icon}<div><strong>{title}</strong><span>{value}</span></div></div>;
}

function ExtensionDialog({ request, value, setValue, onRespond }: { request: ExtensionUIRequest; value: string; setValue: (value: string) => void; onRespond: (response: { confirmed: boolean } | { value: string } | { cancelled: true }) => void }) {
  return <div className="modal-backdrop"><div className="extension-dialog" role="dialog" aria-modal="true" aria-labelledby="extension-dialog-title"><div className="dialog-head"><div><span>LabPilot 等待你确认</span><h2 id="extension-dialog-title">{request.title || "Confirm action"}</h2></div><button aria-label="Cancel" onClick={() => onRespond({ cancelled: true })}><X size={17} /></button></div>{request.message && <pre className="dialog-message">{request.message}</pre>}{request.method === "select" && <div className="dialog-options">{request.options?.map(option => <button key={option} onClick={() => onRespond({ value: option })}>{option}<ChevronRight size={14} /></button>)}</div>}{(request.method === "input" || request.method === "editor") && <textarea autoFocus value={value} onChange={event => setValue(event.target.value)} placeholder={request.placeholder} rows={request.method === "editor" ? 8 : 2} />}<div className="dialog-actions"><button className="secondary" onClick={() => onRespond({ cancelled: true })}>Cancel</button>{request.method === "confirm" && <><button className="secondary" onClick={() => onRespond({ confirmed: false })}>Deny</button><button className="primary" onClick={() => onRespond({ confirmed: true })}><Check size={15} /> Allow</button></>}{(request.method === "input" || request.method === "editor") && <button className="primary" onClick={() => onRespond({ value })}>Submit</button>}</div></div></div>;
}

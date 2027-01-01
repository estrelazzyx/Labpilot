import { MaterialResearch } from "./MaterialResearch";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowLeft, ArrowUp, BookOpen, ChevronDown, Ellipsis, PanelRight, Plus, Search, SlidersHorizontal, StickyNote, X } from "lucide-react";
import { TeamAvatar, TeamIdentity, messageIdentity } from "./TeamIdentity";
import { DEFAULT_APP_KEYBINDINGS } from "./DesktopNavigation";
import { teamFindMatches } from "./team-find";
import { useTeamReading } from "./use-team-reading";
import type { DesktopView } from "./agent/desktop-wire";
import type { ClientCommand, ModelInfo } from "./agent/types";
import { describeTeamTurn } from "./agent/team-wire";
import { useDesktopDraft } from "./agent/desktop-draft";
import { usePrivateDraft, type PrivateDraftCache } from "./agent/use-private-draft";
import { emptyPrivateDraft, hasPrivateDraft } from "./agent/private-draft-wire";
import type { Team, TeamChat, TeamDraft, MaterialEvidence, MaterialResearchConfig, MemorySource, TeamHistory, TeamHistoryPage, TeamHandoff, TeamIndex, TeamMessage, TeamModel, TeamPatch, TeamRole, TeamSearchResult, TeamReportOpen } from "./agent/team-wire";
import { ResearchTemplate, SkillPreview } from "./ResearchTemplate";
import { ResearchExchange, WorkflowBoard, workflowStatus } from "./WorkflowBoard";
import type { DialogueSnapshot, ResearchWorkflow, WorkflowAction, WorkflowEvent } from "./agent/team-wire";
import { RoleMemoryDialog, RoleMemoryList } from "./RoleMemory";
import { reportStatus, TeamReportInbox } from "./TeamReportInbox";
import { TeamEvidencePanel } from "./TeamEvidencePanel";
import { isEvidenceRequest, isPrivateEvidence, privateEvidenceOrigin } from "./agent/evidence-wire";
import { HandoffDialog } from "./HandoffDialog";
import { leakageCase } from "./agent/leakage-case";
import { KnowledgeSources } from "./KnowledgePanel";
import { ModelReadinessRow, TeamModelDialog, useTeamModelChecks, type TeamModelChecks } from "./TeamModelReadiness";
import { CompanionDialog } from "./CompanionDialog";
import "./team-workspace.css";

type Request = (command: ClientCommand, timeout?: number) => Promise<unknown>;
const roles = (team: Pick<TeamDraft, "main" | "roles">) => [team.main, ...team.roles];
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const blankModel = { provider: "", id: "" };
const modelKey = (model: { provider: string; id: string }) => model.id ? JSON.stringify([model.provider, model.id]) : "";
const patchLabels: Record<string, string> = {
  PROPOSED: "草案", VALIDATED: "语法校验已通过", VALIDATION_FAILED: "语法校验失败",
  TEST_FAILED: "测试失败", TESTED: "测试已通过", SMOKE_FAILED: "冒烟失败", SMOKE_PASSED: "检查已通过",
  PENDING_APPLY_APPROVAL: "等待审批", APPLIED: "已应用", REJECTED: "已驳回",
  SUPERSEDED: "已被新版替代", APPLY_FAILED: "应用失败，已恢复", RECOVERED: "中断后已恢复",
  RECOVERY_REQUIRED: "需要人工恢复", APPLYING: "正在应用",
};

function blankTeam(): TeamDraft {
  return {
    name: "", libraryId: null, main: { id: "main", name: "主 Agent", model: blankModel },
    roles: [
      { id: "r1", name: "代码审查", profile: "reviewer", model: blankModel },
      { id: "r2", name: "证据调查", profile: "scout", model: blankModel },
    ],
  };
}

type ProviderPage = "accounts" | "models";
export type TeamDraftCache = Map<string, {
  text: string;
  selection?: [number, number, HTMLTextAreaElement["selectionDirection"]];
}>;

const draftRole = (role: TeamRole): TeamRole => ({ id: role.id, name: role.name, profile: role.profile, model: role.model,
  skillIds: role.skillGuides?.map(skill => skill.id) });
const teamDraft = (team: Team): TeamDraft => ({ name: team.name, main: draftRole(team.main), roles: team.roles.map(draftRole), libraryId: team.library?.id ?? null, rolePreset: team.rolePreset, materialResearch: team.materialResearch });

export function TeamWorkspace({ project, connected, models, modelsLoaded, request, onOpenProviders, desktop = false, navigationTarget, headingTarget, onDesktopNavigate, runCenterOpen, reportTarget, reportOpenRequest, externalReport, onReportDismiss, onReportVisit, initialTeam, onDesktopVisit, workflowTarget, onWorkflowOpened, drafts, privateDrafts, expandedMessages }: {
  project: string; connected: boolean; models: ModelInfo[]; modelsLoaded: boolean; request: Request;
  onOpenProviders: (page: ProviderPage, trigger: HTMLButtonElement) => void;
  desktop?: boolean; navigationTarget?: HTMLDivElement | null; headingTarget?: HTMLDivElement | null;
  onDesktopNavigate?: () => void; runCenterOpen?: boolean; reportTarget?: HTMLDivElement | null;
  onReportVisit?: () => void;
  reportOpenRequest?: number;
  externalReport?: { id: string; chatId: string };
  onReportDismiss?: () => void;
  workflowTarget?: { chatId: string; teamId: string; turn: string };
  onWorkflowOpened?: () => void;
  drafts?: TeamDraftCache;
  privateDrafts?: PrivateDraftCache;
  expandedMessages: Set<string>;
  initialTeam?: { teamId: string; chatId?: string }; onDesktopVisit?: (view: DesktopView) => void;
}) {
  const modelChecks = useTeamModelChecks(project, models, modelsLoaded, connected, request);
  const fallbackPrivateDrafts = useRef<PrivateDraftCache>(new Map());
  const [index, setIndex] = useState<TeamIndex>({ teams: [], libraries: [], profiles: [] });
  const [teamId, setTeamId] = useState<string | null>(initialTeam?.teamId ?? null);
  const [editor, setEditor] = useState<"new" | "edit" | "template" | null>(null);
  const [navigationExpanded, setNavigationExpanded] = useState(false);
  const [draft, setDraft] = useState<TeamDraft>(blankTeam);
  const [chats, setChats] = useState<TeamChat[]>([]);
  const [chatId, setChatId] = useState(initialTeam?.chatId ?? "");
  const reportDestination = useRef<TeamReportOpen["chat"] | undefined>(undefined);
  const [sourceJump, setSourceJump] = useState<MemorySource>();
  const [requestedReport, setRequestedReport] = useState<{ id: string }>();
  const [reportFollowOn, setReportFollowOn] = useState<{ chatId: string; turn: string }>();
  const readingPositions = useRef(new Map<string, string>());
  const [loadedTeamId, setLoadedTeamId] = useState<string | null>(null);
  const emptyHeading = useRef<HTMLHeadingElement>(null);
  const currentTeam = useRef(teamId);
  currentTeam.current = teamId;
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const teamsReady = useRef(false);
  const refresh = useCallback(async () => {
    const result = await request({ type: "team_list", scope: project }) as TeamIndex;
    setIndex(result);
    if (!teamsReady.current) {
      teamsReady.current = true;
      setTeamId(current => current ?? result.teams[0]?.id ?? null);
    }
  }, [project, request]);
  const refreshChats = useCallback(async () => {
    if (!teamId) return;
    const result = await request({ type: "team_chats", scope: project, teamId }) as TeamChat[];
    if (currentTeam.current === teamId) setChats(result);
  }, [project, request, teamId]);

  useEffect(() => { if (connected) void refresh().catch(error => setError(errorMessage(error))); }, [connected, refresh]);
  useEffect(() => {
    if (!connected || !teamId) return;
    let current = true;
    void request({ type: "team_chats", scope: project, teamId }).then(result => {
      if (!current) return;
      const history = result as TeamChat[];
      const located = reportDestination.current;
      if (located?.teamId === teamId && !history.some(entry => entry.id === located.id)) history.push(located);
      setChats(history);
      setLoadedTeamId(teamId);
      const live = history.filter(chat => !chat.archived);
      const recent = live.find(chat => !chat.private) ?? live[0];
      // Follow a team switch only while focus is still on its temporary empty state.
      if (recent && emptyHeading.current === document.activeElement) onDesktopNavigate?.();
      setChatId(selected => (selected && history.some(chat => chat.id === selected) ? selected : recent?.id) ?? "");
    }).catch(error => { if (current) setError(errorMessage(error)); });
    return () => { current = false; };
  }, [connected, project, request, teamId, onDesktopNavigate]);

  const team = index.teams.find(item => item.id === teamId);
  const roster = team ? roles(team) : [];
  const activeChat = chats.find(chat => chat.id === chatId);
  const role = activeChat?.role ?? "main";
  const visibleChats = chats.filter(item => activeChat?.private ? item.private && item.role === role : !item.private);
  const groupKey = JSON.stringify(["labpilot.team.group", project, teamId]);
  useEffect(() => {
    if (activeChat && !activeChat.private && !activeChat.archived) {
      try { sessionStorage.setItem(groupKey, activeChat.id); } catch { /* Desktop sessions still work without browser storage. */ }
    }
  }, [activeChat, groupKey]);
  const activeChatId = activeChat?.id;
  useEffect(() => {
    if (workflowTarget?.teamId === teamId && workflowTarget?.chatId === activeChatId) setEditor(null);
  }, [workflowTarget, teamId, activeChatId]);
  useEffect(() => {
    if (desktop && connected && teamId && team && loadedTeamId === teamId) {
      onDesktopVisit?.({ kind: "team", project, teamId, ...(activeChatId ? { chatId: activeChatId } : {}) });
    }
  }, [desktop, connected, teamId, team, loadedTeamId, project, activeChatId, onDesktopVisit]);
  const loadingChats = !!team && loadedTeamId !== teamId;
  const availableModels = new Set(models.map(modelKey));
  const providers = new Set(models.map(model => model.provider)).size;
  const modelReady = (member: TeamRole) => availableModels.has(modelKey(member.model));
  const [measuring, setMeasuring] = useState(false);
  const [measurements, setMeasurements] = useState<Record<string, MaterialEvidence[]>>({});
  const material: MaterialResearchConfig = draft.materialResearch ?? { autoRoleIds: [], models: [] };
  const automatic = (member: TeamRole) => !member.model.id && material.autoRoleIds.includes(member.id);
  const canSave = Boolean(draft.name.trim()) && roles(draft).every(member => member.name.trim() && (modelReady(member) || automatic(member)));
  const select = (id: string) => {
    reportDestination.current = undefined;
    setTeamId(id); setChatId(""); setChats([]); setLoadedTeamId(null); setEditor(null); setError("");
    if (desktop) onDesktopNavigate?.();
  };
  const edit = (mode: "new" | "edit") => {
    setDraft(mode === "edit" && team ? teamDraft(team) : blankTeam());
    setEditor(mode); setError(""); setMeasurements({});
    if (desktop) onDesktopNavigate?.();
  };
  const closeEditor = () => {
    setEditor(null);
    if (desktop) onDesktopNavigate?.();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true); setError("");
    try {
      const result = await request({ type: "team_save", scope: project, teamId: editor === "edit" ? teamId : null, config: draft }) as Team;
      setIndex(current => ({ ...current, teams: current.teams.some(item => item.id === result.id)
        ? current.teams.map(item => item.id === result.id ? result : item) : [...current.teams, result] }));
      if (result.id !== teamId) select(result.id);
      else closeEditor();
    } catch (cause) { setError(errorMessage(cause)); } finally { setSaving(false); }
  };
  const switchChat = (chat: TeamChat, focus = false) => {
    setChatId(chat.id); setSourceJump(undefined); setReportFollowOn(undefined); setEditor(null); setError(""); setNavigationExpanded(false);
    if (desktop && focus) onDesktopNavigate?.();
  };
  const openChat = async (target: string, fresh = false, privateChat = target !== "main") => {
    if (!teamId || loadingChats) return;
    let groupId: string | null = null;
    if (!privateChat) {
      try { groupId = sessionStorage.getItem(groupKey); } catch { /* Fall back to the latest group conversation. */ }
    }
    const matches = chats.filter(chat => chat.role === target && chat.private === privateChat && !chat.archived);
    const previous = !fresh && (matches.find(chat => chat.id === groupId) ?? matches[0]);
    if (previous) { switchChat(previous, true); return; }
    setSaving(true); setError("");
    try {
      const chat = await request({ type: "team_new_chat", scope: project, teamId, role: target, ...(privateChat ? { private: true } : {}) }) as TeamChat;
      setChats(current => [chat, ...current]);
      switchChat(chat, true);
    } catch (cause) { setError(errorMessage(cause)); } finally { setSaving(false); }
  };
  const openMemorySource = async (source: MemorySource) => {
    if (!teamId) return;
    try {
      const saved = chats.find(chat => chat.id === source.sourceChatId) ??
        (await request({ type: "team_history", scope: project, teamId, chatId: source.sourceChatId }) as TeamHistory).chat;
      if (currentTeam.current !== teamId || !saved.private) return;
      setChats(current => current.some(chat => chat.id === saved.id) ? current : [saved, ...current]);
      switchChat(saved);
      setSourceJump(source);
    } catch (cause) { setError(errorMessage(cause)); }
  };
  const openReport = ({ chat, messageId }: TeamReportOpen, turn?: string) => {
    reportDestination.current = chat;
    setChats(current => chat.teamId === teamId && current.some(entry => entry.id === chat.id)
      ? current.map(entry => entry.id === chat.id ? chat : entry) : [chat, ...(chat.teamId === teamId ? current : [])]);
    setTeamId(chat.teamId);
    switchChat(chat);
    if (turn) setReportFollowOn({ chatId: chat.id, turn });
    else setSourceJump({ id: messageId, sourceChatId: chat.id, sourceMessageId: messageId });
    onReportVisit?.();
  };
  const inbox = <TeamReportInbox project={project} connected={connected} request={request} onOpen={openReport}
    requestedReport={requestedReport ?? (externalReport?.chatId === chatId ? externalReport : undefined)} openRequest={reportOpenRequest}
    onDismiss={() => { setRequestedReport(undefined); onReportDismiss?.(); }} />;
  const setMember = (member: TeamRole) => setDraft(current => member.id === "main"
    ? { ...current, main: member }
    : { ...current, roles: current.roles.map(item => item.id === member.id ? member : item) });

  const benchmark = async (model: TeamModel) => {
    if (!teamId || measuring) return;
    setError(""); setMeasuring(true);
    try {
      const { reports } = await request({ type: "desktop_material_benchmark", teamId, model: { provider: model.provider, id: model.id }, confirmed: true }, 48000) as { reports: MaterialEvidence[] };
      setMeasurements(current => ({ ...current, [modelKey(model)]: reports }));
    } catch (error) { setError(errorMessage(error)); }
    finally { setMeasuring(false); }
  };

  const navigation = <aside className="team-controls" aria-label="团队与会话" data-chat-open={!!chatId && !editor} data-expanded={navigationExpanded}>
      {!reportTarget && inbox}
      {!desktop && <header className="team-side-heading"><strong>团队工作台</strong>
        <button className="team-navigation-toggle" type="button" aria-expanded={navigationExpanded} aria-controls="team-navigation"
          onClick={() => setNavigationExpanded(current => !current)}>会话与成员</button>
        <button className="team-new-button" type="button" onClick={() => edit("new")} disabled={!connected || saving}>新建团队</button>
      </header>}
      <div id="team-navigation" className="team-navigation">
      {index.teams.length > 0 && <label className={desktop ? "team-switcher" : undefined}>{!desktop && "当前团队"}<select aria-label="当前团队" value={teamId ?? ""} disabled={!connected || saving} onChange={event => select(event.target.value)}>
        {!teamId && <option value="">选择团队</option>}{index.teams.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>{desktop && <ChevronDown size={14} aria-hidden="true" />}</label>}
      {team && <>
        {!desktop && <div className="team-side-heading"><h2>发给谁</h2><button type="button" onClick={() => edit("edit")} disabled={!connected || saving}>团队配置</button></div>}
        <div className="team-side-heading"><h2>{desktop ? activeChat?.private ? "本角色私聊" : "团队群聊" : activeChat?.private ? "私聊记录" : "群聊记录"}</h2><button type="button" onClick={() => void openChat(roster.some(member => member.id === role) ? role : "main", true, !!activeChat?.private)}
          disabled={!connected || saving || loadingChats} aria-label="新会话" title="新会话">{desktop ? <Plus size={15} aria-hidden="true" /> : "新会话"}</button></div>
        {visibleChats.length > 0 && <>
          <nav className="team-history-list" aria-label="历史会话">
            {visibleChats.filter(chat => !chat.archived).map(chat => <button key={chat.id} type="button"
              aria-current={chat.id === chatId ? "true" : undefined} onClick={() => switchChat(chat, true)} title={chat.title}>
              <strong>{chat.pinned ? "★ " : ""}{chat.title}</strong>{!desktop && <small>{!chat.private ? "群聊" : "私聊 · " + (roster.find(member => member.id === chat.role)?.name ?? "历史角色")}</small>}
            </button>)}
            {visibleChats.some(chat => chat.archived) && <details className="team-archived"><summary>已归档</summary>
              {visibleChats.filter(chat => chat.archived).map(chat => <button key={chat.id} type="button"
                aria-current={chat.id === chatId ? "true" : undefined} onClick={() => switchChat(chat, true)}>{chat.title}</button>)}
            </details>}
          </nav>
          <label className="team-history-picker">历史会话<select value={chatId} onChange={event => {
            const selected = chats.find(chat => chat.id === event.target.value);
            if (selected) switchChat(selected);
          }}><option value="">选择会话</option>{visibleChats.map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}</select></label>
        </>}
        <details className="team-member-picker" open={desktop ? true : undefined}><summary>{desktop ? "成员私聊" : "群聊与成员私聊"}</summary>
        <nav className="team-members" aria-label="选择对话成员">
          {(!desktop || !activeChat || activeChat.private) && <button type="button" aria-pressed={!!activeChat && !activeChat.private} onClick={() => void openChat("main")} disabled={!connected || saving || loadingChats}>
            <TeamIdentity identity={{ name: "团队群聊", kind: "group" }} />
          </button>}
          {roster.map(member => <button key={member.id} type="button" aria-label={"私聊 " + member.name}
            aria-current={desktop && role === member.id && activeChat?.private ? "page" : undefined}
            aria-pressed={desktop ? undefined : role === member.id && !!activeChat?.private}
            onClick={() => void openChat(member.id, false, true)} disabled={!connected || saving || loadingChats}>
            <TeamIdentity identity={{ name: member.name, roleId: member.id }} research={!!team.rolePreset} />
            {desktop ? modelsLoaded && member.model.id && !modelReady(member) &&
              <small className="team-member-unavailable" title="模型不在本机可用列表">缺配置</small>
              : <small>{member.model.provider} / {member.model.id}{modelReady(member) ? "" : "（不在本机可用列表）"}</small>}
          </button>)}
        </nav></details>
      </>}
      {index.researchPack && !desktop && <button type="button" className="team-template-open" disabled={!connected}
        onClick={() => { setEditor("template"); setNavigationExpanded(false); }}>深度学习实验组模板</button>}
      <details className="team-provider-links"><summary>{desktop ? "团队管理" : "模型与连接"}</summary>
        <small>{models.length ? "已配置 · " + providers + " 家厂商 / " + models.length + " 个可选模型" : "还没有可选模型"}</small>
        <div className="team-actions">
          {desktop && <button type="button" onClick={() => edit("new")} disabled={!connected || saving}>新建团队</button>}
          {desktop && team && <button type="button" onClick={() => edit("edit")} disabled={!connected || saving}>团队配置</button>}
          {desktop && index.researchPack && <button type="button" className="team-template-open" disabled={!connected}
            onClick={() => { setEditor("template"); onDesktopNavigate?.(); }}>深度学习实验组模板</button>}
          <button type="button" onClick={event => onOpenProviders("accounts", event.currentTarget)}>授权账号</button>
          <button type="button" onClick={event => onOpenProviders("models", event.currentTarget)}>添加 API 供应商</button>
        </div>
      </details>
      {!editor && error && <p role="alert">{error}</p>}
      </div>
    </aside>;

  return <section className={desktop ? "team-workspace team-workspace-native" : "team-workspace"}>
    {reportTarget && createPortal(inbox, reportTarget)}
    {desktop ? navigationTarget && createPortal(navigation, navigationTarget) : navigation}
    {editor === "template" && index.researchPack ? <ResearchTemplate pack={index.researchPack} models={models}
      connected={connected} onClose={closeEditor} onOpenProviders={onOpenProviders}
      install={async selections => {
        const result = await request({ scope: project, type: "team_install_template", templateId: index.researchPack!.id, models: selections }) as { team: Team; chat: TeamChat };
        await refresh();
        setTeamId(result.team.id);
        setChatId(result.chat.id);
        setChats([result.chat]);
        closeEditor();
      }} /> : editor ? <div className="team-editor">
      <header><div><h2>{editor === "new" ? "新建团队" : "团队配置"}</h2><p>给主 Agent 和每位角色选择一个厂商和模型。</p></div>
        <button type="button" onClick={closeEditor} disabled={saving}>{chatId ? "返回聊天" : "关闭"}</button></header>
      <div className="team-setup-note">
        <strong>{models.length ? "已配置 " + models.length + " 个可选模型" : "先连接模型供应商"}</strong>
        <p>已有支持的登录账号，通过「授权账号」完成官方授权。有 API Key 的厂商，用「添加 API 供应商」填写 API 类型、Base URL 和模型 ID。</p>
        <p className="team-model-editor-note">模型检查使用本机配置。只有点击「测试连接」才向该厂商发送固定短请求，可能消耗少量额度。</p>
        <div className="team-actions"><button type="button" onClick={event => onOpenProviders("accounts", event.currentTarget)}>授权账号</button>
          <button type="button" onClick={event => onOpenProviders("models", event.currentTarget)}>添加 API 供应商</button></div>
      </div>
      <form onSubmit={event => void save(event)}>
        <div className="team-editor-grid">
          <label>团队名称<input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label>团队知识库<select disabled={!!draft.rolePreset} value={draft.libraryId ?? ""} onChange={event => setDraft({ ...draft, libraryId: event.target.value || null })}>
            <option value="">不绑定知识库</option>{index.libraries.map(library => <option key={library.id} value={library.id}>{library.name}</option>)}
          </select></label>
          {roles(draft).map((member, i) => <fieldset key={member.id}>
            <legend>{i === 0 ? "主 Agent" : "角色 " + i}</legend>
            <label>显示名称<input required maxLength={80} value={member.name} onChange={event => setMember({ ...member, name: event.target.value })} /></label>
            {i > 0 && <label>科研角色<select disabled={!!draft.rolePreset} value={member.profile} onChange={event => setMember({ ...member, profile: event.target.value })}>
              {index.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </select></label>}
            {i > 0 && ["paper-analyst", "experiment-designer", "independent-reviewer"].includes(member.profile ?? "") &&
              <label className="team-inline"><input type="checkbox" aria-label={member.name + " 按能力分配"} checked={automatic(member)}
                onChange={event => {
                  const autoRoleIds = material.autoRoleIds.filter(id => id !== member.id);
                  if (event.target.checked) autoRoleIds.push(member.id);
                  setDraft({ ...draft, roles: draft.roles.map(role => role.id === member.id ? { ...role, model: blankModel } : role),
                    materialResearch: { ...material, autoRoleIds } });
                }} />资料研究按能力分配</label>}
            <label>厂商 / 模型<select required={!automatic(member)} disabled={automatic(member)} aria-label={i === 0 ? "主 Agent 模型" : "角色 " + i + " 模型"} value={modelKey(member.model)} onChange={event => {
              const next = models.find(option => modelKey(option) === event.target.value);
              setMember({ ...member, model: next ?? blankModel });
            }}>
              <option value="">选择厂商 / 模型</option>
              {member.model.id && !modelReady(member) && <option value={modelKey(member.model)}>{member.model.provider} / {member.model.id}（不在本机可用列表）</option>}
              {models.map(option => <option key={modelKey(option)} value={modelKey(option)}>{option.provider} / {option.name || option.id} · {option.id}</option>)}
            </select></label>
            {automatic(member) ? <small>进入资料研究后按合成测评选择，其他流程需要手动绑定。</small> : <ModelReadinessRow member={member} checks={modelChecks} />}
            {!draft.rolePreset && index.researchPack && <details className="team-role-skill-choices"><summary>只读技能 · {member.skillIds?.length ?? 0}</summary>
              {index.researchPack.skills.map(skill => <label className="team-inline" key={skill.id}>
                <input type="checkbox" checked={member.skillIds?.includes(skill.id) ?? false}
                  disabled={!member.skillIds?.includes(skill.id) && (member.skillIds?.length ?? 0) >= 3}
                  onChange={event => setMember({ ...member, skillIds: event.target.checked
                    ? [...(member.skillIds ?? []), skill.id] : (member.skillIds ?? []).filter(id => id !== skill.id) })} />{skill.title}
              </label>)}
            </details>}
            {!draft.rolePreset && i > 0 && draft.roles.length > 2 && <button type="button" onClick={() => setDraft({ ...draft, roles: draft.roles.filter(item => item.id !== member.id),
              materialResearch: draft.materialResearch && { ...material, autoRoleIds: material.autoRoleIds.filter(id => id !== member.id) } })}>移除配置中的角色</button>}
          </fieldset>)}
        </div>
        <details className="material-benchmark-settings">
          <summary>资料研究的候选与合成测评</summary>
          <p>允许的候选可在逐次确认后收到选定摘录。测评只向本机模拟服务发送合成题，每个模型 8 题。先保存候选，再回来测评。</p>
          {models.map(model => {
            const key = modelKey(model);
            const settings = material.models.find(item => modelKey(item) === key);
            const persisted = team?.materialResearch?.models.some(item => modelKey(item) === key);
            const update = (value?: typeof settings) => {
              const list = material.models.filter(item => modelKey(item) !== key);
              if (value) list.push(value);
              setDraft({ ...draft, materialResearch: { ...material, models: list } });
            };
            return <div key={key}><label className="team-inline"><input type="checkbox" checked={!!settings}
              aria-label={"允许候选 " + model.provider + " / " + model.id}
              onChange={event => update(event.target.checked ? { provider: model.provider, id: model.id } : undefined)} />
              {model.provider} / {model.id}</label>
              {settings && <label>输入与输出的较高单价（USD/百万 token）<input type="number" min="0" step="any" value={settings.price?.inputPerMillion ?? ""}
                onChange={event => { const price = event.target.valueAsNumber; update({ ...settings,
                  price: Number.isFinite(price) ? { currency: "USD", inputPerMillion: price, outputPerMillion: price } : undefined }); }} /></label>}
              {settings && persisted && <button type="button" disabled={!connected || measuring} onClick={() => void benchmark(model)}
                aria-label={"运行合成测评 " + model.provider + " / " + model.id}>运行合成测评</button>}
              {measurements[key]?.map(row => <small key={row.suite}>{row.suite === "citations" ? "引用" : "审查"} 本机模拟 · {row.version ?? "版本未知"} · {row.quality} 分 · {row.successful}/{row.samples} 样本有效</small>)}
            </div>;
          })}
          <label>质量接近时<select value={material.tieBreak ?? ""} onChange={event => setDraft({ ...draft, materialResearch: { ...material,
            tieBreak: (event.target.value || undefined) as MaterialResearchConfig["tieBreak"] } })}>
            <option value="">手动选择</option><option value="price">较低的已配置单价</option><option value="latency">较低的实测耗时</option>
          </select></label>
          <label>单价上限（USD/百万 token，可选）<input type="number" min="0" step="any" value={material.maxUsdPerMillion ?? ""}
            onChange={event => { const value = event.target.valueAsNumber; setDraft({ ...draft,
              materialResearch: { ...material, maxUsdPerMillion: Number.isFinite(value) ? value : undefined } }); }} /></label>
        </details>
        {error && <p role="alert">{error}</p>}
        <footer className="team-actions">
          <button className="primary" disabled={!connected || saving || !canSave}>{editor === "new" ? "创建团队" : "保存团队"}</button>
          {!draft.rolePreset && draft.roles.length < 7 && <button type="button" onClick={() => setDraft({ ...draft, roles: [...draft.roles,
            { id: crypto.randomUUID(), name: "", profile: "reviewer", model: blankModel }] })}>添加角色</button>}
          {editor === "edit" && <small>保存后新会话使用新配置。已有会话和任务重试沿用原厂商与模型 ID。</small>}
        </footer>
      </form>
    </div> : teamId && chatId
      ? <TeamConversation key={chatId} project={project} teamId={teamId} chatId={chatId} title={activeChat?.title}
          connected={connected} request={request} refreshChats={refreshChats} desktop={desktop}
          headingTarget={headingTarget} runCenterOpen={runCenterOpen} models={models} drafts={drafts} privateDrafts={privateDrafts ?? fallbackPrivateDrafts.current} expandedMessages={expandedMessages}
          readingPositions={readingPositions.current} sourceJump={sourceJump}
          modelChecks={modelChecks} onEditTeam={() => edit("edit")}
          onOpenModelSettings={trigger => onOpenProviders("models", trigger)}
          onMaterialRun={turn => setReportFollowOn({ chatId, turn })}
          workflowTarget={workflowTarget?.chatId === chatId && workflowTarget.teamId === teamId ? workflowTarget.turn : undefined}
          onWorkflowOpened={onWorkflowOpened}
          acceptedReportTurn={reportFollowOn?.chatId === chatId ? reportFollowOn.turn : undefined}
          onReviewReport={id => setRequestedReport({ id })}
          onMemorySource={source => void openMemorySource(source)}
          onOpenGroup={() => void openChat("main")}
          onOpenMember={id => void openChat(id, false, true)}
          onSessionUpdate={async () => { await refreshChats(); onDesktopVisit?.({ kind: "team", project, teamId, chatId }); }}
          onStartWithModels={async (chosenRole, selections) => {
            const chat = await request({ type: "team_new_chat", scope: project, teamId, role: chosenRole, models: selections, ...(activeChat?.private ? { private: true } : {}) }) as TeamChat;
            setChats(current => [chat, ...current]);
            switchChat(chat);
          }} webSearchAvailable={!!index.webSearchAvailable} />
      : <div className="team-empty"><div>
        <h2 ref={emptyHeading} tabIndex={desktop ? -1 : undefined}>{team ? team.name : desktop ? "开始团队会话" : "让团队一起讨论"}</h2>
        <p>{team ? "成员会按顺序发言，后发言的人可以回应前面的观点。主 Agent 最后汇总。" : "创建团队，给每位成员选择模型，然后发给全队或直接找一位角色。"}</p>
        <div className="team-empty-actions">
        {desktop && !team && !models.length && <button className="primary" type="button" disabled={!connected}
          onClick={event => onOpenProviders("models", event.currentTarget)}>配置模型</button>}
        <button className={desktop && !team && !models.length ? "" : "primary"} type="button" disabled={!connected || saving || loadingChats} onClick={() => team ? void openChat("main") : edit("new")}>
          {team ? "开始全队讨论" : "新建团队"}
        </button>
        {index.researchPack && !team && <button className="team-template-open" type="button" disabled={!connected}
          onClick={() => setEditor("template")}>深度学习实验组模板</button>}
        </div>
      </div></div>}
  </section>;
}

function TeamMessageBody({ id, expanded, onToggle, children }: {
  id: string; expanded: boolean; onToggle: () => void; children: ReactNode;
}) {
  const content = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => {
      if (element.offsetWidth === 0) return;
      const style = getComputedStyle(element);
      const lineHeight = Number.parseFloat(style.lineHeight);
      const lines = Number.parseInt(style.getPropertyValue("--team-preview-lines"), 10);
      setOverflows(element.getBoundingClientRect().height > lines * lineHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <>
    <p id={id} className="team-message-preview" data-expanded={expanded}><span ref={content}>{children}</span></p>
    {overflows && <button type="button" className="team-reply-button team-message-toggle" aria-controls={id}
      aria-expanded={expanded} onClick={onToggle}>{expanded ? "收起" : "展开全文"}</button>}
  </>;
}

function TeamConversation({ project, teamId, chatId, title, connected, request, refreshChats, webSearchAvailable, desktop, headingTarget, runCenterOpen, models, drafts, privateDrafts, expandedMessages, readingPositions, sourceJump, workflowTarget, onWorkflowOpened, acceptedReportTurn, onReviewReport, onMemorySource, onOpenGroup, onSessionUpdate, onStartWithModels, onOpenMember, modelChecks, onEditTeam, onOpenModelSettings, onMaterialRun }: {
  onMaterialRun: (turn: string) => void;
  project: string; teamId: string; chatId: string; title?: string; connected: boolean; request: Request; refreshChats: () => Promise<void>; webSearchAvailable: boolean; desktop: boolean; models: ModelInfo[];
  headingTarget?: HTMLDivElement | null;
  runCenterOpen?: boolean;
  drafts?: TeamDraftCache;
  privateDrafts: PrivateDraftCache;
  expandedMessages: Set<string>;
  readingPositions: Map<string, string>;
  sourceJump?: MemorySource;
  workflowTarget?: string;
  onWorkflowOpened?: () => void;
  acceptedReportTurn?: string;
  onReviewReport: (id: string) => void;
  onMemorySource: (source: MemorySource) => void;
  onOpenGroup: () => void;
  onSessionUpdate: () => Promise<void>;
  onOpenMember: (role: string) => void;
  modelChecks: TeamModelChecks;
  onEditTeam: () => void;
  onOpenModelSettings: (trigger: HTMLButtonElement) => void;
  onStartWithModels: (role: string, selections: { role: string; model: TeamModel }[]) => Promise<void>;
}) {
  const [materialOpen, setMaterialOpen] = useState(false);
  const materialEntry = useRef<HTMLButtonElement>(null);
  const [showCompanion, setShowCompanion] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const sessionMenu = useRef<HTMLDivElement>(null);
  const [showModelChecks, setShowModelChecks] = useState(false);
  const modelCheckTrigger = useRef<HTMLButtonElement>(null);
  const closeModelChecks = () => {
    setShowModelChecks(false);
    requestAnimationFrame(() => modelCheckTrigger.current?.focus());
  };
  const [history, setHistory] = useState<TeamHistory | null>(null);
  const [stream, setStream] = useState<DialogueSnapshot>();
  const streamCursor = useRef<DialogueSnapshot | undefined>(undefined);
  const draftKey = JSON.stringify(["team", project, teamId, chatId]);
  const privateChat = !!history?.chat.private;
  const [publicText, restorePublicText] = useState(() => drafts?.get(draftKey)?.text ?? "");
  const publicDraft = useDesktopDraft(desktop && history && !privateChat ? draftKey : "", connected, request, restorePublicText);
  const privateDraft = usePrivateDraft(privateChat ? draftKey : "", desktop, connected, request, privateDrafts);
  const { explicitEvidence, keepEvidencePrivate, reviewRequired } = privateDraft.draft;
  const text = privateChat ? privateDraft.draft.text : publicText;
  const draftStatus = privateChat ? privateDraft : publicDraft;
  const currentText = useRef(publicText);
  currentText.current = publicText;
  const setText = (value: string) => {
    if (privateChat) { privateDraft.change({ text: value }); return; }
    currentText.current = value;
    restorePublicText(value);
    publicDraft.change(value);
  };
  useEffect(() => {
    if (!drafts || !history || privateChat) return;
    drafts.delete(draftKey);
    if (publicText) drafts.set(draftKey, { text: publicText });
    if (drafts.size > 24) drafts.delete(drafts.keys().next().value!);
  }, [draftKey, drafts, !!history, privateChat, publicText]);
  const [inspect, setInspect] = useState(false);
  const [tab, setTab] = useState<"members" | "tasks" | "sources" | "approvals" | "memory" | "evidence">(desktop ? "tasks" : "members");
  const [moreOpen, setMoreOpen] = useState(false);
  const [sourceMessage, setSourceMessage] = useState<string>();
  const [patchMessage, setPatchMessage] = useState<string>();
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const detailNav = useRef<HTMLElement>(null);
  const [quote, setQuote] = useState<TeamMessage>();
  const [handoff, setHandoff] = useState<TeamHandoff>();
  const [loadingHandoff, setLoadingHandoff] = useState(false);
  const [memoryMessage, setMemoryMessage] = useState<TeamMessage>();
  const [memoryVersion, setMemoryVersion] = useState(0);
  const [memoryRecipient, setMemoryRecipient] = useState("");
  const [peerId, setPeer] = useState("");
  const [peerOptions, setPeerOptions] = useState(false);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [activity, setActivity] = useState<WorkflowEvent[]>([]);
  const cursor = useRef({ turn: "", seq: 0 });
  const draftInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = draftInput.current;
    if (!drafts || !history || privateChat || !field) return;
    // Keep the selection local to this draft. Navigation still owns keyboard focus.
    const saved = drafts.get(draftKey);
    if (saved?.selection && saved.text === field.value) field.setSelectionRange(...saved.selection);
    return () => {
      const entry = drafts.get(draftKey);
      if (entry?.text === field.value) {
        entry.selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
      }
    };
  }, [draftKey, drafts, !!history, privateChat]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    if (!menuOpen) return;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !sessionMenu.current?.contains(event.target)) {
        setMenuOpen(false);
        setRenaming(false);
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [menuOpen]);
  const [titleDraft, setTitleDraft] = useState("");
  const [managing, setManaging] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [skillPanel, setSkillPanel] = useState(false);
  const [modelChoices, setModelChoices] = useState<Record<string, string>>();
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(0);
  const lastFind = useRef("");
  const [searchResult, setSearchResult] = useState<TeamSearchResult>();
  const [searchError, setSearchError] = useState(false);
  const [, refreshFolds] = useState(0);
  const [seek, setSeek] = useState<{ id: string; match?: boolean }>();
  const [historical, setHistorical] = useState<TeamHistoryPage>();
  const [pageError, setPageError] = useState("");
  const [pageLoading, setPageLoading] = useState(false);
  const pageRequest = useRef(0);
  const findInput = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [publicKeywords, setPublicKeywords] = useState("");
  const publicQuery = publicKeywords.trim();
  const [target, setTarget] = useState("discussion");
  const [reviewerChoice, setReviewer] = useState("");
  const [workerChoices, setWorkers] = useState<string[]>();
  const [previousWorkflow, setPreviousWorkflow] = useState<ResearchWorkflow>();
  const [patchOptions, setPatchOptions] = useState(false);
  const [acceptedTurn, setAcceptedTurn] = useState<string>();
  const [historyError, setHistoryError] = useState(false);
  const historyRead = useRef(0);
  const [fileInput, setFiles] = useState("");
  const [revision, setRevision] = useState<TeamPatch | null>(null);
  const [rebase, setRebase] = useState(false);
  const paths = fileInput.split("\n").map(path => path.trim()).filter(Boolean);
  const needsConsent = paths.length > 0 || Boolean(revision);
  const [shareFile, setShareFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const key = { scope: project, teamId, chatId };
  const load = useCallback(async () => {
    const sequence = ++historyRead.current;
    try {
      const result = await request({ type: "team_history", scope: project, teamId, chatId }, 6000) as TeamHistory;
      if (sequence !== historyRead.current) return;
      setHistory(result);
      setHistoryError(false);
      setAcceptedTurn(turn => result.messages.some(message => message.turn === turn) ? undefined : turn);
    } catch {
      if (sequence === historyRead.current) setHistoryError(true);
    }
  }, [chatId, project, request, teamId]);
  const archived = Boolean(history?.chat.archived);
  const active = history?.active ?? false;
  const updateLabel = async (operation: "rename" | "pin" | "archive", value: string | boolean) => {
    setManaging(true); setError("");
    try {
      await request({ ...key, type: "team_chat_label", operation, value });
      setRenaming(false); setMenuOpen(false);
      await load();
      await onSessionUpdate();
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setManaging(false); }
  };
  const savedDialogue = history?.dialogue;
  const liveDialogue = stream && (!savedDialogue || (stream.turn === savedDialogue.turn && stream.version > savedDialogue.version))
    ? stream : savedDialogue;
  const messages = (historical ?? history)?.messages.filter(message => message.kind !== "progress") ?? [];
  const completedReplies = history?.messages.filter(message => ["answer", "discussion", "delegate", "report"].includes(message.kind)).map(message => message.id);
  const rememberAnchor = useCallback((id?: string) => {
    if (id) {
      if (readingPositions.size >= 100 && !readingPositions.has(draftKey)) readingPositions.delete(readingPositions.keys().next().value!);
      readingPositions.set(draftKey, id);
    } else readingPositions.delete(draftKey);
  }, [readingPositions, draftKey]);
  const { transcript, away, unread, readHere, jumpToLatest, onScroll, jumpTo } = useTeamReading(completedReplies, !!historical, rememberAnchor);
  const draftMessage = liveDialogue?.draft;
  if (!historical && draftMessage?.text && !messages.some(message => message.id === draftMessage.id)) messages.push(draftMessage);
  const find = teamFindMatches(messages, query);
  const hit = searchResult && "id" in searchResult ? searchResult : undefined;
  const firstOccurrence = hit ? find.byMessage.get(hit.id)?.find(part => part.match !== undefined)?.match : undefined;
  const highlight = hit && firstOccurrence !== undefined ? firstOccurrence + hit.occurrence : undefined;
  const visible = useRef({ messages, history });
  visible.current = { messages, history };
  const setExpanded = useCallback((id: string, expanded: boolean) => {
    const key = JSON.stringify([draftKey, id]);
    if (expandedMessages.has(key) === expanded) return;
    if (expanded) {
      if (expandedMessages.size >= 1000) {
        const oldest = expandedMessages.values().next().value;
        if (oldest !== undefined) expandedMessages.delete(oldest);
      }
      expandedMessages.add(key);
    } else expandedMessages.delete(key);
    refreshFolds(version => version + 1);
  }, [draftKey, expandedMessages]);
  const moveFind = (direction: number) => {
    if (!hit) return;
    if (hit.total === 1) {
      void reveal(hit.id, true);
      return;
    }
    pageRequest.current++;
    setPageLoading(false);
    setFound(position => (position + direction + hit.total) % hit.total);
  };
  const handledReportTurn = useRef<string>(undefined);
  const changeFind = (value: string) => {
    pageRequest.current++;
    lastFind.current = "";
    setPageLoading(false);
    setQuery(value); setFound(0); setSearchResult(undefined); setSearchError(false);
  };
  useEffect(() => {
    if (handledReportTurn.current === acceptedReportTurn) return;
    if (!acceptedReportTurn) return;
    handledReportTurn.current = acceptedReportTurn;
    setAcceptedTurn(acceptedReportTurn);
    pageRequest.current++;
    setPageLoading(false); setPageError(""); setHistorical(undefined);
    jumpToLatest();
    void load();
  }, [acceptedReportTurn, jumpToLatest, load]);
  const readPage = useCallback(async (direction: "before" | "after" | "around", cursor: string) => {
    const sequence = ++pageRequest.current;
    setPageLoading(true); setPageError("");
    try {
      const page = await request({ type: "team_history_page", scope: project, teamId, chatId, direction, cursor }, 6000) as TeamHistoryPage;
      if (sequence !== pageRequest.current) return;
      setHistorical(page);
      return page;
    } catch (cause) {
      if (sequence === pageRequest.current) setPageError(errorMessage(cause));
    } finally {
      if (sequence === pageRequest.current) setPageLoading(false);
    }
  }, [chatId, project, request, teamId]);
  const reveal = useCallback(async (id: string, match: boolean, expand = true) => {
    const sequence = ++pageRequest.current;
    setPageLoading(false); setPageError("");
    if (!visible.current.messages.some(message => message.id === id)) {
      if (visible.current.history?.messages.some(message => message.id === id)) setHistorical(undefined);
      else if (!await readPage("around", id) || sequence + 1 !== pageRequest.current) return;
    }
    if (expand) setExpanded(id, true);
    setSeek({ id, match });
  }, [readPage, setExpanded]);
  const restoredAnchor = useRef(false);
  const openedSource = useRef<MemorySource>(undefined);
  const historyReady = history !== null;
  useEffect(() => {
    if (!historyReady || !connected) return;
    if (sourceJump?.sourceChatId === chatId && sourceJump !== openedSource.current) {
      openedSource.current = sourceJump;
      restoredAnchor.current = true;
      void reveal(sourceJump.sourceMessageId, false);
    } else if (!restoredAnchor.current) {
      restoredAnchor.current = true;
      const id = readingPositions.get(draftKey);
      if (id) void reveal(id, false, false);
    }
  }, [chatId, connected, draftKey, historyReady, readingPositions, reveal, sourceJump]);
  const goLatest = () => {
    pageRequest.current++;
    setPageLoading(false); setPageError(""); setHistorical(undefined);
    jumpToLatest();
  };
  const pageBy = async (direction: "before" | "after", cursor: string) => {
    const page = await readPage(direction, cursor);
    const first = page?.messages.find(message => message.kind !== "progress");
    if (first) setSeek({ id: first.id });
  };

  useEffect(() => {
    if (!desktop || !headingTarget) return;
    const listener = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing
        || event.key.toLowerCase() !== DEFAULT_APP_KEYBINDINGS.findConversation.key || event.defaultPrevented
        || document.querySelector("dialog[open], [aria-modal=true]")) return;
      event.preventDefault();
      if (window.matchMedia("(max-width: 1040px)").matches) setInspect(false);
      setFindOpen(true);
      requestAnimationFrame(() => findInput.current?.focus());
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [desktop, headingTarget]);
  const latestPersisted = history?.messages.at(-1)?.id;
  useEffect(() => {
    if (!findOpen || !query.trim() || !connected) { lastFind.current = ""; return; }
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const result = await request({ type: "team_search_history", scope: project, teamId, chatId, query, position: found }, 6000) as TeamSearchResult;
        if (!current) return;
        setSearchResult(result); setSearchError(false);
        const requested = JSON.stringify([query, found]);
        if ("id" in result && lastFind.current !== requested) {
          lastFind.current = requested;
          void reveal(result.id, true);
        }
      } catch {
        if (current) setSearchError(true);
      }
    }, 160);
    return () => { current = false; clearTimeout(timer); };
  }, [findOpen, found, query, latestPersisted, connected, request, project, teamId, chatId, reveal]);
  useLayoutEffect(() => {
    const row = seek && document.getElementById("team-entry-" + seek.id);
    if (row) jumpTo((seek.match && row.querySelector('[data-find-current="true"]')) || row, seek.match ? "center" : "start");
  }, [seek, jumpTo]);
  const evidenceDraft = privateChat && (explicitEvidence || keepEvidencePrivate || isEvidenceRequest(text));
  const evidencePrivateByText = evidenceDraft && isPrivateEvidence(text);
  const evidenceStaysPrivate = evidenceDraft && (evidencePrivateByText || keepEvidencePrivate);
  const mainChat = !!history && !privateChat;
  const structured = !!history?.chat.snapshot.rolePreset;
  const roster = history ? roles(history.chat.snapshot) : [];
  const mention = mainChat && !needsConsent && text.startsWith("@")
    ? [...roster].sort((a, b) => b.name.length - a.name.length).find(role =>
      text.slice(1, role.name.length + 1) === role.name && /^\s/.test(text.slice(role.name.length + 1))) : undefined;
  const mentioning = !!mainChat && !needsConsent && text.startsWith("@") && !mention;
  const matches = mentioning ? roster.filter(role => role.name.toLowerCase().startsWith(text.slice(1).trim().toLowerCase())) : [];
  const body = mention ? text.slice(mention.name.length + 1).trimStart() : text;
  const recipient = mainChat && !needsConsent ? mention ?? roster.find(role => target === "role/" + role.id) : undefined;
  const peer = recipient ? roster.find(role => role.id === peerId && role.id !== recipient.id) : undefined;
  const memoryAvailable = !!recipient && !peer && !searchOpen;
  const useRoleMemory = memoryAvailable && memoryRecipient === recipient.id;
  const discuss = mainChat && !recipient && target === "discussion" && !needsConsent;
  const workflow = mainChat && !recipient && target === "workflow" && !needsConsent;
  const reviewMembers = history?.chat.snapshot.roles.filter(role => role.profile === "independent-reviewer") ?? [];
  const workers = history?.chat.snapshot.roles.filter(role => role.profile !== "independent-reviewer") ?? [];
  const reviewerId = reviewerChoice || reviewMembers[0]?.id || "";
  const workerIds = workerChoices ?? workers.slice(0, 6).map(role => role.id);
  const showingPreviousWorkflow = !!previousWorkflow && previousWorkflow.turn !== history?.workflow?.turn;
  const displayedWorkflow = showingPreviousWorkflow ? previousWorkflow : history?.workflow;
  const delegate = mainChat && !recipient && target === "delegate";
  useEffect(() => {
    if (!connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await load();
      if (current) timer = setTimeout(() => void poll(), active || acceptedTurn ? 450 : 1800);
    };
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, [acceptedTurn, active, connected, load]);

  useEffect(() => {
    if (!connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const before = streamCursor.current;
        const snapshot = await request({ type: "team_dialogue_stream", scope: project, teamId, chatId,
          ...(before ? { turn: before.turn, version: before.version } : {}) }, 6000) as DialogueSnapshot | null;
        if (!current) return;
        if (snapshot) {
          streamCursor.current = snapshot;
          if (snapshot.completed !== (before?.completed ?? 0) || snapshot.status !== "running") await load();
          if (current) setStream(snapshot);
        }
      } catch { /* Reconnection starts a new poll with the last version. */ }
      if (current) timer = setTimeout(() => void read(), active || acceptedTurn ? 300 : 1400);
    };
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [acceptedTurn, active, chatId, connected, load, project, request, teamId]);

  const activityTurn = displayedWorkflow?.turn;
  useEffect(() => {
    if (!connected || !activityTurn) return;
    if (cursor.current.turn !== activityTurn) { cursor.current = { turn: activityTurn, seq: 0 }; setActivity([]); }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const batch = await request({ type: "team_workflow_events", scope: project, teamId, chatId,
          turn: activityTurn, after: cursor.current.seq }, 6000) as WorkflowEvent[];
        if (!live) return;
        if (batch.length) {
          cursor.current.seq = batch[batch.length - 1].seq;
          setActivity(previous => [...previous, ...batch].slice(-120));
        }
      } catch { /* The same cursor is used after reconnect. */ }
      if (live) timer = setTimeout(() => void poll(), active ? 500 : 1800);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [activityTurn, active, chatId, connected, project, request, teamId]);
  const control = async (action: WorkflowAction) => {
    const run = history?.workflow;
    if (run?.epoch === undefined || workflowBusy) return;
    setWorkflowBusy(true); setError("");
    try { await request({ ...key, type: "team_workflow_control", turn: run.turn, epoch: run.epoch, action }); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { await load(); setWorkflowBusy(false); }
  };
  const chooseMention = (role: TeamRole) => {
    setTarget("role/" + role.id); setPeer(""); setPatchOptions(false); setText("@" + role.name + " ");
    draftInput.current?.focus();
  };
  const startQuote = (message: TeamMessage) => {
    setQuote(message); setTarget("role/" + (message.roleId ?? "main"));
    setPeer(""); setPatchOptions(false); setFiles(""); setShareFile(false); setRevision(null);
    draftInput.current?.focus();
  };
  const startHandoff = async (message: TeamMessage) => {
    setLoadingHandoff(true); setError("");
    try {
      setHandoff(await request({ ...key, type: "team_handoff_preview", messageId: message.id }) as TeamHandoff);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setLoadingHandoff(false); }
  };
  const confirmHandoff = async (ticket: string, recipientId: string, text: string) => {
    const { turn } = await request({ ...key, type: "team_handoff", ticket, recipientId, text, confirmed: true }) as { turn: string };
    setAcceptedTurn(turn);
    setHandoff(undefined);
    goLatest();
    await load();
    void refreshChats().catch(() => {});
  };
  useLayoutEffect(() => {
    if (desktop && inspect) {
      detailNav.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }, [desktop, inspect, tab]);
  const openTasks = () => { setTab("tasks"); setInspect(true); };
  const closeDetails = (restoreFocus = false) => {
    setInspect(false);
    if (restoreFocus) detailTrigger.current?.focus({ preventScroll: true });
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    const submittedDraft = privateDraft.draft;
    setSaving(true); setError("");
    goLatest();
    try {
      const scope = { ...key, ...(visibleSelections.length ? { skills: visibleSelections } : {}), ...(searchOpen && webSearchAvailable && !patchOptions && !needsConsent ? { webQuery: publicQuery } : {}) };
      const command: ClientCommand = workflow ? { ...key, type: "team_workflow", text, workerIds, reviewerId,
        ...(visibleSelections.length ? { skills: visibleSelections } : {}) }
        : recipient ? { ...scope, type: "team_follow_up", text: body, recipientId: recipient.id,
          ...(peer ? { peerId: peer.id } : {}), ...(quote ? { replyTo: quote.id } : {}), ...(useRoleMemory ? { useRoleMemory: true } : {}) }
        : discuss ? { ...scope, type: "team_discuss", text }
        : { ...scope, type: "team_prompt", text, ...(privateChat && (explicitEvidence || keepEvidencePrivate) ? { evidence: true } : {}),
          ...(evidenceDraft && keepEvidencePrivate ? { evidencePrivate: true } : {}), delegate, paths, revisionId: revision?.id, rebase, shareFile };
      const { turn } = await request(command) as { turn: string };
      setAcceptedTurn(turn);
      if (workflow) { setPreviousWorkflow(undefined); if (!desktop) openTasks(); }
      if (mention) setTarget("role/" + mention.id);
      setQuote(undefined); setPeer(""); setPeerOptions(false); setMemoryRecipient("");
      if (privateChat) privateDraft.change(emptyPrivateDraft, submittedDraft);
      else if (currentText.current === text) setText("");
      setPublicKeywords(""); setSearchOpen(false); setFiles(""); setRevision(null); setRebase(false); setShareFile(false);
      setMoreOpen(false);
      await load();
      void refreshChats().catch(() => {});
    } catch (cause) { setError("发送未获确认：" + errorMessage(cause)); } finally { setSaving(false); }
  };
  const member = roster.find(item => item.id === history?.chat.role);
  const participating = history ? (workflow ? roster.filter(role => role.id === "main" || role.id === reviewerId || workerIds.includes(role.id))
    : discuss || delegate ? roster : [recipient ?? member, peer].filter((value): value is TeamRole => !!value)) : [];
  const missingModels = modelChecks.loaded && connected ? participating.filter(role => !modelChecks.inspectModel(role.model).configured) : [];
  const canSend = Boolean(history && (!privateChat || (privateDraft.ready && !reviewRequired)) && connected && !archived && !saving && !active && !acceptedTurn && !mentioning && body.trim()
    && (!workflow || (!history.workflow?.resumable && reviewerId && workerIds.length && workerIds.length <= 6))
    && !missingModels.some(role => !workflow || role.id === "main" || role.id === reviewerId)
    && (!evidenceDraft || (!needsConsent && !searchOpen))
    && (!needsConsent || shareFile) && paths.length <= 4
    && (!searchOpen || patchOptions || needsConsent || (webSearchAvailable && publicQuery.length >= 2)));
  const latestTurn = history?.messages.filter(message => message.kind === "user").at(-1)?.turn;
  const status = !connected ? "执行环境未连接。" : saving ? "正在发送…" : historyError ? "暂时读不到会话，正在重试。"
    : history?.workflow && latestTurn === history.workflow.turn
      && (!acceptedTurn || acceptedTurn === history.workflow.turn) ? [workflowStatus[history.workflow.status], history.workflow.current?.name].filter(Boolean).join(" · ")
      : liveDialogue?.turn === latestTurn && liveDialogue?.status === "interrupted"
        ? "服务中断，保留了部分输出和 " + liveDialogue.completed + " 条已完成回复。可发送新消息。"
        : describeTeamTurn(history?.messages ?? [], active, acceptedTurn);
  const selectedSource = messages.find(message => message.id === sourceMessage);
  const referenced = selectedSource ?? messages.filter(message => message.sources?.length).at(-1);
  const webReferences = selectedSource ?? messages.filter(message => message.webSources?.length).at(-1);
  const suggested = messages.filter(message => message.patch).reverse();
  const approvalQueue = suggested.filter(message => message.patch?.status === "PENDING_APPLY_APPROVAL");
  const pendingApprovals = approvalQueue.length;
  const selectedPatch = suggested.find(message => message.id === patchMessage) ?? suggested[0];
  const revise = (patch: TeamPatch) => {
    setSearchOpen(false); setPublicKeywords(""); setTarget("direct"); setRevision(patch); setFiles("");
    setRebase(false); setShareFile(false); setMoreOpen(true); closeDetails();
    draftInput.current?.focus();
  };
  const contributions = history?.messages.filter(message => message.turn === latestTurn && message.roleId) ?? [];
  const latestStep = contributions.at(-1);
  const skillChoices = participating.flatMap(role => (role.skillGuides ?? []).map(skill => ({ role, skill, key: role.id + "/" + skill.id })));
  const visibleSelections = selectedSkills.filter(id => skillChoices.some(choice => choice.key === id));
  const showWorkflow = async (turn: string) => {
    try {
      setPreviousWorkflow(turn === history?.workflow?.turn ? undefined
        : await request({ ...key, type: "team_workflow_detail", turn }) as ResearchWorkflow);
      openTasks();
    } catch (cause) { setError(errorMessage(cause)); }
  };
  const openingWorkflow = useRef<string>(undefined);
  useEffect(() => {
    if (!connected || !history || !workflowTarget || openingWorkflow.current === workflowTarget) return;
    openingWorkflow.current = workflowTarget;
    void showWorkflow(workflowTarget).finally(() => {
      openingWorkflow.current = undefined;
      onWorkflowOpened?.();
    });
  }, [connected, history, workflowTarget, onWorkflowOpened]);
  const executionLog = <>{activity.length ? <ol className="team-activity-log">{activity.slice(-20).reverse().map(entry => <li key={entry.seq}>
    <span>{entry.text}</span><small>{[entry.name, new Date(entry.at).toLocaleTimeString()].filter(Boolean).join(" · ")}</small>
  </li>)}</ol> : latestStep ? <small>{latestStep.name} · {latestStep.text.slice(0, 120)}</small> : <small>会话暂无运行记录。</small>}</>;
  const displayedMessages = new Map(messages.map(item => [item.id, item]));
  const privateEvidenceTurns = new Set([...history?.messages ?? [], ...messages]
    .filter(item => item.kind === "user" && privateEvidenceOrigin(item)).map(item => item.turn));
  const showStatus = !desktop || !connected || active || acceptedTurn || saving || historyError || history?.workflow?.resumable
    || history?.workflow?.status === "failed" || liveDialogue?.status === "interrupted"
    || messages.some(message => message.turn === latestTurn && message.kind === "error");
  const example = structured && discuss && !messages.length && !text && <button type="button" className="team-case" onClick={() => {
    setText(leakageCase);
    draftInput.current?.focus();
  }}>载入合成数据泄漏案例</button>;
  const heading = <header className="team-chat-heading" tabIndex={desktop ? -1 : undefined} data-private-header={privateChat}
      aria-labelledby="team-chat-title">
      {privateChat && member ? <div className="team-title team-private-heading">
        <TeamAvatar identity={{ name: member.name, roleId: member.id }} research={structured} />
        <div><h2 id="team-chat-title" aria-level={desktop && headingTarget ? 1 : undefined} title={member.name}>{member.name}</h2>
          <small title={history?.chat.snapshot.name}>角色私聊 · {history?.chat.snapshot.name}</small></div>
      </div> : <div className="team-title">{!desktop && <small>{history?.chat.snapshot.name ?? "团队"}</small>}
        <h2 id="team-chat-title" aria-level={desktop && headingTarget ? 1 : undefined} title={title}>{title && title !== "新会话" ? title : "团队会话"}</h2></div>}
      {!desktop && member && <small>{mainChat ? member.name + " · " : ""}{member.model.provider} / {member.model.id}</small>}
      {!desktop && history?.chat.snapshot.library && <small>知识库 · {history.chat.snapshot.library.name}</small>}
      {active && !desktop && <span role="status">正在执行</span>}
      {archived && <small>已归档</small>}
      {desktop && <div ref={sessionMenu} className="team-session-menu" onKeyDown={event => {
        if (!menuOpen || event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        setRenaming(false);
        menuTrigger.current?.focus();
      }}>
        <button ref={menuTrigger} type="button" aria-expanded={menuOpen} aria-label="会话菜单" onClick={event => {
          // WebKit does not always move focus to a clicked button.
          event.currentTarget.focus({ preventScroll: true });
          setMenuOpen(open => !open);
          setRenaming(false);
        }} title="会话菜单"><Ellipsis size={16} aria-hidden="true" /></button>
        {menuOpen && <div className="team-session-actions">
          {renaming ? <form onSubmit={event => { event.preventDefault(); void updateLabel("rename", titleDraft); }}>
            <label>会话标题<input autoFocus aria-label="会话标题" maxLength={100} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} /></label>
            <button disabled={!titleDraft.trim() || managing}>保存标题</button>
          </form> : <>
            {history && !privateChat && <button type="button" disabled={!connected} onClick={() => {
              setMenuOpen(false); setShowCompanion(true);
            }}>手机助手</button>}
            <button type="button" disabled={!connected || managing} onClick={() => { setTitleDraft(history?.chat.title ?? title ?? ""); setRenaming(true); }}>重命名</button>
            <button type="button" disabled={!connected || managing} onClick={() => void updateLabel("pin", !history?.chat.pinned)}>{history?.chat.pinned ? "取消置顶" : "置顶"}</button>
            <button type="button" disabled={!connected || managing || (active && !archived)} title={active ? "任务结束后可归档" : undefined}
              onClick={() => void updateLabel("archive", !archived)}>{archived ? "恢复会话" : "归档会话"}</button>
          </>}
        </div>}
      </div>}
      {privateChat && <>
        <button type="button" className="team-return-group" onClick={onOpenGroup} aria-label="返回群聊" title="返回群聊"><ArrowLeft size={15} aria-hidden="true" /><span>返回群聊</span></button>
        <button type="button" className="team-evidence-open" onClick={() => { setTab("evidence"); setInspect(true); }} aria-label="团队证据" title="团队证据"><BookOpen size={16} aria-hidden="true" /></button>
        <button type="button" className="team-memory-open" onClick={() => { setTab("memory"); setInspect(true); }} aria-label="角色记忆" title="角色记忆"><StickyNote size={16} aria-hidden="true" /></button>
      </>}
      {desktop && pendingApprovals > 0 && <button type="button" className="team-approval-trigger"
        onClick={() => { setPatchMessage(approvalQueue[0].id); setTab("approvals"); setInspect(true); }}>待审批 {pendingApprovals}</button>}
      <button type="button" aria-label="查找消息" aria-expanded={findOpen} onClick={() => {
        if (findOpen) { setFindOpen(false); changeFind(""); return; }
        if (window.matchMedia("(max-width: 1040px)").matches) setInspect(false);
        setFindOpen(true);
        requestAnimationFrame(() => findInput.current?.focus());
      }} title="查找消息">{desktop ? <Search size={16} aria-hidden="true" /> : "查找"}</button>
      <button ref={modelCheckTrigger} type="button" className="team-model-check-trigger" disabled={!history}
        aria-label="查看本轮模型就绪" aria-haspopup="dialog" title="查看本轮模型就绪"
        onClick={() => setShowModelChecks(true)}><Activity size={16} aria-hidden="true" />{!desktop && <span>模型检查</span>}</button>
      <button ref={detailTrigger} className="team-inspector-toggle" type="button" aria-controls="desktop-team-inspector" aria-expanded={inspect}
        aria-label={desktop ? "详情" : "工作台详情"} title="会话详情"
        onClick={() => setInspect(open => !open)}>{desktop ? <PanelRight size={16} aria-hidden="true" /> : "工作台详情"}</button>
    </header>;
  return <div className="team-conversation" data-private-chat={privateChat} data-desktop-inspector={desktop && inspect} data-inspector-open={inspect} data-team-active={active}>
    {desktop && headingTarget ? createPortal(heading, headingTarget) : heading}
    <div className="team-transcript-wrap">
    {findOpen && <div className="team-find" role="search" aria-label="查找当前会话">
      <input ref={findInput} maxLength={120} aria-label="查找当前会话" value={query}
        onChange={event => changeFind(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); moveFind(event.shiftKey ? -1 : 1); }
          if (event.key === "Escape") { setFindOpen(false); changeFind(""); transcript.current?.focus(); }
        }} />
      <span role="status">{searchError ? "查找失败" : hit ? (hit.position + 1) + " / " + hit.total : !query.trim() ? "全会话" : searchResult ? "0 个匹配" : "查找中…"}</span>
      <button type="button" disabled={!hit} onClick={() => moveFind(-1)} aria-label="上一个匹配">↑</button>
      <button type="button" disabled={!hit} onClick={() => moveFind(1)} aria-label="下一个匹配">↓</button>
      <button type="button" onClick={() => { setFindOpen(false); changeFind(""); }} aria-label="关闭查找">×</button>
    </div>}
    {(historical || history?.older || pageLoading || pageError) && <nav className="team-history-paging" aria-label="会话历史">
      {(historical ?? history)?.older && <button type="button" disabled={!connected || pageLoading}
        onClick={() => void pageBy("before", (historical ?? history)!.older!)}>加载更早消息</button>}
      {historical?.newer && <button type="button" disabled={!connected || pageLoading}
        onClick={() => void pageBy("after", historical.newer!)}>加载更新消息</button>}
      {historical && <small>历史消息</small>}
      {pageLoading && <small role="status">正在加载…</small>}
      {pageError && <small role="alert">{pageError}</small>}
    </nav>}
    <div className="team-transcript" role="log" aria-label="会话发言" aria-live={desktop ? "off" : undefined}
      tabIndex={0} ref={transcript} onScroll={onScroll}>
      {history?.patchStatusUnavailable && <p role="status">暂时无法核对后端补丁状态。连接恢复后会自动刷新。</p>}
      {history && history.messages.length === 0 && <p className="team-chat-empty">{mainChat
        ? structured ? "六位专员分别交付，研究统筹最后汇总。可选择任一条交付预览并确认交接。"
          : "成员会按顺序发言，首位成员回应反馈，主 Agent 最后汇总。你可以在同一会话点名追问。"
        : "此私聊的消息发送给 " + member?.name + " 当前配置的模型。选中的片段可保存为角色记忆。"}</p>}
      {messages.map(message => {
        const expandable = desktop && ["stream", "partial", "answer", "discussion", "delegate", "report"].includes(message.kind);
        const expanded = expandedMessages.has(JSON.stringify([draftKey, message.id]));
        const content = find.byMessage.get(message.id)?.map((part, index) => part.match === undefined
          ? <span key={index}>{part.text}</span>
          : <mark key={index} data-find-current={part.match === highlight}>{part.text}</mark>) ?? message.text;
        const identity = messageIdentity(message, roster);
        const reply = message.replyTo;
        const replyIdentity = reply && messageIdentity(displayedMessages.get(reply.id) ??
          { kind: reply.senderKind ?? "answer", roleId: reply.roleId, name: reply.name }, roster);
        return <article className={"team-message team-" + message.kind + (message.workflowStage ? " workflow-stage-summary" : "")} key={message.id} id={"team-entry-" + message.id}
          data-message-id={message.id} data-person={identity.kind ?? "role"} aria-live={message.kind === "stream" ? "off" : undefined}>
        <header><TeamAvatar identity={identity} research={structured} />
          <strong className="team-message-name" title={identity.name}>{identity.name}</strong>
          {message.model && identity.kind !== "system" && <small>{message.model}</small>}
          {message.report && <small className="team-report-marker">主动汇报 · {reportStatus[message.report.status]}</small>}
          {message.mode === "discussion" && <small>发给全队</small>}
          {message.mode === "workflow" && <small>{message.workflowStage ? "阶段总结" : "研究工作流"}</small>}
          {message.mode === "handoff" && <small>单轮交接</small>}
          {message.reportAction && <small>{message.reportAction.action === "ask" ? "汇报追问" : "根据汇报继续讨论"}</small>}
          {message.dialogueHandoff && <small>普通对话摘录</small>}
          {message.materialResearch && <small>资料研究</small>}
          {message.companion && <small>手机助手 · 已授权模板</small>}
          {message.evidenceRequest && <small>找证据</small>}
          {message.evidenceRequest && privateEvidenceTurns.has(message.turn) && <small>仅此私聊</small>}
          {message.evidenceState === "saved" && (privateEvidenceTurns.has(message.turn)
            ? <small>已停止团队复用</small>
            : <small className="team-deliverable">已自动加入团队证据</small>)}
          {message.evidenceState === "disabled" && <small>自动保存已关闭</small>}
          {message.evidenceState === "private" && <small>仅在私聊使用</small>}
          {message.deliverable && <small className="team-deliverable">{message.deliverable.title}</small>}
          {message.recipient && <small className="team-address">→ {message.recipient}</small>}
          {message.kind === "stream" && <small className="team-stream-label">正在输出</small>}
          {message.kind === "partial" && <small className="team-stream-label">{message.streamStatus === "cancelled" ? "已取消 · 部分输出"
            : message.streamStatus === "interrupted" ? "已中断 · 部分输出" : "回复失败 · 部分输出"}</small>}
          {message.kind !== "progress" && message.stage === "response" && <small>回应反馈</small>}
          {message.kind !== "progress" && message.stage === "summary" && <small>讨论汇总</small>}</header>
        {reply && replyIdentity && <blockquote className="team-quote"><a href={"#team-entry-" + reply.id}
          onClick={event => {
            event.preventDefault();
            void reveal(reply.id, false);
          }}><span className="team-quote-person"><TeamIdentity identity={replyIdentity} research={structured} /></span>
            {reply.text.slice(0, 160)}</a></blockquote>}
        {expandable ? <TeamMessageBody id={"team-body-" + message.id} expanded={expanded} onToggle={() => {
          readHere();
          setExpanded(message.id, !expanded);
        }}>{content}</TeamMessageBody> : <p>{content}</p>}
        {message.reportAction && <div className="team-report-links">
          <button type="button" className="team-reply-button" aria-controls={"team-entry-" + message.reportAction.reportId}
            onClick={() => void reveal(message.reportAction!.reportId, false)}>查看原汇报</button>
          {message.reportAction.sourceIds.map((id, index) => <button type="button" className="team-reply-button"
            key={id} onClick={() => void reveal(id, false)}>所选交付 {index + 1}</button>)}
        </div>}
        {message.report && <div className="team-report-links">
          {message.report.refs.map(ref => <button type="button" className="team-reply-button" key={ref.id}
            onClick={() => void reveal(ref.id, false)}>{ref.label}</button>)}
          {message.report.kind === "workflow" && <button type="button" className="team-reply-button"
            onClick={() => void showWorkflow(message.turn)}>查看原任务板</button>}
        </div>}
        {message.report && !privateChat && <button type="button" className="team-reply-button team-report-workbench-link"
          disabled={!connected} onClick={() => onReviewReport(message.id)}>在汇报工作台查看</button>}
        {message.evidenceSources?.length ? <div className="team-memory-sources" aria-label="本轮使用的团队证据">
          {message.evidenceSources.map(source => <button type="button" key={source.id} className="team-reply-button"
            onClick={() => onMemorySource(source)}>团队证据 {source.citationId.slice(0, 10)}</button>)}
        </div> : null}
        {message.evidenceCitation && <button type="button" className="team-reply-button" onClick={() => {
          setSourceMessage(message.id); setTab("sources"); setInspect(true);
        }}>出处 {message.evidenceCitation}</button>}
        {message.memorySources?.length ? <div className="team-memory-sources" aria-label="本轮使用的角色记忆">
          {message.memorySources.map(source => <button type="button" key={source.id} className="team-reply-button"
            onClick={() => onMemorySource(source)}>角色记忆 #{source.id.slice(0, 6)}</button>)}
        </div> : null}
        {privateChat && !archived && !message.mode && !message.patch && !message.path && !message.paths?.length && !message.webSearch && !message.memoryExportBlocked && !privateEvidenceTurns.has(message.turn)
          && (message.kind === "user" || message.kind === "answer" && message.roleId === member?.id) &&
          <button className="team-reply-button team-memory-save" type="button" onClick={() => setMemoryMessage(message)}>存为记忆</button>}
        {!message.workflowStage && !message.memoryContext && !message.evidenceContext && ["user", "answer", "discussion", "delegate"].includes(message.kind) && mainChat && !message.patch && !message.paths && !message.path && !message.revisionOf && !archived &&
          <button className="team-reply-button" type="button" disabled={structured && (active || saving || loadingHandoff)}
            onClick={() => structured ? void startHandoff(message) : startQuote(message)}>{structured ? "交接此条" : "回复"}</button>}
        {message.mode === "workflow" && message.kind === "answer" &&
          <button type="button" onClick={() => void showWorkflow(message.turn)}>{message.workflowStage ? "查看阶段任务" : "查看任务板与报告"}</button>}
        {(message.paths || message.path) && <small>选中文件 · {message.paths?.join("、") ?? message.path}</small>}
        {message.revisionOf && <small>反馈 · v{message.revisionOf}</small>}
        {desktop && ((message.sources?.length ?? 0) + (message.webSources?.length ?? 0)) > 0 && <button type="button" className="team-reply-button"
          onClick={() => { setSourceMessage(message.id); setTab("sources"); setInspect(true); }}>引用 {(message.sources?.length ?? 0) + (message.webSources?.length ?? 0)}</button>}
        {!desktop && message.sources?.length ? <details className="team-message-references"><summary>{message.sources.length} 条资料来源</summary>
          <KnowledgeSources sources={message.sources} /></details> : null}
        {!desktop && message.webSources?.length ? <ol className="team-web-sources" aria-label="公开网页来源">
          {message.webSources.map(({ url, title, snippet }, index) => <li key={url}>
            <a href={url} target="_blank" rel="noopener noreferrer">[W{index + 1}] {title}</a>
            <small>{new URL(url).hostname}</small><p>{snippet}</p>
          </li>)}
        </ol> : null}
        {message.patch && (desktop ? <button type="button" className="team-reply-button"
          onClick={() => { setPatchMessage(message.id); setTab("approvals"); setInspect(true); }}>
          查看补丁 · {patchLabels[message.patch.status] ?? message.patch.status}
        </button> : <PatchReview message={message} patch={message.patch} request={request} connection={key}
          onRevise={revise} disabled={active || saving || !connected || !!history?.patchStatusUnavailable} />)}
      </article>; })}
    </div>
    {desktop && (away || historical) && <div className="team-return-latest">
      <span role="status">{unread > 0 ? unread + " 条新回复" : ""}</span>
      <button type="button" onClick={event => {
        if (document.activeElement === event.currentTarget) transcript.current?.focus({ preventScroll: true });
        goLatest();
      }}>回到最新</button>
    </div>}
    </div>
    <form className="team-compose" onSubmit={event => void send(event)}>
      {((status && showStatus) || (!desktop && away)) && <div className="team-turn-status">
        {status && showStatus && <small role="status" title={status}>{status}</small>}
        {!runCenterOpen && (history?.workflow?.executing || history?.workflow?.resumable) && <button type="button"
          onClick={() => { setPreviousWorkflow(undefined); openTasks(); }}>本会话任务</button>}
        {desktop && !runCenterOpen && active && !(history?.workflow?.executing || history?.workflow?.resumable) &&
          <button type="button" onClick={openTasks}>本轮动态</button>}
        {!desktop && (away || historical) && <button type="button" onClick={goLatest}>查看最新回复</button>}
      </div>}
      {archived && <p role="status">此会话已归档。恢复后可以继续发消息。</p>}
      <div className="team-compose-options" hidden={desktop && !moreOpen}>
      {desktop && history && <div className="team-composer-models">
        <small>本会话 · {(recipient ?? member)?.model.provider} / {(recipient ?? member)?.model.id}</small>
        <button type="button" disabled={!connected || managing} onClick={() => setModelChoices(current => current ? undefined :
          Object.fromEntries(roles(history.chat.snapshot).map(role => [role.id, modelKey(role.model)])))}>为新会话选模型</button>
        {modelChoices && <div className="team-model-editor">
          <small>选择只用于新会话。当前会话继续使用原模型。</small>
          {roles(history.chat.snapshot).map(role => <label key={role.id}>{role.name}
            <select aria-label={role.name + "的新会话模型"} value={modelChoices[role.id] ?? ""} onChange={event =>
              setModelChoices(current => ({ ...current, [role.id]: event.target.value }))}>
              <option value="">选择厂商 / 模型</option>
              {models.map(model => <option key={modelKey(model)} value={modelKey(model)}>{model.provider} / {model.name || model.id}</option>)}
            </select></label>)}
          <button type="button" disabled={managing || !roles(history.chat.snapshot).every(role => models.some(model => modelKey(model) === modelChoices[role.id]))}
            onClick={async () => {
              setManaging(true); setError("");
              try {
                await onStartWithModels(history.chat.role, roles(history.chat.snapshot).map(role => {
                  const model = models.find(item => modelKey(item) === modelChoices[role.id])!;
                  return { role: role.id, model: { provider: model.provider, id: model.id } };
                }));
              } catch (cause) { setError(errorMessage(cause)); }
              finally { setManaging(false); }
            }}>用所选模型新建会话</button>
        </div>}
      </div>}
      {workflow && <details className="team-workflow-scope">
        <summary>可分派 {workerIds.length} 位角色 · 独立审查 {reviewMembers.find(role => role.id === reviewerId)?.name ?? "未选择"}</summary>
        <p>主 Agent 按需求选用已勾选的任务角色。交付按依赖传递，最多返工一轮。仅分析消息和绑定知识库，模型不会执行实验。</p>
        <label>独立审查<select value={reviewerId} onChange={event => setReviewer(event.target.value)}>
          {reviewMembers.map(role => <option key={role.id} value={role.id}>{role.name} · {role.model.provider}/{role.model.id}</option>)}
        </select></label>
        {workers.map(role => <label className="team-inline" key={role.id}>
          <input type="checkbox" checked={workerIds.includes(role.id)} disabled={!workerIds.includes(role.id) && workerIds.length >= 6}
            onChange={event => setWorkers(event.target.checked ? [...workerIds, role.id] : workerIds.filter(id => id !== role.id))} />
          {role.name} · {role.model.provider}/{role.model.id}
        </label>)}
      </details>}
      {!structured && !workflow && searchOpen && webSearchAvailable && !patchOptions && !needsConsent && <label>公开搜索关键词
        <input type="search" maxLength={120} value={publicKeywords} onChange={event => setPublicKeywords(event.target.value)}
          autoComplete="off" placeholder="例如：Python 文档 pathlib" />
        <small>仅这些关键词会发送给搜索服务。请勿输入私有信息。</small>
      </label>}
      {skillChoices.length > 0 && <div className="team-skill-composer">
        <button type="button" aria-expanded={skillPanel} onClick={() => setSkillPanel(open => !open)}>只读技能 · {visibleSelections.length} 项已选</button>
        {visibleSelections.length > 0 && <small>{skillChoices.filter(choice => visibleSelections.includes(choice.key)).map(choice => choice.skill.title).join("、")}</small>}
        {skillPanel && <div className="team-skill-options">
          <small>仅把勾选的指南送给对应角色。本会话的绑定不会改动。</small>
          <button type="button" onClick={() => setSelectedSkills(skillChoices.map(choice => choice.key))}>启用当前角色已绑定技能</button>
          {skillChoices.map(({ role, skill, key }) => <div key={key} className="team-skill-option">
            <label className="team-inline"><input type="checkbox" checked={visibleSelections.includes(key)} onChange={event =>
              setSelectedSkills(current => event.target.checked ? [...current, key] : current.filter(value => value !== key))} />{role.name} · {skill.title}</label>
            <SkillPreview skill={skill} />
          </div>)}
        </div>}
      </div>}
      {revision ? <div className="team-actions">
        <span>正在反馈 v{revision.version} · {revision.files?.map(file => file.path).join("、")}</span>
        <button type="button" onClick={() => { setRevision(null); setRebase(false); setShareFile(false); }}>取消反馈</button>
      </div> : (!workflow && !discuss && patchOptions) && <label>可选补丁文件<textarea value={fileInput} onChange={event => { setFiles(event.target.value); setShareFile(false); }}
        placeholder="每行一个项目相对路径，最多四个" maxLength={1004} rows={2} /></label>}
      {revision && <label className="team-inline"><input type="checkbox" checked={rebase} onChange={event => setRebase(event.target.checked)} />使用当前文件作为新基线</label>}
      {needsConsent && <label className="team-inline"><input type="checkbox" checked={shareFile} onChange={event => setShareFile(event.target.checked)} />允许会话所选模型读取这些文件，生成补丁草案</label>}
      {paths.length > 4 && <p role="alert">最多选择四个文件。</p>}
        <div className="team-actions">
        {!structured && !workflow && !patchOptions && !needsConsent && webSearchAvailable && (webSearchAvailable
          ? <button type="button" aria-pressed={searchOpen} disabled={active} onClick={() => setSearchOpen(open => !open)}>网页搜索</button>
          : <small>网页搜索 · 未配置</small>)}
        {!structured && !workflow && !recipient && !revision && !patchOptions && <button type="button" onClick={() => { if (discuss) setTarget("direct"); setSearchOpen(false); setPublicKeywords(""); setPatchOptions(true); }}>准备补丁草案</button>}
        {!revision && patchOptions && <button type="button" onClick={() => { setPatchOptions(false); setFiles(""); setShareFile(false); }}>移除补丁选项</button>}
        </div>
      </div>
      {memoryAvailable && <label className="team-inline team-memory-toggle">
        <input type="checkbox" checked={useRoleMemory} onChange={event => setMemoryRecipient(event.target.checked ? recipient.id : "")} />
        本轮使用 {recipient.name} 已启用的角色记忆
      </label>}
      {quote && <div className="team-compose-quote"><span>回复 {quote.name} · {quote.text.slice(0, 120)}</span>
        <button type="button" onClick={() => setQuote(undefined)}>移除引用</button></div>}
      {recipient && peerOptions && <label>请另一位角色回应<select aria-label="接续回复的角色" value={peerId} onChange={event => setPeer(event.target.value)}>
        <option value="">只邀请当前收件人</option>
        {roster.filter(role => role.id !== recipient.id).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
      </select></label>}
      {desktop && mainChat && <div className="team-research-actions">
        <button type="button" ref={materialEntry} className="team-material-start" disabled={!connected || !history}
          aria-haspopup="dialog" onClick={() => setMaterialOpen(true)}><BookOpen size={15} aria-hidden="true" />发起资料核证</button>
        {example}
      </div>}
      {materialOpen && mainChat && <MaterialResearch group connected={connected} request={request}
        onClose={() => { setMaterialOpen(false); materialEntry.current?.focus(); }}
        onTeam={() => setMaterialOpen(false)} onRun={(_view, turn) => { setMaterialOpen(false); openTasks(); onMaterialRun(turn); }} />}
      {mainChat && history?.workflow && <ResearchExchange run={history.workflow} scope={key} request={request} connected={connected} />}
      {!desktop && example}
      {privateChat && <div className="team-actions team-evidence-compose">
        <button type="button" aria-pressed={explicitEvidence} disabled={!privateDraft.ready || saving} onClick={() => {
          privateDraft.change({ explicitEvidence: !explicitEvidence });
          draftInput.current?.focus();
        }}>找证据</button>
        {evidenceDraft && <>
          <label className="team-inline"><input type="checkbox" checked={evidenceStaysPrivate} disabled={evidencePrivateByText || saving}
            onChange={event => privateDraft.change({ keepEvidencePrivate: event.target.checked })} />仅此私聊</label>
          <small>{needsConsent || searchOpen ? "请先移除文件或网页选项。"
            : evidenceStaysPrivate ? (evidencePrivateByText ? "按文字要求，仅在私聊使用。" : "本轮证据不会加入团队。")
              : "使用本地资料。核对通过后按角色设置自动保存。"}</small>
        </>}
      </div>}
      {privateChat && !privateDraft.ready && !privateDraft.problem && <small role="status">正在恢复私聊草稿范围…</small>}
      {privateChat && privateDraft.ready && reviewRequired && <div className="team-actions" role="status">
        <small>旧草稿未记录发送范围。请先核对「找证据」和「仅此私聊」。</small>
        <button type="button" onClick={() => privateDraft.change({ reviewRequired: false })}>确认草稿范围</button>
      </div>}
      {desktop && (recipient || (privateChat && member)) && <div className="team-compose-address">
        <span>{privateChat ? "角色私聊" : "团队群聊 · 点名"}</span>
        <strong>{(recipient ?? member)?.name}</strong>
      </div>}
      <div className="team-composer-frame">
      <label className="team-draft"><span className="team-sr-only">{workflow ? "研究需求" : "会话消息"}</span><textarea ref={draftInput} required maxLength={2000} disabled={!history || (privateChat && !privateDraft.ready)} value={text} onChange={event => setText(event.target.value)} onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        if (mentioning && matches.length === 1) chooseMention(matches[0]);
        else if (canSend) event.currentTarget.form?.requestSubmit();
      }}
        placeholder={workflow ? "写下研究目标、已有证据和预期交付…" : recipient ? "给 " + recipient.name + " 写消息…" : mainChat ? "输入消息，键入 @ 点名…" : "写消息…"} rows={desktop ? 1 : 2} /></label>
      {mentioning && <div className="team-mention" aria-label="点名角色">
        {matches.length ? matches.map(role => <button key={role.id} type="button" onClick={() => chooseMention(role)}><TeamIdentity identity={{ name: "@" + role.name, roleId: role.id }} research={structured} /></button>)
          : <small>没有匹配的角色。使用「发送给」查看成员。</small>}
      </div>}
      <div className="team-composer-toolbar">
      <div className="team-compose-route">
      {mainChat && <label className="team-recipient"><span className={desktop ? "team-sr-only" : undefined}>发送给</span><select value={recipient ? "role/" + recipient.id : target} aria-label="讨论收件人及回复方式" onChange={event => {
        const next = event.target.value;
        setTarget(next); setPeer(""); setMemoryRecipient("");
        const nextRole = roster.find(role => next === "role/" + role.id);
        if (nextRole) setText("@" + nextRole.name + " " + (mentioning ? "" : body));
        else if (mentioning || mention) setText(body === text ? "" : body);
        if (!next.startsWith("role/")) setQuote(undefined);
        if (next === "discussion" || next === "workflow" || next.startsWith("role/")) setPatchOptions(false);
        if (next === "workflow") { setSearchOpen(false); setPublicKeywords(""); }
      }}>
        <option value="discussion" disabled={needsConsent}>全队讨论</option>
        <option value="workflow" disabled={needsConsent || !reviewMembers.length}>研究工作流</option>
        <optgroup label="在当前会话点名追问">
          {roster.map(role => <option key={role.id} value={"role/" + role.id} disabled={needsConsent}>@{role.name}</option>)}
        </optgroup>
        <optgroup label="其他回复方式">
          <option value="direct">只问主 Agent</option>
          {!structured && <option value="delegate">并行委派</option>}
        </optgroup>
      </select>{desktop && <ChevronDown size={13} aria-hidden="true" />}</label>}
        {desktop && <button type="button" className="team-more-trigger" aria-expanded={moreOpen}
          onClick={() => setMoreOpen(open => !open)}><SlidersHorizontal size={14} aria-hidden="true" />发送选项{visibleSelections.length ? " · 技能 " + visibleSelections.length : ""}{searchOpen ? " · 网页搜索" : ""}{needsConsent ? " · 文件" : ""}</button>}
      </div>
      <div className="team-actions">
        {desktop && (privateChat ? privateDraft.ready && hasPrivateDraft(privateDraft.draft) : !!text) &&
          <button className="clear-draft" type="button" disabled={saving}
            onClick={() => privateChat ? privateDraft.change(emptyPrivateDraft) : setText("")}>清除草稿</button>}
        {!structured && recipient && <button type="button" aria-expanded={peerOptions} onClick={() => setPeerOptions(open => !open)}>{peer ? "接续 · " + peer.name : "邀请角色接续"}</button>}
        {active && !history?.workflow?.executing && <button className="team-cancel-task" type="button" onClick={() => void request({ ...key, type: "team_cancel", ...(liveDialogue?.status === "running" ? { turn: liveDialogue.turn } : {}) }).then(load).catch(cause => setError(errorMessage(cause)))}>取消任务</button>}
        <button className="primary" disabled={!canSend}>{revision ? "发送版本反馈" : recipient ? "追问 " + recipient.name : evidenceDraft ? "发送找证据" : workflow ? "运行研究工作流" : discuss ? "发给全队" : delegate ? "运行并行委派" : "发送消息"}{desktop && <ArrowUp size={15} aria-hidden="true" />}</button>
      </div>
      </div>
      </div>
      {missingModels.length > 0 && <div className="team-actions team-model-blocked">
        <small role="status">缺少本机模型配置 · {missingModels.map(role => role.name).join("、")}</small>
        <button type="button" onClick={() => setShowModelChecks(true)}>查看配置</button>
      </div>}
      {draftStatus.problem && <p role="status">{draftStatus.problem} <button type="button" onClick={draftStatus.retry}>重试</button></p>}
      {error && <p role="alert">{error}</p>}
    </form>
    {showCompanion && history && <CompanionDialog project={project} teamId={teamId} chatId={chatId}
      teamName={history.chat.snapshot.name} request={request} onOpenTask={turn => {
        setShowCompanion(false);
        void showWorkflow(turn);
      }} onClose={() => {
        setShowCompanion(false);
        requestAnimationFrame(() => menuTrigger.current?.focus());
      }} />}
    {showModelChecks && <TeamModelDialog members={participating} checks={modelChecks} onClose={closeModelChecks}
      onProviders={() => {
        setShowModelChecks(false);
        if (modelCheckTrigger.current) onOpenModelSettings(modelCheckTrigger.current);
      }}
      onEditTeam={() => { setShowModelChecks(false); onEditTeam(); }} />}
    {memoryMessage && <RoleMemoryDialog message={memoryMessage} scope={key} request={request} onClose={() => setMemoryMessage(undefined)}
      onSaved={() => { setMemoryMessage(undefined); setMemoryVersion(value => value + 1); setTab("memory"); setInspect(true); }} />}
    {handoff && <HandoffDialog preview={handoff} onClose={() => setHandoff(undefined)} onConfirm={confirmHandoff} />}
    {inspect && <aside id="desktop-team-inspector" className="desktop-team-inspector" aria-label="会话详情"
      onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); closeDetails(true); } }}>
      <nav ref={detailNav} className="team-inspector-nav" aria-label="详情视图">
        {!desktop && <button type="button" aria-pressed={tab === "members"} onClick={() => setTab("members")}>动态</button>}
        <button type="button" aria-pressed={tab === "tasks"} onClick={() => { setPreviousWorkflow(undefined); setTab("tasks"); }}>{desktop ? "任务" : "任务与交接"}</button>
        {desktop && <button type="button" aria-pressed={tab === "members"} onClick={() => setTab("members")}>成员</button>}
        {privateChat && <button type="button" aria-pressed={tab === "evidence"} onClick={() => setTab("evidence")}>证据</button>}
        {privateChat && <button type="button" aria-pressed={tab === "memory"} onClick={() => setTab("memory")}>记忆</button>}
        <button type="button" aria-pressed={tab === "sources"} onClick={() => { setSourceMessage(undefined); setTab("sources"); }}>引用</button>
        {desktop && <button type="button" aria-pressed={tab === "approvals"} onClick={() => setTab("approvals")}>审批{pendingApprovals ? " " + pendingApprovals : ""}</button>}
        <button type="button" className="team-close-inspector" aria-label="关闭详情" onClick={() => closeDetails(true)}>
          {desktop ? <X size={16} aria-hidden="true" /> : "×"}
        </button>
      </nav>
      <div className="team-inspector-body">
      {tab === "tasks" && <>{desktop && active && !showingPreviousWorkflow && displayedWorkflow?.turn !== latestTurn
        ? <section><h3>当前回复</h3><small>{status}</small></section> : displayedWorkflow
        ? <WorkflowBoard run={displayedWorkflow} scope={key} request={request} connected={connected} previous={showingPreviousWorkflow} onShowLatest={() => setPreviousWorkflow(undefined)}
          onControl={!showingPreviousWorkflow ? action => void control(action) : undefined} disabled={workflowBusy || !connected || archived} />
        : <section><h3>本会话的任务</h3><small>从输入区选择「研究工作流」开始。</small></section>}
        {desktop && <details className="team-task-activity"><summary>运行记录{activity.length ? " · " + activity.length : ""}</summary>{executionLog}</details>}
      </>}
      {tab === "evidence" && privateChat && <TeamEvidencePanel key={history?.messages.filter(item => item.evidenceState === "saved").at(-1)?.id}
        scope={key} request={request} openSource={source => {
          if (source.sourceChatId === chatId) {
            closeDetails();
            void reveal(source.sourceMessageId, false);
          } else onMemorySource(source);
        }} />}
      {tab === "memory" && privateChat && member && <RoleMemoryList key={memoryVersion} scope={key} role={member.name} request={request}
        openSource={source => {
          if (source.sourceChatId === chatId) {
            closeDetails();
            void reveal(source.sourceMessageId, false);
          } else onMemorySource(source);
        }} />}
      {tab === "members" && <>
        {!desktop && <><section><h3>运行记录</h3>{executionLog}</section>
          {displayedWorkflow && <button type="button" onClick={() => setTab("tasks")}>{workflowStatus[displayedWorkflow.status]} · 查看任务</button>}</>}
        <section><h3>会话成员</h3>{roster.map(role => {
          const used = contributions.filter(item => item.roleId === role.id).at(-1)?.skills;
          return <div className="desktop-inspector-entry team-role-status" key={role.id}>
            <TeamIdentity identity={{ name: role.name, roleId: role.id }} research={structured} /><small>{role.model.provider} / {role.model.id}</small>
            {role.duty && <small>{role.duty}</small>}
            {role.roleCard && <details className="team-role-card"><summary>{role.roleCard.title}</summary>
              <small>{role.roleCard.fields.join(" · ")}</small>
              <small>只读资料 · {role.roleCard.documents.join("、")}</small>
            </details>}
            {used?.length ? <small>本轮技能 · {used.join("、")}</small> : null}
            {(!privateChat || member?.id !== role.id) && <button type="button" className="team-open-private" aria-label={"私聊 " + role.name}
              disabled={!connected} onClick={() => onOpenMember(role.id)}>私聊
            </button>}
          </div>;
        })}</section>
      </>}
      {tab === "sources" && <>
        <section><h3>{selectedSource ? "本条引用" : "最近引用"}</h3>
          {referenced && <TeamIdentity identity={messageIdentity(referenced, roster)} research={structured} />}
          {history?.chat.snapshot.library && <small>知识库 · {history.chat.snapshot.library.name}</small>}
          {referenced?.sources && <KnowledgeSources sources={referenced.sources} />}
          {webReferences?.webSources?.map((source, index) => <div className="desktop-inspector-entry" key={source.url}>
            <a href={source.url} target="_blank" rel="noopener noreferrer">[W{index + 1}] {source.title}</a>
            <small>{source.snippet}</small>
          </div>)}
          {!referenced && !webReferences && <small>本会话还没有引用。</small>}
        </section>
        {!desktop && <section><h3>待审批补丁</h3>{suggested.map(message => <div className="desktop-inspector-entry" key={message.id}>
          <a href={"#team-entry-" + message.id}>{message.name} · {message.patch?.files?.map(file => file.path).join("、") ?? message.patch?.path}</a>
          <small>{patchLabels[message.patch?.status ?? ""] ?? message.patch?.status}</small>
        </div>)}
          {!suggested.length && <small>本会话还没有补丁草案。</small>}
        </section>}
      </>}
      {desktop && tab === "approvals" && <section>
        <h3>补丁审批</h3>
        {suggested.length > 1 && <label>补丁记录<select value={selectedPatch?.id ?? ""} onChange={event => setPatchMessage(event.target.value)}>
          {suggested.map(message => <option key={message.id} value={message.id}>{message.name} · v{message.patch?.version ?? 1} · {patchLabels[message.patch?.status ?? ""] ?? message.patch?.status}</option>)}
        </select></label>}
        {selectedPatch?.patch ? <PatchReview key={selectedPatch.id} message={selectedPatch} patch={selectedPatch.patch}
          request={request} connection={key} onRevise={revise} disabled={active || saving || !connected || !!history?.patchStatusUnavailable} /> :
          <small>本会话还没有补丁草案。</small>}
      </section>}
      </div>
    </aside>}
  </div>;
}

function PatchReview({ message, patch, request, connection, onRevise, disabled }: {
  message: TeamMessage; patch: TeamPatch; request: Request; connection: { scope: string; teamId: string; chatId: string };
  onRevise: (patch: TeamPatch) => void; disabled: boolean;
}) {
  const [current, setCurrent] = useState(patch);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pythonPath, setPython] = useState("");
  const [testPath, setTest] = useState("");
  const [smokePath, setSmoke] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    setCurrent(previous => ({ ...previous, ...patch, approvalId: patch.approvalId, approvalSummary: patch.approvalSummary }));
  }, [patch]);
  const scope = { ...connection, patchId: patch.id };
  const perform = async (command: ClientCommand, timeout?: number) => {
    setBusy(true); setError("");
    try {
      const next = await request(command, timeout) as TeamPatch;
      setCurrent(previous => ({ ...previous, ...next, approvalId: next.approvalId, approvalSummary: next.approvalSummary }));
      setOpen(true);
    } catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); }
  };
  const eligible = ["VALIDATED", "TEST_FAILED", "TESTED", "SMOKE_FAILED", "APPLY_FAILED", "RECOVERED"].includes(current.status);
  const canRevise = current.version && !["SUPERSEDED", "APPLIED", "APPLYING", "RECOVERY_REQUIRED"].includes(current.status);
  const targetNames = current.files?.map(file => file.path).join("、") ?? current.path;
  const commands = [[pythonPath, "-m", "pytest", testPath], [pythonPath, smokePath]];
  const confirm = (approved: boolean) => {
    if (current.approvalId) void perform({ ...scope, type: "team_patch_decide", approvalId: current.approvalId, approved });
  };
  return <section className="team-patch" data-version={current.version}>
    <strong>{message.name} 的补丁{current.version ? " v" + current.version : ""} · {targetNames}</strong> <small role="status">{patchLabels[current.status] ?? current.status}</small>
    {current.status === "RECOVERED" && <p>已恢复应用前的文件内容。上一次审批已失效。重新执行检查后可申请新审批。</p>}
    {current.status === "RECOVERY_REQUIRED" && <p role="alert">请先备份并核对以下文件。原审批已失效。确认文件内容后，可开始新草案。</p>}
    {(current.status === "RECOVERED" || current.status === "RECOVERY_REQUIRED") && current.recovery && <>
      {current.recovery.restored.length > 0 && <p>已还原：{current.recovery.restored.join("、")}</p>}
      {current.recovery.conflicts.length > 0 && <ul>{current.recovery.conflicts.map(({ path, reason }) => <li key={path}>
        {path} · {reason === "external_change" ? "检测到外部更改，已保留" : reason === "ownership_unverified" ? "无法确认写入来源，已保留" : "无法自动还原，请核对"}
      </li>)}</ul>}
    </>}
    {current.parentId && <p>基于 v{(current.version ?? 1) - 1} 修订</p>}
    <div className="team-actions">
      <button type="button" disabled={busy} onClick={() => void perform({ ...scope, type: "team_patch_preview" })}>预览补丁</button>
      {canRevise && <button type="button" disabled={busy || disabled} onClick={() => onRevise(current)}>针对 v{current.version} 提反馈</button>}
    </div>
    {open && <>
      {current.diff_text && <pre aria-label="补丁差异">{current.diff_text}</pre>}
      {current.files?.flatMap(file => file.validation.errors.map((entry, index) => <p key={file.path + index} role="alert">{file.path} · {entry.message}</p>))}
      {current.failure?.output && <pre aria-label="检查失败输出">{current.failure.output}</pre>}
      {current.failure?.paths?.length ? <p role="alert">请检查以下文件：{current.failure.paths.join("、")}</p> : null}
      {eligible && <div className="team-checks">
        <label>验证 Python<input value={pythonPath} onChange={event => { setPython(event.target.value); setConfirmed(false); }} placeholder="已允许解释器的绝对路径" /></label>
        <label>pytest 文件<input value={testPath} onChange={event => { setTest(event.target.value); setConfirmed(false); }} placeholder="tests/test_module.py" /></label>
        <label>冒烟文件<input value={smokePath} onChange={event => { setSmoke(event.target.value); setConfirmed(false); }} placeholder="smoke.py" /></label>
        {pythonPath && testPath && smokePath && <pre aria-label="待确认的检查命令（参数列表）">{commands.map(args => JSON.stringify(args)).join("\n")}</pre>}
        <label className="team-inline"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />执行我选定的测试和冒烟文件</label>
        <button type="button" disabled={disabled || busy || !confirmed || !pythonPath || !testPath || !smokePath} onClick={() => void perform({
          ...scope, type: "team_patch_checks", pythonPath, testPath, smokePath, confirmed,
        }, 250000)}>执行补丁检查</button>
      </div>}
      {current.status === "SMOKE_PASSED" && <button type="button" disabled={disabled || busy} onClick={() => void perform({ ...scope, type: "team_patch_prepare" })}>申请补丁审批</button>}
      {current.approvalId && <section className="team-approval" aria-label="补丁审批">
        <p>确认将{current.version ? " v" + current.version : "上面的差异"}应用到 {targetNames}。</p>
        <details><summary>审批信息</summary><pre>{JSON.stringify(current.approvalSummary, null, 2)}</pre></details>
        <div className="team-actions">
          <button className="primary" type="button" disabled={disabled || busy || !current.diff_text} onClick={() => confirm(true)}>确认并应用补丁</button>
          <button type="button" disabled={disabled || busy} onClick={() => confirm(false)}>驳回补丁</button>
        </div>
      </section>}
    </>}
    {busy && <p role="status">正在处理补丁。</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

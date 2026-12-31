import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChartColumn,
  KeyRound,
  MonitorCog,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  BridgeCommand,
  ModelDraft,
  ModelInfo,
  ModelProviderDraft,
  ModelProviderSettings,
  ModelSettings,
  PermissionMode,
  ProviderApi,
  ThinkingLevel,
  UsageStats,
} from "./agent/types";
import { thinkingUnavailableReason } from "./agent/client";
import { modelApis } from "./agent/first-model";
import type { useAppearance } from "./agent/appearance";
import { subagentRoles } from "../../pi-extension/subagent-roles";
import { ProviderAccounts, type ProviderAccountsProps } from "./ProviderAccounts";
import "./settings.css";
import "./capabilities.css";

type Section = "accounts" | "general" | "appearance" | "models" | "skills" | "commands" | "subagents" | "usage";

const permissionLabels: Record<PermissionMode, string> = {
  "read-only": "只读",
  confirm: "编辑前确认",
  full: "完全访问",
};

const credentialLabels: Record<string, string> = {
  stored: "已配置",
  oauth: "OAuth",
  "models.json": "已配置",
  missing: "未配置",
};

const chartColors = ["#4c8ed9", "#4eb983", "#a78bfa", "#e7a64d", "#e77474"];

function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const emptyModel = (): ModelDraft => ({
  id: "",
  name: "",
  reasoning: false,
  imageInput: false,
  contextWindow: 128000,
  maxTokens: 16384,
});

const emptyProvider = (): ModelProviderDraft => ({
  id: "",
  name: "",
  baseUrl: "",
  api: "openai-completions",
  authHeader: true,
  models: [emptyModel()],
});

function providerDraft(provider: ModelProviderSettings): ModelProviderDraft {
  return { ...provider, models: provider.models.map(model => ({ ...model })) };
}

function formatTokens(value: number): string {
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)} 亿`;
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)} 万`;
  return String(value);
}

export function SettingsWorkspace({
  settings,
  models,
  levels,
  currentModel,
  currentThinking,
  thinkingBusy,
  thinkingFeedback,
  usage,
  commands,
  project,
  connected,
  permission,
  busy,
  error,
  onClose,
  onSaveProvider,
  onDeleteProvider,
  onSetModel,
  onSetThinkingLevel,
  onSetPermission,
  onRefreshSettings,
  onUseCommand,
  providerAccounts,
  restoreFocusTo,
  initialSection = "models",
  backLabel = "返回工作区",
  appearance,
}: {
  restoreFocusTo: HTMLElement | null;
  initialSection?: "models" | "accounts" | "appearance";
  appearance: ReturnType<typeof useAppearance>;
  backLabel?: string;
  providerAccounts?: Omit<ProviderAccountsProps, "connected">;
  settings: ModelSettings | null;
  models: ModelInfo[];
  levels: ThinkingLevel[];
  currentModel?: ModelInfo;
  currentThinking?: ThinkingLevel;
  thinkingBusy: boolean;
  thinkingFeedback: string;
  usage: UsageStats | null;
  commands: BridgeCommand[];
  project: string;
  connected: boolean;
  permission: PermissionMode;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSaveProvider: (provider: ModelProviderDraft) => void;
  onDeleteProvider: (providerId: string) => void;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinkingLevel: (level: ThinkingLevel) => void;
  onSetPermission: (mode: PermissionMode) => void;
  onRefreshSettings: () => void;
  onUseCommand: (command: BridgeCommand) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    dialog.showModal();
    backButton.current?.focus();
    return () => {
      dialog.close();
      if (restoreFocusTo?.isConnected) restoreFocusTo.focus({ preventScroll: true });
    };
  }, [restoreFocusTo]);

  const [section, setSection] = useState<Section>(initialSection);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => { panel.current?.scrollTo(0, 0); }, [section]);
  const [selectedProvider, setSelectedProvider] = useState<string | "new">(settings?.providers[0]?.id ?? "new");
  const selected = settings?.providers.find(provider => provider.id === selectedProvider);
  const [draftOverride, setDraftOverride] = useState<ModelProviderDraft | null>(null);
  useEffect(() => {
    setDraftOverride(null);
    if (settings?.providers.length) {
      const currentExists = settings.providers.some(provider => provider.id === selectedProvider);
      if (!currentExists) setSelectedProvider(settings.providers[0].id);
    }
  }, [settings]);
  const selectedRef = selected;
  const draft = draftOverride ?? (selectedRef ? providerDraft(selectedRef) : emptyProvider());
  const skills = commands.filter(command => command.source === "skill");

  // A theme-only visit needs no history scan. Load the other pages once, even
  // when the dialog was opened from the toolbar's Appearance shortcut.
  const requested = useRef(false);
  useEffect(() => {
    if (!connected) {
      requested.current = false;
      return;
    }
    if (requested.current || section === "appearance") return;
    requested.current = true;
    onRefreshSettings();
  }, [connected, section, onRefreshSettings]);

  const selectProvider = (id: string | "new") => {
    setSelectedProvider(id);
    setDraftOverride(null);
  };
  const updateDraft = (patch: Partial<ModelProviderDraft>) => {
    setDraftOverride({ ...draft, ...patch });
  };
  const updateModel = (index: number, patch: Partial<ModelDraft>) => {
    updateDraft({ models: draft.models.map((model, itemIndex) => itemIndex === index ? { ...model, ...patch } : model) });
  };

  return <dialog className="settings-dialog" aria-label="工作区设置" ref={modal}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(
        "a[href], button, input, select, textarea, summary, [tabindex]",
      )].filter(element => element.tabIndex >= 0 && !element.matches(":disabled")
        && !element.closest("[inert]") && element.getClientRects().length && getComputedStyle(element).visibility === "visible");
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey ? active === first : active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }}>
    <div className="settings-shell">
    <aside className="settings-sidebar" aria-label="设置导航">
      <button className="settings-back" ref={backButton} onClick={onClose}><ArrowLeft size={18} /> {backLabel}</button>
      <div className="settings-group-label">基础设置</div>
      <SettingsNav icon={<KeyRound size={17} />} label="账号" active={section === "accounts"} onClick={() => setSection("accounts")} />
      <SettingsNav icon={<Settings2 size={17} />} label="常规" active={section === "general"} onClick={() => setSection("general")} />
      <SettingsNav icon={<Palette size={17} />} label="外观" active={section === "appearance"} onClick={() => setSection("appearance")} />
      <SettingsNav icon={<Bot size={17} />} label="模型设置" active={section === "models"} onClick={() => setSection("models")} />
      <div className="settings-group-label">Agent 能力</div>
      <SettingsNav icon={<Wrench size={17} />} label="技能" active={section === "skills"} onClick={() => setSection("skills")} />
      <SettingsNav icon={<MonitorCog size={17} />} label="命令" active={section === "commands"} onClick={() => setSection("commands")} />
      <SettingsNav icon={<Bot size={17} />} label="子代理" active={section === "subagents"} onClick={() => setSection("subagents")} />
      <div className="settings-group-label">数据与统计</div>
      <SettingsNav icon={<ChartColumn size={17} />} label="使用统计" active={section === "usage"} onClick={() => setSection("usage")} />
      <button type="button" className="settings-account" aria-label="打开账号设置" onClick={() => setSection("accounts")}><span className="settings-avatar">L</span><span><strong>LabPilot 助手</strong><small>共享工作区</small></span></button>
    </aside>
    <main className="settings-main" ref={panel}>
      {section === "accounts" && <header className="settings-heading"><h1>账号</h1><p>管理当前共享工作区的模型供应商账号。</p></header>}
      {providerAccounts ? <div hidden={section !== "accounts"}><ProviderAccounts {...providerAccounts} connected={connected} /></div> : section === "accounts" && <div className="list-empty">当前工作区尚未启用供应商账号管理。</div>}
      {section === "models" && <ModelSettingsPage settings={settings} selectedProvider={selectedProvider} draft={draft} selected={selectedRef} busy={busy} error={error} onSelect={selectProvider} onUpdate={updateDraft} onUpdateModel={updateModel} onSave={() => onSaveProvider(draft)} onDelete={() => selectedRef && onDeleteProvider(selectedRef.id)} onRefresh={onRefreshSettings} />}
      {section === "general" && <GeneralSettings connected={connected} thinkingBusy={thinkingBusy} thinkingFeedback={thinkingFeedback} models={models} levels={levels} currentModel={currentModel} currentThinking={currentThinking} permission={permission} onSetModel={onSetModel} onSetThinkingLevel={onSetThinkingLevel} onSetPermission={onSetPermission} />}
      {section === "appearance" && <AppearanceSettings appearance={appearance} />}
      {section === "skills" && <CapabilityPage kind="skills" commands={skills} connected={connected} onUseCommand={onUseCommand} />}
      {section === "commands" && <CapabilityPage kind="commands" commands={commands} connected={connected} onUseCommand={onUseCommand} />}
      {section === "subagents" && <SubagentsPage commands={commands} connected={connected} onUseCommand={onUseCommand} />}
      {section === "usage" && <UsagePage usage={usage} />}
      {section !== "models" && <ConnectionFooter project={project} connected={connected} settings={settings} />}
    </main>
    </div>
  </dialog>;
}

function SettingsNav({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
  return <button className={`settings-nav ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={onClick}>{icon}<span>{label}</span></button>;
}

function ModelSettingsPage({ settings, selectedProvider, draft, selected, busy, error, onSelect, onUpdate, onUpdateModel, onSave, onDelete, onRefresh }: {
  settings: ModelSettings | null;
  selectedProvider: string | "new";
  draft: ModelProviderDraft;
  selected?: ModelProviderSettings;
  busy: boolean;
  error: string;
  onSelect: (id: string | "new") => void;
  onUpdate: (patch: Partial<ModelProviderDraft>) => void;
  onUpdateModel: (index: number, patch: Partial<ModelDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
  onRefresh: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [apiOpen, setApiOpen] = useState(false);
  return <>
    <header className="settings-heading compact"><h1>模型设置</h1><p>管理自定义模型供应商，配置后可在聊天时选择使用。</p><button className="refresh-button" aria-label="刷新" onClick={onRefresh}><RefreshCw size={16} /></button></header>
    <div className="model-settings-layout">
      <section className="provider-list-panel">
        <div className="provider-group-label">自定义供应商</div>
        {!settings && <span className="settings-muted">正在加载...</span>}
        {settings && settings.providers.length === 0 && <span className="settings-muted">还没有自定义供应商</span>}
        {settings?.providers.map(provider => <button key={provider.id} className={`provider-row ${selectedProvider === provider.id ? "active" : ""}`} onClick={() => onSelect(provider.id)}><span className="provider-logo">{provider.name.slice(0, 1).toUpperCase()}</span><span><strong>{provider.name}</strong><small>{provider.models.length} 个模型</small></span><i className={`credential-dot ${provider.credential}`} title={credentialLabels[provider.credential]} /></button>)}
        <button className={`provider-row add ${selectedProvider === "new" ? "active" : ""}`} onClick={() => onSelect("new")}><span className="provider-logo"><Plus size={15} /></span><span><strong>添加供应商</strong></span></button>
      </section>
      <section className="provider-editor">
        <div className="editor-title"><div><h2>{selected ? selected.name : "新供应商"}</h2><p>{selected ? `${credentialLabels[selected.credential]} · ${selected.id}` : "填写供应商的 API 类型、端点、凭据和模型 ID。"}</p></div>{selected && <button className="danger-icon" aria-label="删除供应商" onClick={() => setConfirmDelete(true)}><Trash2 size={17} /></button>}</div>
        <div className="settings-form-grid">
          <Field label="供应商 ID" hint="仅限字母、数字、点、下划线和连字符"><input value={draft.id} disabled={Boolean(selected)} onChange={event => onUpdate({ id: event.target.value })} placeholder="my-provider" /></Field>
          <Field label="显示名称" hint="留空时使用服务地址的主机名"><input value={draft.name} onChange={event => onUpdate({ name: event.target.value })} placeholder="My Provider" /></Field>
          <Field label="API 类型"><CompactSelect ariaLabel="API 类型" open={apiOpen} onOpenChange={setApiOpen} value={draft.api} options={modelApis} onChange={value => onUpdate({ api: value as ProviderApi })} /></Field>
          <Field label="服务地址" hint="填写 API 基础地址"><input value={draft.baseUrl} onChange={event => onUpdate({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" /></Field>
        </div>
        <div className="settings-section-title"><KeyRound size={16} /><div><strong>凭据</strong><small>已有密钥不会回传到此页面。</small></div></div>
        <div className="settings-form-grid">
          <Field label="API Key" hint={selected?.credential && selected.credential !== "missing" ? "留空则保留现有凭据" : "以 0600 权限保存在本地"}><input type="password" value={draft.apiKey ?? ""} onChange={event => onUpdate({ apiKey: event.target.value, environmentVariable: "" })} placeholder={selected?.credential === "stored" ? "已配置" : "sk-..."} autoComplete="new-password" /></Field>
          <Field label="环境变量" hint="作为存储密钥的替代方案"><input value={draft.environmentVariable ?? ""} onChange={event => onUpdate({ environmentVariable: event.target.value, apiKey: "" })} placeholder="OPENAI_API_KEY" /></Field>
        </div>
        <label className="switch-row"><span><strong>Bearer 认证头</strong><small>以 Authorization: Bearer 方式发送密钥</small></span><input type="checkbox" checked={draft.authHeader} onChange={event => onUpdate({ authHeader: event.target.checked })} /></label>
        <div className="settings-section-title model-title"><MonitorCog size={16} /><div><strong>模型</strong><small>这些模型会出现在工作台的模型选择器中。</small></div><button onClick={() => onUpdate({ models: [...draft.models, emptyModel()] })}><Plus size={15} /> 添加模型</button></div>
        <div className="model-editor-list">{draft.models.map((model, index) => <div className="model-editor-row" key={index}><div className="model-row-head"><strong>模型 {index + 1}</strong>{draft.models.length > 1 && <button aria-label={`删除模型 ${index + 1}`} onClick={() => onUpdate({ models: draft.models.filter((_, itemIndex) => itemIndex !== index) })}><X size={14} /></button>}</div><div className="settings-form-grid compact"><Field label="模型 ID"><input value={model.id} onChange={event => onUpdateModel(index, { id: event.target.value })} placeholder="gpt-4.1" /></Field><Field label="显示名称"><input value={model.name} onChange={event => onUpdateModel(index, { name: event.target.value })} placeholder="GPT 4.1" /></Field><Field label="上下文窗口"><input type="number" min="1" value={model.contextWindow} onChange={event => onUpdateModel(index, { contextWindow: Number(event.target.value) })} /></Field><Field label="最大输出"><input type="number" min="1" value={model.maxTokens} onChange={event => onUpdateModel(index, { maxTokens: Number(event.target.value) })} /></Field></div><div className="model-capabilities"><label><input type="checkbox" checked={model.reasoning} onChange={event => onUpdateModel(index, { reasoning: event.target.checked })} /> 支持思考</label><label><input type="checkbox" checked={model.imageInput} onChange={event => onUpdateModel(index, { imageInput: event.target.checked })} /> 支持图片输入</label></div></div>)}</div>
        {error && <div className="settings-error">{error}</div>}
        <div className="settings-savebar"><span>{settings?.configPath}</span><button className="primary-action" disabled={busy} onClick={onSave}><Save size={16} /> {busy ? "保存中..." : "保存供应商"}</button></div>
      </section>
    </div>
    {confirmDelete && <div className="modal-backdrop"><div className="confirm-dialog"><h3>删除 {selected?.name}？</h3><p>这会同时移除它的模型配置和已保存的 API Key。</p><div><button onClick={() => setConfirmDelete(false)}>取消</button><button className="danger-action" onClick={() => { setConfirmDelete(false); onDelete(); }}>删除供应商</button></div></div></div>}
  </>;
}

function GeneralSettings({ connected, thinkingBusy, thinkingFeedback, models, levels, currentModel, currentThinking, permission, onSetModel, onSetThinkingLevel, onSetPermission }: {
  connected: boolean;
  thinkingBusy: boolean;
  thinkingFeedback: string;
  models: ModelInfo[];
  levels: ThinkingLevel[];
  currentModel?: ModelInfo;
  currentThinking?: ThinkingLevel;
  permission: PermissionMode;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinkingLevel: (level: ThinkingLevel) => void;
  onSetPermission: (mode: PermissionMode) => void;
}) {
  const thinkingReason = thinkingUnavailableReason(currentModel, levels);
  const [openSelect, setOpenSelect] = useState<"model" | "thinking" | "permission" | null>(null);
  const toggle = (key: "model" | "thinking" | "permission") => (next: boolean) => setOpenSelect(next ? key : null);
  return <>
    <header className="settings-heading"><h1>常规</h1></header>
    <section className="settings-band">
      <SettingRow title="当前模型" description="切换当前助理会话使用的模型。">
        <CompactSelect ariaLabel="当前模型" open={openSelect === "model"} onOpenChange={toggle("model")} value={currentModel && currentModel.provider !== "unknown" ? `${currentModel.provider}/${currentModel.id}` : ""} placeholder="选择模型" options={models.map(model => ({ value: `${model.provider}/${model.id}`, label: `${model.name || model.id} · ${model.provider}` }))} onChange={value => { const model = models.find(entry => `${entry.provider}/${entry.id}` === value); if (model) onSetModel(model.provider, model.id); }} />
      </SettingRow>
      <SettingRow title="思考级别" description={thinkingReason || "调整模型的思考深度。"}>
        <CompactSelect disabled={!connected || thinkingBusy || Boolean(thinkingReason)} ariaLabel="思考级别" open={openSelect === "thinking"} onOpenChange={toggle("thinking")} value={currentThinking ?? ""} placeholder="选择级别" options={levels.map(level => ({ value: level, label: level }))} onChange={value => onSetThinkingLevel(value as ThinkingLevel)} />
      </SettingRow>
      {thinkingFeedback && <p role="status">{thinkingFeedback}</p>}
      <SettingRow title="权限模式" description="控制此连接中助手使用本地工具的范围。">
        <CompactSelect ariaLabel="权限模式" open={openSelect === "permission"} onOpenChange={toggle("permission")} value={permission} options={(Object.keys(permissionLabels) as PermissionMode[]).map(mode => ({ value: mode, label: permissionLabels[mode] }))} onChange={value => onSetPermission(value as PermissionMode)} />
      </SettingRow>
    </section>
  </>;
}

function AppearanceSettings({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  const [sizeText, setSizeText] = useState(String(appearance.messageFont));
  const updateSize = (text: string) => {
    setSizeText(text);
    const messageFont = Number(text);
    if (Number.isInteger(messageFont) && messageFont >= 12 && messageFont <= 22 && messageFont !== appearance.messageFont) {
      void appearance.selectReading({ messageFont });
    }
  };
  return <>
    <header className="settings-heading"><h1>外观</h1></header>
    <div className="settings-section-block"><h2>界面设置</h2><p>调整工作台界面的密度与强调色。</p></div>
    <section className="settings-band">
      <SettingRow title="颜色模式" description="选择此工作台使用的配色。">
        <div className="segmented" aria-label="颜色模式">
          {([["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]] as const).map(([value, label]) =>
            <button type="button" key={value} aria-pressed={appearance.mode === value} className={appearance.mode === value ? "active" : ""}
              disabled={appearance.pending} onClick={() => void appearance.select(value)}>{label}</button>)}
        </div>
        {appearance.error && <p role="alert">{appearance.error}</p>}
      </SettingRow>
      <SettingRow title="界面密度" description="控制侧边栏与设置表单的间距。">
        <div className="segmented" aria-label="界面密度">{([["compact", "紧凑"], ["comfortable", "舒适"]] as const).map(([density, label]) =>
          <button type="button" aria-pressed={appearance.density === density} className={appearance.density === density ? "active" : ""}
            key={density} onClick={() => void appearance.selectReading({ density })}>{label}</button>)}</div>
      </SettingRow>
      <SettingRow title="强调色" description="用于选中状态和主操作。">
        <div className="swatches">{([["indigo", "靛蓝"], ["violet", "紫色"], ["blue", "蓝色"]] as const).map(([value, label]) =>
          <button type="button" aria-label={label + "强调色"} title={label} aria-pressed={appearance.accent === value}
            className={value} key={value} onClick={() => void appearance.selectReading({ accent: value })} />)}</div>
      </SettingRow>
      <SettingRow title="消息字号" description="普通对话与团队消息，12–22 像素。">
        <div className="px-input"><input aria-label="消息字号" type="number" min="12" max="22" value={sizeText}
          onChange={event => updateSize(event.target.value)} onBlur={() => setSizeText(String(appearance.messageFont))}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} /><span>px</span></div>
      </SettingRow>
      {appearance.readingError && <p className="settings-error" role="alert">{appearance.readingError}</p>}
    </section>
  </>;
}

function CapabilityPage({ kind, commands, connected, onUseCommand }: {
  kind: "skills" | "commands";
  commands: BridgeCommand[];
  connected: boolean;
  onUseCommand: (command: BridgeCommand) => void;
}) {
  const [query, setQuery] = useState("");
  const sourceLabels = { extension: "扩展命令", prompt: "提示模板", skill: "技能" };
  const scopeLabels = { user: "用户", project: "项目", temporary: "本次加载" };
  const descriptions = {
    extension: "由扩展直接处理；是否调用模型取决于该命令。",
    prompt: "将参数填入提示模板，交给当前模型处理。",
    skill: "加载技能指令，交给当前模型处理；不会创建子代理。",
  };
  const visible = commands.filter(command => `${command.name} ${command.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <header className="settings-heading"><h1>{kind === "skills" ? "技能" : "命令"}</h1><p>{kind === "skills" ? "当前会话发现的技能。使用 /skill:名称 加载指令，模型也可根据任务主动读取技能。" : "当前会话可调用的扩展命令、提示模板与技能。工具调用由模型选择，不等同于斜杠命令。"}</p></header>
    <div className="capability-toolbar"><label>搜索<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="名称或描述" /></label><span>{visible.length} / {commands.length}</span></div>
    {!connected && <p className="capability-notice" role="status">连接尚未就绪，列表可能不是最新状态。</p>}
    <p className="capability-notice">插入后可补充任务和参数，再发送执行。</p>
    <section className="settings-band capability-list">{visible.length ? visible.map(command => <article className="capability-card" key={`${command.source}-${command.name}`}>
      <div className="capability-content"><div className="capability-title"><code>/{command.name}</code><span className="source-badge">{sourceLabels[command.source]}</span></div><p>{command.description || "此能力未提供描述。"}</p><small>{descriptions[command.source]}</small>
        <details className="capability-source"><summary>来源</summary>{command.sourceInfo ? <dl><dt>范围</dt><dd>{scopeLabels[command.sourceInfo.scope]}</dd><dt>来源</dt><dd>{command.sourceInfo.source}</dd><dt>类型</dt><dd>{command.sourceInfo.origin === "package" ? "资源包" : "直接加载"}</dd><dt>路径</dt><dd><code>{command.sourceInfo.path}</code></dd>{command.sourceInfo.baseDir && <><dt>基准目录</dt><dd><code>{command.sourceInfo.baseDir}</code></dd></>}</dl> : <p>当前会话未提供来源信息。</p>}</details>
      </div><button type="button" className="capability-use" disabled={!connected} aria-label={`插入 /${command.name} 到聊天`} onClick={() => onUseCommand(command)}>插入聊天</button>
    </article>) : <div className="list-empty">{query.trim() ? "没有匹配的能力。" : connected ? "当前列表没有可用能力。" : "连接后可获取当前会话能力。"}</div>}</section>
  </>;
}

function SubagentsPage({ commands, connected, onUseCommand }: { commands: BridgeCommand[]; connected: boolean; onUseCommand: (command: BridgeCommand) => void }) {
  const marker = commands.find(command => command.source === "extension" && command.name === "labpilot-agents");
  return <>
    <header className="settings-heading"><h1>子代理</h1><p>子代理在独立上下文中完成委派任务；技能与提示模板作用于当前对话。</p></header>
    <section className="settings-band capability-list">{marker && connected ? <>
      {subagentRoles.map(role => <article className="capability-card" key={role.id}><div className="capability-content"><div className="capability-title"><strong>{role.name}</strong><span className="source-badge">只读 · {role.tools.join(" / ")}</span></div><p>{role.description}</p><code>请使用 {role.id} 子代理完成：你的任务</code><details className="capability-source"><summary>注入角色提示词的 Skills</summary><ul>{role.skills.map(skill => <li key={skill}><code>skills/{skill}/SKILL.md</code></li>)}</ul></details></div></article>)}
      <article className="capability-card"><div className="capability-content"><p>继承当前模型与思考级别，仅可读取项目文件和列出目录。按角色注入已有 Skills 原文；不提供 PDF 提取、联网检索、实时 GPU 检查或业务 API。请提供论文文本、日志和有来源的实验记录。</p><p>不会执行 shell、测试、编辑、训练或继续委派。需要业务操作时交回主代理，沿用 API 校验与审批。每次最多 120 秒；Skill 缺失或超出提示词预算时拒绝启动。</p><small>在聊天中描述委派任务，由当前模型调用子代理工具。</small></div><button type="button" className="capability-use" onClick={() => onUseCommand(marker)}>查看已安装角色</button></article>
    </> : <div className="list-empty">{connected ? "未安装子代理执行器。当前技能和提示模板仍可使用。" : "连接后可确认子代理安装状态。"}</div>}</section>
  </>;
}

function UsagePage({ usage }: { usage: UsageStats | null }) {
  const [range, setRange] = useState<7 | 30>(30);
  const today = dayKey(Date.now());
  const month = useMemo(() => calendarWindow(usage?.days ?? [], 30, today), [today, usage]);
  const rangeDays = month.slice(-range);
  // Rank once per month so the same model keeps its color in both ranges.
  const monthly = useMemo(() => dailySeries(month), [month]);

  return <>
    <header className="settings-heading"><h1>使用统计</h1><p>基于本地会话记录的真实用量统计。</p></header>
    <div className="stat-cards">
      <StatCard label="累计 Token 数" value={usage ? formatTokens(usage.totals.tokens) : "--"} />
      <StatCard label="峰值单日 Token 数" value={usage ? formatTokens(usage.peakDayTokens) : "--"} />
      <StatCard label="最长聊天时长" value={usage ? (usage.longestChatMinutes >= 60 ? `${Math.floor(usage.longestChatMinutes / 60)} 小时 ${usage.longestChatMinutes % 60} 分钟` : `${usage.longestChatMinutes} 分钟`) : "--"} />
      <StatCard label="当前连续天数" value={usage ? `${usage.currentStreakDays} 天` : "--"} />
      <StatCard label="最长连续天数" value={usage ? `${usage.longestStreakDays} 天` : "--"} />
    </div>
    <section className="usage-panel">
      <div className="usage-panel-head"><strong>每日 Token 用量</strong>
        <div className="segmented">{([7, 30] as const).map(value => <button type="button"
          className={range === value ? "active" : ""} aria-pressed={range === value} key={value}
          onClick={() => setRange(value)}>近 {value} 日</button>)}</div>
      </div>
      {rangeDays.some(day => day.messages) ? <TrendChart key={range} days={rangeDays} monthly={monthly} /> :
        <div className="list-empty">{usage ? `近 ${range} 日没有对话记录。` : "正在读取本地记录…"}</div>}
    </section>
    <section className="usage-panel">
      <div className="usage-panel-head"><strong>对话活跃度</strong></div>
      {usage?.days.length ? <ActivityCalendar history={usage.days} today={today} /> :
        <div className="list-empty">完成一次对话后，这里会显示每日 Token 活动热力图。</div>}
    </section>
  </>;
}

function StatCard({ label, value }: { label: string; value: string }) {
  return <div className="stat-card"><strong>{value}</strong><span>{label}</span></div>;
}

type UsageDay = UsageStats["days"][number];

function calendarWindow(history: UsageDay[], count: number, today: string) {
  const records = new Map(history.map(record => [record.day, record]));
  // Use local noon and advance calendar dates so DST never skips a day.
  const cursor = new Date(today + "T12:00:00");
  cursor.setDate(cursor.getDate() - count + 1);
  return Array.from({ length: count }, (): UsageDay => {
    const day = dayKey(cursor.getTime());
    cursor.setDate(cursor.getDate() + 1);
    return records.get(day) ?? { day, tokens: 0, messages: 0, byModel: {} };
  });
}

function dailySeries(days: UsageDay[]) {
  const totals = new Map<string, number>();
  for (const day of days) {
    for (const [key, tokens] of Object.entries(day.byModel)) {
      if (tokens > 0) totals.set(key, (totals.get(key) ?? 0) + tokens);
    }
  }
  const sorted = [...totals.keys()].sort((a, b) => totals.get(b)! - totals.get(a)!);
  const series = sorted.slice(0, 5).map((label, index) => ({
    label, color: chartColors[index], values: days.map(d => d.byModel[label] ?? 0),
  }));
  if (sorted.length > 5) {
    const others = sorted.slice(5);
    series.push({
      label: "其他模型", color: "var(--wb-muted)",
      values: days.map(d => others.reduce((sum, key) => sum + (d.byModel[key] ?? 0), 0)),
    });
  }
  return series;
}

const shortDate = (day: string) => day.slice(5).replace("-", "/");

function TrendChart({ days, monthly }: { days: UsageDay[]; monthly: ReturnType<typeof dailySeries> }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [tabStop, setTabStop] = useState(days.length - 1);
  const [focused, setFocused] = useState<number | null>(null);
  const series = monthly.map(s => ({ ...s, values: s.values.slice(-days.length) })).filter(s => s.values.some(Boolean));
  const total = days.reduce((sum, day) => sum + day.tokens, 0);
  const maximum = Math.max(1, ...days.map(day => day.tokens));
  const active = hover ?? focused ?? selected;
  const label = (i: number) => {
    const details = series.filter(s => s.values[i] > 0).map(s => s.label + " " + s.values[i]);
    return [days[i].day, days[i].tokens + " Token", ...details].join(" · ");
  };
  return <div className="usage-series">
    <div className="usage-summary">
      <span>{active === null ? shortDate(days[0].day) + " – " + shortDate(days[days.length - 1].day) : days[active].day}</span>
      <strong>{(active === null ? total : days[active].tokens).toLocaleString("zh-CN")} Token</strong>
    </div>
    <div className="usage-bars" role="group" aria-label="每日 Token 用量" onMouseLeave={() => setHover(null)}>
      {days.map((day, i) => <button type="button" key={day.day} data-date={day.day}
        aria-label={label(i)} aria-pressed={selected === i} title={label(i)} tabIndex={i === tabStop ? 0 : -1}
        onFocus={event => {
          setTabStop(i);
          if (event.currentTarget.matches(":focus-visible")) setFocused(i);
        }} onBlur={() => setFocused(null)}
        onMouseEnter={() => setHover(i)} onClick={() => setSelected(current => current === i ? null : i)}
        onKeyDown={event => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const next = event.key === "ArrowLeft" ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling;
            if (next instanceof HTMLButtonElement) {
              setHover(null);
              next.focus();
            }
          }
        }}>
        <span className="usage-column" aria-hidden="true">
          {series.map(s => s.values[i] > 0 && <i key={s.label}
            style={{ height: 100 * s.values[i] / maximum + "%", background: s.color }} />)}
        </span>
        {(days.length === 7 || i % 6 === 0 || i === days.length - 1) &&
          <span className="usage-tick" aria-hidden="true">{shortDate(day.day)}</span>}
      </button>)}
    </div>
    <div className="chart-legend">{series.map(s => <span key={s.label}>
      <i style={{ background: s.color }} />{s.label}
      {active !== null && <b>{s.values[active].toLocaleString("zh-CN")}</b>}
    </span>)}</div>
  </div>;
}

function ActivityCalendar({ history, today }: { history: UsageDay[]; today: string }) {
  const trailing = (new Date(today + "T12:00:00").getDay() + 6) % 7;
  const days = calendarWindow(history, 14 * 7 + trailing + 1, today);
  const peak = Math.max(1, ...days.map(d => d.tokens));
  const active = days.filter(day => day.messages > 0).length;
  return <div className="activity-calendar">
    <div className="activity-weeks" role="img" aria-label={`近 15 周共活跃 ${active} 天`}>
      {Array.from({ length: 15 }, (_, week) => {
        const entries = days.slice(week * 7, week * 7 + 7);
        const month = entries[0].day.slice(5, 7);
        const nextWeek = days[(week + 1) * 7];
        const showMonth = week === 0 ? nextWeek?.day.slice(5, 7) === month : month !== days[(week - 1) * 7].day.slice(5, 7);
        return <div className="activity-week" key={entries[0].day}>
          <span>{showMonth && Number(month) + "月"}</span>
          {entries.map(cell => <i key={cell.day} data-level={Math.ceil(4 * cell.tokens / peak)}
            title={cell.day + " · " + cell.tokens.toLocaleString("zh-CN") + " Token"} />)}
        </div>;
      })}
    </div>
    <div className="activity-key"><strong>{active} 天</strong><span>近 15 周有对话记录</span>
      <div aria-hidden="true">少{[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level} />)}多</div>
    </div>
  </div>;
}

function ConnectionFooter({ project, connected, settings }: { project: string; connected: boolean; settings: ModelSettings | null }) {
  const configuredEndpoint = localStorage.getItem("labpilot.bridgeEndpoint");
  const endpoint = configuredEndpoint || `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`;
  const tokenKey = `labpilot.bridgeToken:${endpoint}`;
  const storedToken = localStorage.getItem(tokenKey) ?? (configuredEndpoint ? "" : localStorage.getItem("labpilot.bridgeToken")) ?? "";
  const [tokenDraft, setTokenDraft] = useState({ endpoint, value: storedToken, saved: false });
  const token = tokenDraft.endpoint === endpoint ? tokenDraft.value : storedToken;
  const saved = tokenDraft.endpoint === endpoint && tokenDraft.saved;
  return <section className="settings-band connection-list">
    <SettingRow title="Agent Bridge" description="当前执行环境的 WebSocket 端点"><code>{endpoint}</code></SettingRow>
    <SettingRow title="状态" description="当前 RPC 连接。"><span className={`connection-status ${connected ? "online" : ""}`}>{connected ? "已连接" : "离线"}</span></SettingRow>
    <SettingRow title="项目" description="执行环境中的项目工作目录。"><code>{project || "未连接"}</code></SettingRow>
    <SettingRow title="模型配置" description="此工作区的 models.json 路径。"><code>{settings?.configPath ?? "加载中..."}</code></SettingRow>
    <SettingRow title="访问令牌" description="服务器部署时与 LABPILOT_AUTH_TOKEN 保持一致；修改后刷新页面生效。">
      <div className="token-row">
        <input aria-label="访问令牌" type="password" value={token} onChange={event => setTokenDraft({ endpoint, value: event.target.value, saved: false })} placeholder="部署鉴权令牌，本地可留空" />
        <button onClick={() => { const value = token.trim(); localStorage.setItem(tokenKey, value); setTokenDraft({ endpoint, value, saved: true }); }}>{saved ? "已保存" : "保存"}</button>
      </div>
    </SettingRow>
  </section>;
}

function CompactSelect({ disabled = false, value, options, onChange, ariaLabel, placeholder, open, onOpenChange }: {
  value: string;
  disabled?: boolean;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open, onOpenChange]);
  return <div className="compact-select" ref={containerRef}>
    <button type="button" disabled={disabled} aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} className={open ? "open" : ""} onClick={() => onOpenChange(!open)}>
      <span className={currentLabel(value, options, placeholder) ? "" : "placeholder"}>{currentLabel(value, options, placeholder)}</span>
      <ChevronDown size={14} />
    </button>
    {open && !disabled && <div className="compact-select-menu" role="listbox" aria-label={ariaLabel}>
      {options.map(option => <button type="button" role="option" aria-selected={option.value === value} key={option.value} onClick={() => { onChange(option.value); onOpenChange(false); }}>{option.value === value ? <Check size={13} /> : <i />}<span>{option.label}</span></button>)}
    </div>}
  </div>;
}

function currentLabel(value: string, options: Array<{ value: string; label: string }>, placeholder?: string): string {
  return options.find(option => option.value === value)?.label ?? placeholder ?? "选择";
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) { return <label className="settings-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
function SettingRow({ title, description, children }: { title: string; description: string; children: React.ReactNode }) { return <div className="setting-row"><span><strong>{title}</strong><small>{description}</small></span><div>{children}</div></div>; }

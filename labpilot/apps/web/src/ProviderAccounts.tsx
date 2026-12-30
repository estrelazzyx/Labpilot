import { useEffect, useState } from "react";
import "./provider-accounts.css";

export interface ProviderAccount {
  providerId: string;
  name: string;
  loginLabel: string;
  storedType: "api_key" | "oauth" | null;
  configured: boolean;
  authType: "api_key" | "oauth" | null;
  operationId: string | null;
}
export type AccountCommand =
  | { type: "get_provider_accounts" }
  | { type: "start_provider_login" | "logout_provider_account"; providerId: string }
  | { type: "cancel_provider_login"; operationId: string }
  | { type: "respond_provider_login"; operationId: string; promptId: string; value: string };
export interface AccountResult {
  accounts?: ProviderAccount[];
  operationId?: string;
  status?: "completed" | "saved_refresh_failed";
  accepted?: boolean;
  cancelled?: boolean;
}
export type AccountPrompt =
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: { id: string; label: string; description?: string }[] };
export type AccountNotice =
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: "info"; message: string; links?: { url: string; label?: string }[] }
  | { type: "progress"; message: string };
export type AccountEvent =
  | { type: "provider_account_event"; operationId: string; providerId: string; event: AccountNotice }
  | { type: "provider_account_prompt"; operationId: string; providerId: string; promptId: string; prompt: AccountPrompt }
  | { type: "provider_account_prompt_closed"; operationId: string; promptId: string }
  | { type: "provider_account_finished"; operationId: string; providerId: string; status: "completed" | "cancelled" | "failed" | "saved_refresh_failed" };
export interface ProviderAccountsProps {
  sendCommand: (command: AccountCommand) => Promise<AccountResult>;
  subscribe: (listener: (event: AccountEvent) => void) => () => void;
  connected: boolean;
}

function AccountLink({ url, children }: { url: string; children: React.ReactNode }) {
  let safe = false;
  try { safe = ["https:", "http:"].includes(new URL(url).protocol); } catch { /* Invalid provider URL. */ }
  return safe ? <a href={url} target="_blank" rel="noopener noreferrer">{children}</a> : <span>授权链接无效</span>;
}

export function ProviderAccounts({ sendCommand, subscribe, connected }: ProviderAccountsProps) {
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [active, setActive] = useState<{ operationId: string; providerId: string } | null>(null);
  const [prompt, setPrompt] = useState<Extract<AccountEvent, { type: "provider_account_prompt" }> | null>(null);
  const [notices, setNotices] = useState<AccountNotice[]>([]);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const refresh = async () => {
    const result = await sendCommand({ type: "get_provider_accounts" });
    setAccounts(result.accounts ?? []);
    const running = result.accounts?.find(account => account.operationId);
    if (running?.operationId) setActive({ operationId: running.operationId, providerId: running.providerId });
  };
  useEffect(() => {
    const unsubscribe = subscribe(event => {
      if (event.type === "provider_account_prompt_closed") {
        setPrompt(current => current?.promptId === event.promptId ? null : current);
        setValue("");
        return;
      }
      if (event.type === "provider_account_finished") {
        setActive(current => current?.operationId === event.operationId ? null : current);
        setPrompt(current => current?.operationId === event.operationId ? null : current);
        setNotices([]);
        setValue("");
        setMessage(event.status === "completed" ? "已连接供应商。" : event.status === "saved_refresh_failed" ? "凭据已保存，但模型刷新失败。请刷新工作区。" : event.status === "cancelled" ? "已取消登录。" : "供应商登录失败，请重试。");
        void refresh().catch(() => setMessage("无法刷新供应商状态。"));
      } else {
        setActive({ operationId: event.operationId, providerId: event.providerId });
        if (event.type === "provider_account_prompt") { setPrompt(event); setValue(""); }
        else setNotices(current => [...current.filter(notice => JSON.stringify(notice) !== JSON.stringify(event.event)).slice(-9), event.event]);
      }
    });
    if (connected) void refresh().catch(() => setMessage("无法加载供应商账号。"));
    else { setActive(null); setPrompt(null); setNotices([]); setValue(""); }
    return unsubscribe;
  }, [sendCommand, subscribe, connected]);
  const run = async (command: AccountCommand) => {
    setBusy(true);
    setMessage("");
    if (command.type === "start_provider_login") { setNotices([]); setPrompt(null); setValue(""); }
    try {
      const result = await sendCommand(command);
      if (command.type === "start_provider_login" && result.operationId) {
        setActive({ operationId: result.operationId, providerId: command.providerId });
      }
      if (command.type === "logout_provider_account") {
        setMessage(result.status === "saved_refresh_failed" ? "凭据已移除，但模型刷新失败。" : "已移除保存的供应商凭据，环境变量中的凭据仍可能生效。");
        await refresh();
      }
      if (command.type === "get_provider_accounts") setAccounts(result.accounts ?? []);
    } catch { setMessage("账号操作失败，请检查连接后重试。"); }
    finally { setBusy(false); }
  };
  return <section className="provider-accounts" aria-label="供应商账号">
    <div className="provider-accounts-heading"><div><h2>供应商账号</h2><p>通过供应商授权为当前 LabPilot 工作区连接模型账号。</p></div><button disabled={!connected || busy} onClick={() => void run({ type: "get_provider_accounts" })}>刷新</button></div>
    {!connected && <p>连接工作区后即可管理供应商账号。</p>}
    {connected && accounts.length === 0 && <p>尚未加载可登录的供应商。</p>}
    <div className="provider-account-list">{accounts.map(account => <div className="provider-account-row" key={account.providerId}><div><strong>{account.name}</strong><small>{account.storedType === "oauth" ? "已保存 OAuth 凭据（未实时验证）" : account.configured ? "已配置 API 凭据" : "未连接"}</small></div><div><button disabled={!connected || busy || Boolean(active)} onClick={() => void run({ type: "start_provider_login", providerId: account.providerId })}>{account.storedType === "oauth" ? "重新登录" : account.loginLabel}</button>{account.storedType && <button disabled={!connected || busy || Boolean(active)} onClick={() => { if (window.confirm(`从此共享工作区移除 ${account.name} 已保存的凭据？`)) void run({ type: "logout_provider_account", providerId: account.providerId }); }}>断开连接</button>}</div></div>)}</div>
    {active && <div className="provider-login" role="region" aria-label="供应商登录"><div className="provider-accounts-heading"><strong>正在连接 {active.providerId}</strong><button disabled={busy || !connected} onClick={() => void run({ type: "cancel_provider_login", operationId: active.operationId })}>取消登录</button></div>
      {notices.map((notice, index) => <div key={index}>{notice.type === "auth_url" ? <><p>{notice.instructions}</p><AccountLink url={notice.url}>打开授权页面</AccountLink></> : notice.type === "device_code" ? <><p>请在供应商页面输入验证码 <code>{notice.userCode}</code>。</p><AccountLink url={notice.verificationUri}>打开设备授权页面</AccountLink>{notice.expiresInSeconds && <small>有效期为 {Math.ceil(notice.expiresInSeconds / 60)} 分钟。</small>}</> : <><p>{notice.message}</p>{notice.type === "info" && notice.links?.map(link => <AccountLink key={link.url} url={link.url}>{link.label ?? "打开供应商页面"}</AccountLink>)}</>}</div>)}
      {prompt && <form onSubmit={event => {
        event.preventDefault();
        if (prompt.prompt.type === "select" && !prompt.prompt.options.some(option => option.id === value)) return;
        void run({ type: "respond_provider_login", operationId: prompt.operationId, promptId: prompt.promptId, value });
      }}>
        {prompt.prompt.type === "select" ? <fieldset className="provider-login-options" disabled={busy || !connected}>
          <legend>{prompt.prompt.message}</legend>
          {prompt.prompt.options.map(option => <button type="button" key={option.id} aria-pressed={value === option.id} onClick={() => setValue(option.id)}>
            <span>{option.label}</span>{option.description && <small>{option.description}</small>}
          </button>)}
        </fieldset> : <label>{prompt.prompt.message}<input type={prompt.prompt.type === "secret" ? "password" : "text"} autoComplete="off" value={value} placeholder={prompt.prompt.placeholder} onChange={event => setValue(event.target.value)} /></label>}
        <button disabled={busy || !connected || (prompt.prompt.type === "select" && !prompt.prompt.options.some(option => option.id === value))}>继续</button>
      </form>}
    </div>}
    <p role="status">{message}</p>
  </section>;
}

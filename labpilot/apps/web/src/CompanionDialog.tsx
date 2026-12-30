import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import type { CompanionMode, TaskTemplate } from "./agent/desktop-wire";
import "./companion-dialog.css";

type Request = (command: ClientCommand, timeout?: number) => Promise<unknown>;
type Device = { id: string; alias: string; state: "active" | "expired"; pairedAt: number; lastSeen: number; expires: number };
type Audit = { id: string; device: string; alias: string; at: number; action: "start" | "pause" | "resume"; outcome: "accepted" | "rejected"; turn?: string };
type Binding = { active: boolean; occupied?: boolean; origin?: string; mode?: CompanionMode; pairExpiry?: number; devices: Device[]; audit: Audit[]; code?: string; pairAlias?: string };
const actions = { start: "启动", pause: "暂停", resume: "继续" };
const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const time = (value: number) => date.format(value);

const modes: Record<CompanionMode, { name: string; help: string; placeholder: string }> = {
  tailscale: { name: "Tailscale 私网", help: "用现有 Serve 地址。实际直连或中继请用 tailscale status / ping 核对。",
    placeholder: "https://电脑名.tailnet名.ts.net" },
  private_https: { name: "自有私网 HTTPS", help: "适合同一局域网或经 WireGuard 中心节点接入。反代只转到这台电脑的 127.0.0.1:8799。",
    placeholder: "https://labpilot.home.arpa" },
  loopback: { name: "仅本机预览", help: "在电脑的浏览器试用。手机无法使用电脑的回环地址。",
    placeholder: "http://127.0.0.1:8799" },
};

export function CompanionDialog({ project, teamId, chatId, teamName, request, onClose, onOpenTask }: {
  project: string; teamId: string; chatId: string; teamName: string; request: Request; onClose: () => void; onOpenTask: (turn: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [binding, setBinding] = useState<Binding>();
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [selected, setSelected] = useState("");
  const [origin, setOrigin] = useState("");
  const [mode, setMode] = useState<CompanionMode>("tailscale");
  const [privateConfirmed, setPrivateConfirmed] = useState(false);
  const [diagnosis, setDiagnosis] = useState<{ staticReady: boolean; listenerReady: boolean }>();
  const [copied, setCopied] = useState(false);
  const [alias, setAlias] = useState("");
  const [problem, setProblem] = useState("");
  const [syncProblem, setSyncProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const scope = { scope: project, teamId, chatId };
    const sync = async () => {
      const started = generation.current;
      try {
        const status = await request({ type: "desktop_companion_status", ...scope }, 3000) as Binding;
        if (!current || generation.current !== started) return;
        setSyncProblem(false);
        setBinding(previous => {
          if (previous?.code && status.active && status.pairExpiry === previous.pairExpiry && status.pairExpiry && status.pairExpiry > Date.now()) {
            return { ...status, code: previous.code, pairAlias: previous.pairAlias };
          }
          return status;
        });
        if (status.origin) setOrigin(status.origin);
        if (status.mode) setMode(status.mode);
      } catch {
        if (current && generation.current === started) setSyncProblem(true);
      } finally {
        if (current) timer = setTimeout(() => void sync(), 2000);
      }
    };
    void (request({ type: "desktop_task_templates" }) as Promise<TaskTemplate[]>)
      .then(saved => { if (current) setTemplates(saved); })
      .catch(error => { if (current) setProblem(error.message); });
    void sync();
    return () => { current = false; clearTimeout(timer); panel?.close(); };
  }, [project, teamId, chatId, request]);

  const template = templates.find(item => item.id === selected);
  const change = async (op: "enable" | "pair" | "revoke" | "stop", deviceId?: string) => {
    if (busy || (op === "enable" && (!template || !origin || mode === "private_https" && !privateConfirmed))) return;
    generation.current++;
    setBusy(true); setProblem("");
    try {
      const scope = { scope: project, teamId, chatId };
      const command: ClientCommand = op === "enable" && template ? { ...scope, type: "desktop_companion_enable", origin: origin.trim(),
        templateId: template.id, revision: template.revision, alias: alias.trim(), mode, ...(mode === "private_https" ? { privateConfirmed } : {}) }
        : op === "pair" ? { ...scope, type: "desktop_companion_pair_code", alias: alias.trim() }
        : op === "revoke" && deviceId ? { ...scope, type: "desktop_companion_revoke_device", deviceId }
        : { ...scope, type: "desktop_companion_revoke" };
      const result = await request(command, 7000) as Binding;
      generation.current++;
      setBinding(previous => op === "revoke" && previous?.code && result.pairExpiry === previous.pairExpiry
        ? { ...result, code: previous.code, pairAlias: previous.pairAlias } : result);
      setSyncProblem(false);
      if (op === "enable" || op === "pair") setAlias("");
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const diagnose = async () => {
    try {
      const result = await request({ type: "desktop_companion_diagnostic", scope: project, teamId, chatId }, 5000);
      setDiagnosis(result as { staticReady: boolean; listenerReady: boolean });
    } catch { setProblem("暂时无法完成本机自检。"); }
  };
  const copyAddress = async (address: string) => {
    try { await navigator.clipboard.writeText(address); setCopied(true); }
    catch { setProblem("剪贴板不可用，可选中上方地址手动复制。"); }
  };
  const aliasField = <label>设备别名（可选）<input maxLength={20} value={alias} onChange={event => setAlias(event.target.value)}
    placeholder="例如：工作手机" autoComplete="off" /></label>;
  const count = binding?.devices.filter(device => device.state === "active").length ?? 0;
  return <dialog className="team-model-dialog companion-dialog" ref={dialog} aria-labelledby="companion-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h3 id="companion-dialog-title">手机助手</h3>
      <button type="button" aria-label="关闭手机助手" disabled={busy} onClick={onClose}><X size={17} /></button></header>
    <div className="team-model-dialog-body">
      <p>{teamName} · 仅当前群聊</p>
      <p>手机可确认启动、暂停或继续授权任务。配对码五分钟有效，一次使用。Bridge 重启后需重新配对。</p>
      {syncProblem && <p role="status">暂时无法核对设备，显示上次读取结果。</p>}
      {binding?.occupied && <p role="status">另一个群聊已启用手机助手。请回原群聊管理。</p>}
      {binding?.active ? <>
        <section className="companion-pairing" aria-label="添加设备">
          <div className="companion-address"><div><small>{modes[binding.mode ?? "tailscale"].name}</small>
            <strong>{binding.origin}</strong></div>
            {binding.origin && <button type="button" onClick={() => void copyAddress(binding.origin!)}>{copied ? "地址已复制" : "复制地址"}</button>}
          </div>
          {binding.code && <label>{binding.pairAlias}的一次性配对码<input value={binding.code} readOnly autoComplete="off" onFocus={event => event.currentTarget.select()} /></label>}
          <button type="button" className="companion-stop" onClick={() => void change("stop")} disabled={busy}>停用此群聊的手机助手</button>
        </section>
        <form className="companion-add" onSubmit={event => { event.preventDefault(); void change("pair"); }}>
          {aliasField}<button type="submit" disabled={busy || count >= 4}>生成新设备配对码</button>
        </form>
        <section aria-label="已配对设备">
          <h4>设备会话 <small>{count}/4</small></h4>
          {binding.devices.length ? <ul className="companion-devices">{binding.devices.map(device => <li key={device.id}>
            <div><strong>{device.alias}</strong> <small>{device.state === "active" ? "授权有效" : "已过期"} · 会话 {device.id.slice(-6)}</small>
              <small>最近连接 {time(device.lastSeen)} · 到期 {time(device.expires)}</small></div>
            <button type="button" aria-label={"撤销 " + device.alias} disabled={busy}
              onClick={() => void change("revoke", device.id)}>{device.state === "active" ? "撤销" : "移除"}</button>
          </li>)}</ul> : <p>尚无已配对设备。</p>}
          <p>别名由你填写。授权有效表示会话未过期，手机可能离线。</p>
        </section>
      </> : binding && !binding.occupied && <form onSubmit={event => { event.preventDefault(); void change("enable"); }}>
        <label>已保存的任务模板<select required value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">选择任务模板</option>{templates.map(item => <option key={item.id} value={item.id}>{item.title} · v{item.revision}</option>)}
        </select></label>
        {!templates.length && <p>在「项目交付物 → 任务模板」保存任务要求。</p>}
        <label>连接方式<select className="companion-mode" value={mode} onChange={event => {
          const next = event.target.value as CompanionMode;
          setMode(next); setOrigin(next === "loopback" ? modes.loopback.placeholder : ""); setPrivateConfirmed(false); setDiagnosis(undefined);
        }}>{Object.entries(modes).map(([key, entry]) => <option key={key} value={key}>{entry.name}</option>)}</select></label>
        <p>{modes[mode].help}</p>
        <label>手机访问地址<input value={origin} placeholder={modes[mode].placeholder} maxLength={180}
          onChange={event => setOrigin(event.target.value)} autoComplete="off" required /></label>
        {mode === "private_https" && <label className="companion-notice"><input type="checkbox" checked={privateConfirmed}
          onChange={event => setPrivateConfirmed(event.target.checked)} />我已确认此地址仅授权私网可访问，手机信任其 HTTPS 证书</label>}
        {aliasField}
        <button type="submit" disabled={busy || !template || !origin || mode === "private_https" && !privateConfirmed}>启用并生成配对码</button>
      </form>}
      <section className="companion-check" aria-label="连接自检">
        <button type="button" onClick={() => void diagnose()}>本机自检</button>
        {diagnosis && <p role="status">页面{diagnosis.staticReady ? "已就绪，版本已核对" : "未启动或版本不匹配"} · 宿主接口
          {diagnosis.listenerReady ? "已监听" : "尚未监听，启用时启动"}。请用手机打开地址核对证书和网络。</p>}
      </section>
      <section className="companion-audit" aria-label="手机操作记录">
        <h4>手机操作记录</h4>
        <p>当前群聊最多保留 30 天内最近 50 条。已受理表示电脑接收操作，可打开任务看执行结果。</p>
        {binding?.audit.length ? <ul>{binding.audit.map(item => <li key={item.id}>
          <div><strong>{item.alias} · {actions[item.action]}</strong><small>{time(item.at)} · {item.outcome === "accepted" ? "已受理" : "未受理"} · 会话 {item.device.slice(-6)}</small></div>
          {item.turn && <button type="button" onClick={() => onOpenTask(item.turn!)}>查看任务</button>}
        </li>)}</ul> : <p>暂无操作记录。</p>}
      </section>
      {problem && <p role="alert">{problem}</p>}
    </div>
  </dialog>;
}

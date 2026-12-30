import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ClientCommand, ModelInfo } from "./agent/types";
import type { ModelProbeResult, TeamModel, TeamRole } from "./agent/team-wire";
import "./team-model-readiness.css";

type ModelRequest = (command: ClientCommand, timeout?: number) => Promise<unknown>;
const identity = (model: TeamModel) => JSON.stringify([model.provider, model.id]);

export function useTeamModelChecks(project: string, models: ModelInfo[], loaded: boolean, connected: boolean, request: ModelRequest) {
  const [tested, setTested] = useState<Record<string, ModelProbeResult>>({});
  const [running, setRunning] = useState<string>();
  const busy = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    setTested({});
    return () => { generation.current++; };
  }, [project, models, connected]);
  const inspectModel = (model: TeamModel) => {
    const configured = loaded && connected && models.some(item => item.provider === model.provider && item.id === model.id);
    const picked = !!model.provider && !!model.id;
    const local = !picked ? "请选择厂商与模型" : !connected ? "本机连接已断开" : !loaded ? "正在核对本机配置"
      : configured ? "本地配置可用" : models.some(item => item.provider === model.provider) ? "此模型 ID 不在本机列表"
        : "厂商未授权、缺少凭据或无可用模型";
    return { configured, picked, local, tested: tested[identity(model)], running: running === identity(model) };
  };
  const probe = async (model: TeamModel) => {
    if (busy.current || !inspectModel(model).configured) return;
    const key = identity(model);
    const started = generation.current;
    busy.current = true;
    setRunning(key);
    let result: ModelProbeResult;
    try {
      result = await request({ type: "team_model_probe", scope: project, model: { provider: model.provider, id: model.id }, confirmed: true }, 13_000) as ModelProbeResult;
    } catch {
      result = { status: "failed", elapsedMs: 0 };
    } finally {
      busy.current = false;
      setRunning(undefined);
    }
    if (generation.current === started) setTested(previous => ({ ...previous, [key]: result }));
  };
  return { loaded, connected, inspectModel, probe, busy: running !== undefined };
}

export type TeamModelChecks = ReturnType<typeof useTeamModelChecks>;

const probeStatus: Record<ModelProbeResult["status"], string> = {
  passed: "本次测试通过", failed: "测试失败 · 核对网络、凭据和模型 ID",
  timeout: "测试超时 · 10 秒内未收到结果", missing: "配置已变更 · 请重新核对厂商与模型 ID",
};

export function ModelReadinessRow({ member, checks }: { member: TeamRole; checks: TeamModelChecks }) {
  const { configured, picked, local, tested, running } = checks.inspectModel(member.model);
  return <div className="team-model-readiness-row" data-model-role={member.id}>
    <div className="team-model-readiness-detail">
      <code>{picked ? member.model.provider + " / " + member.model.id : "未选模型"}</code>
      <div className="team-model-readiness-status"><span data-model-configured={configured}>{local}</span>
      {configured && <small role="status" data-model-probe={running ? "running" : tested?.status ?? "untested"}>
        {running ? "正在测试连接…" : tested ? probeStatus[tested.status] : "未测试连接"}
        {tested?.status === "passed" ? " · " + tested.elapsedMs + " ms" : ""}
      </small>}</div>
    </div>
    {configured && <button type="button" disabled={checks.busy} aria-label={"测试连接 " + member.name}
      onClick={() => void checks.probe(member.model)}>测试连接</button>}
  </div>;
}

export function TeamModelDialog({ members, checks, onClose, onProviders, onEditTeam }: {
  members: TeamRole[]; checks: TeamModelChecks; onClose: () => void;
  onProviders: () => void; onEditTeam: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const target = dialog.current;
    target?.showModal();
    return () => target?.close();
  }, []);
  return <dialog className="team-model-dialog" ref={dialog} aria-labelledby="team-model-dialog-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h3 id="team-model-dialog-title">本轮模型就绪检查</h3>
      <button type="button" aria-label="关闭模型检查" onClick={onClose}><X size={17} /></button></header>
    <div className="team-model-dialog-body">
      <p>按当前会话快照和发送范围检查。更新团队配置只影响新会话；恢复本机的原厂商与模型 ID 可继续旧会话。</p>
      <p>点击「测试连接」才发送一条固定短请求，可能消耗少量额度。本地配置可用表示已找到模型，未验证网络。</p>
      <ul>{members.map(member => <li key={member.id}><strong>{member.name}</strong><ModelReadinessRow member={member} checks={checks} /></li>)}</ul>
    </div>
    <footer><button type="button" onClick={onProviders}>打开模型设置</button>
      <button type="button" onClick={onEditTeam}>配置新会话模型</button></footer>
  </dialog>;
}

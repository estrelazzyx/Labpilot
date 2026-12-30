import type { ClientCommand } from "./agent/types";
import type { MaterialInspection, ResearchWorkflow } from "./agent/team-wire";
import type { WorkflowEvidenceLink } from "./agent/knowledge-wire";
import { WorkflowEvidence } from "./WorkflowEvidence";

const cautionLabels: Record<MaterialInspection["cautions"][number], string> = {
  association: "相关性与因果", denominator: "分母", sample: "样本范围", window: "时间窗口", conflict: "来源冲突",
};

export function MaterialClaims({ claims, evidence = [], turn, scope, request, connected, example, isUnavailable, onUnavailable, report }: {
  claims: NonNullable<ResearchWorkflow["materialClaims"]>; evidence?: WorkflowEvidenceLink[]; turn: string;
  scope?: { scope: string; teamId: string; chatId: string };
  request?: (command: ClientCommand, timeout?: number) => Promise<unknown>;
  connected?: boolean; example?: boolean; report?: boolean; isUnavailable?: (index: number) => boolean; onUnavailable?: (index: number) => void;
}) {
  return <ol className="material-claims">{claims.map((claim, index) => {
    const { inspection } = claim;
    const checked = inspection?.check;
    const references = [...new Set([...claim.refs, ...(checked?.refs ?? [])])];
    const links = evidence.filter(link => references.includes(link.index + 1));
    const available = links.length === references.length && links.every(link => link.available && !isUnavailable?.(link.index));
    const conflict = claim.assessment === "conflict" || checked?.state === "source_conflict";
    const label = !available ? (conflict ? "来源冲突 · 部分或全部原始引用不可用" : "原始引用不可用")
      : checked ? checked.label
        : { traceable: "可定位原文 · 内容待核对", insufficient: example ? "证据不足" : "证据不足 · 模型判断，待核对", conflict: "疑似来源冲突 · 待核对" }[claim.assessment];
    const observation = inspection?.observation;
    return <li key={index} data-assessment={available ? claim.assessment : "unavailable"} data-record-check={available ? checked?.state : undefined}>
      <small>{label}</small><strong>{claim.claim}</strong><p>{report ? (claim.reasonSource === "system" ? "系统判定 · " : claim.reasonSource === "model"
        ? "模型说明 · " : "历史理由，来源未确认 · ") : inspection && (example ? "核对说明 · " : "模型说明 · ")}{claim.reason}</p>
      {observation && <small>核对字段 · {observation.metric} · {observation.scope} · {observation.window} · {
        observation.denominator === null ? observation.numerator : observation.numerator + "/" + observation.denominator
      }{observation.causal ? " · 因果主张" : " · 观测"}</small>}
      {!!inspection?.cautions.length && <small>{example ? "核对维度 · " : "模型提示核查 · "}{inspection.cautions.map(caution => cautionLabels[caution]).join("、")}</small>}
      {links.length && scope && request ? <WorkflowEvidence links={links} inline highlights={inspection?.highlights}
        scope={{ ...scope, turn }} request={request} connected={!!connected} onUnavailable={onUnavailable} staticSource={example} />
        : <small>{claim.refs.length ? claim.refs.map(ref => "[" + ref + "]").join(" ") : "未引用原文"}</small>}
    </li>;
  })}</ol>;
}

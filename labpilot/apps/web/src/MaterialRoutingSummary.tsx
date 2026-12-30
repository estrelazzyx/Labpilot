import type { MaterialRouting } from "./agent/team-wire";

const ruleNames: Record<string, string> = { quality: "本组合成题得分较高", price: "两分内按已配置单价", latency: "两分内按测得耗时" };
const number = (value: number | null | undefined, suffix: string) => value == null ? "未知" : value.toFixed(1) + suffix;

export function MaterialRoutingSummary({ routing, recipients = false }: { routing: MaterialRouting; recipients?: boolean }) {
  return <section className="material-routing">
    {recipients && <><strong>可能收到资料的厂商与模型</strong><ul>{routing.assignments.map(route =>
      <li key={route.roleId}>{route.name} · {route.provider} / {route.id} · {route.source === "manual" ? "手动" : "按能力评分"}</li>)}</ul></>}
    {!!routing.decisions?.length && <details><summary>核对合成测评与分配依据</summary>
      <p>本机模拟样本用于检查分配流程。真实厂商能力仍待测，样本量有限。</p>
      {routing.decisions.map(decision => <section key={decision.roleId}>
        <strong>{decision.name} · {decision.version}</strong>
        <p>{decision.selected ? decision.selected.provider + " / " + decision.selected.id + " · " + ruleNames[decision.rule ?? ""] : decision.blocked}</p>
        <ul>{decision.rows.map(row => <li key={JSON.stringify([row.model.provider, row.model.id])}>
          {row.model.provider} / {row.model.id}{row.excluded ? " · " + row.excluded : ""}
          {!row.evidence && <small>未测或无适用测评记录</small>}
          {row.evidence && <small>{row.evidence.transport === "local_mock" ? "本机模拟" : "来源未确认"} · {row.evidence.version ?? decision.version} · {row.evidence.quality} 分 · {row.evidence.successful}/{row.evidence.samples} 样本有效 · 失败 {row.evidence.failures} · 耗时中位数 {number(row.evidence.medianMs, " ms")} · 费用 {row.evidence.costSource === "verified_fixture" ? "模拟计量 " + number(row.evidence.costUsd, " USD") : "未知"} · {new Date(row.evidence.testedAt).toLocaleDateString()}</small>}
          {row.breakValue != null && <small>决胜指标 {row.breakValue}</small>}
        </li>)}</ul>
      </section>)}
    </details>}
    {routing.blocked && <p role="alert">{routing.blocked}</p>}
  </section>;
}

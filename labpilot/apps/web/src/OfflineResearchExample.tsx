import { useLayoutEffect, useRef } from "react";
import { BookOpenCheck, X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import type { ResearchWorkflow } from "./agent/team-wire";
import { MaterialClaims } from "./MaterialClaims";
import "./dialogue-handoff.css";
import "./offline-example.css";

const scope = { scope: "local-example", teamId: "example", chatId: "example" };
const turn = "offline-example-v1";
const excerpts = ["评估集共有 200 条样本，答对 180 条。", "中文子集有 60 条样本，未统计答对条数。"];
const evidence = excerpts.map((excerpt, index) => ({
  index, name: "示例评估记录", from: index + 1, to: index + 1, version: "示例 v1", available: true, excerpt,
}));
const claims: NonNullable<ResearchWorkflow["materialClaims"]> = [{
  claim: "整个评估集的准确率是 95%。", assessment: "conflict", refs: [1],
  reason: "分母是全部 200 条样本，答对 180 条。180 ÷ 200 = 90%，与 95% 不符。",
  inspection: { cautions: ["denominator"], highlights: [{ ref: 1, start: 6, end: excerpts[0].length - 1 }],
    check: { state: "wrong_value", refs: [1], label: "与原文冲突 · 实际为 90%" } },
}, {
  claim: "中文子集的准确率也是 90%。", assessment: "insufficient", refs: [2],
  reason: "中文子集有 60 条样本，但缺少答对条数。总体准确率无法替代子集准确率。",
  inspection: { cautions: ["sample"], highlights: [{ ref: 2, start: 6, end: excerpts[1].length - 1 }] },
}];

// The demonstration uses the real citation reader with a closed, in-memory source.
async function readExample(command: ClientCommand) {
  if (command.type !== "team_workflow_evidence" || command.scope !== scope.scope ||
      command.teamId !== scope.teamId || command.chatId !== scope.chatId || command.turn !== turn ||
      !Number.isInteger(command.index) || !evidence[command.index]) throw new Error("预置示例引用不存在。");
  return evidence[command.index];
}

export function OfflineResearchExample({ onClose, onSetup }: { onClose: () => void; onSetup: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  return <dialog className="dialogue-handoff offline-research-example" ref={dialog} aria-labelledby="offline-example-title" aria-describedby="offline-example-notice"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header>
      <span className="example-symbol"><BookOpenCheck size={21} aria-hidden="true" /></span>
      <div><h2 id="offline-example-title">对照原文核对结论</h2>
        <p>预置示例 · 2 条结论，来自同一份合成评估记录</p></div>
      <button className="handoff-icon" type="button" aria-label="关闭示例" onClick={onClose}><X size={17} /></button>
    </header>
    <div className="handoff-body">
      <p id="offline-example-notice">离线可用，不调用模型，也不会写入对话历史或测评分。</p>
      <MaterialClaims claims={claims} evidence={evidence} turn={turn} scope={scope}
        request={readExample} connected example />
    </div>
    <footer><button type="button" onClick={onClose}>返回对话</button>
      <button className="handoff-primary" type="button" onClick={onSetup}>返回模型设置</button></footer>
  </dialog>;
}

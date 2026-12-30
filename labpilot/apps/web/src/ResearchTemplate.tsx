import { useState } from "react";
import type { ModelInfo } from "./agent/types";
import type { ResearchPack, ResearchSource, TeamModel, TeamSkill } from "./agent/team-wire";

function SourceDetails({ sources }: { sources: ResearchSource[] }) {
  return <ul className="team-research-sources">{sources.map(source => <li key={source.id}>
    <span>{source.creator} · {source.license} · {source.revision.slice(0, 8)}</span>
    <code title={source.url}>{source.url}</code>
  </li>)}</ul>;
}

export function SkillPreview({ skill }: { skill: TeamSkill }) {
  return <details className="team-skill-preview"><summary>预览 {skill.title}</summary>
    <p>{skill.text}</p><small>LabPilot 本地只读指南 · v{skill.version}</small><SourceDetails sources={skill.sources} />
  </details>;
}

const modelValue = (model: TeamModel) => JSON.stringify([model.provider, model.id]);

export function ResearchTemplate({ pack, models, connected, onClose, onOpenProviders, install }: {
  pack: ResearchPack; models: ModelInfo[]; connected: boolean; onClose: () => void;
  onOpenProviders: (page: "accounts" | "models", trigger: HTMLButtonElement) => void;
  install: (selections: { role: string; model: TeamModel }[]) => Promise<void>;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState("");
  const modelFor = (id: string) => {
    const fallback = models[0];
    return choices[id] !== undefined ? models.find(model => modelValue(model) === choices[id]) : fallback;
  };

  return <div className="team-editor team-research-template">
    <header><div><h2>{pack.title}</h2><p>全队讨论时，六位专员各自交付，研究统筹汇总。每位角色使用指定的本地只读资料和独立模型。安装后可逐轮预览并确认交接。</p></div>
      <button type="button" disabled={installing} onClick={onClose}>返回团队</button></header>
    <form onSubmit={async event => {
      event.preventDefault(); setError(""); setInstalling(true);
      try {
        const selections = pack.roles.flatMap(role => {
          const model = modelFor(role.id);
          return model ? [{ role: role.id, model: { provider: model.provider, id: model.id } }] : [];
        });
        await install(selections);
      } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
      finally { setInstalling(false); }
    }}>
      <section className="team-setup-note"><strong>本地知识库 · {pack.documents.length} 篇</strong>
        <details><summary>查看资料和来源</summary>{pack.documents.map(document => <div key={document.file}>
          <p>{document.title} · {document.file}</p><SourceDetails sources={document.sources} />
        </div>)}</details>
      </section>
      <div className="team-editor-grid">{pack.roles.map(role => <fieldset key={role.id}>
        <legend>{role.name}</legend><small>{role.duty}</small>
        {role.roleCard && <small>{role.roleCard.title} · {role.roleCard.documents.join("、")}</small>}
        <label>厂商 / 模型<select aria-label={role.name + "模板模型"} value={modelFor(role.id) ? modelValue(modelFor(role.id)!) : ""}
          onChange={event => setChoices(current => ({ ...current, [role.id]: event.target.value }))}>
          <option value="">选择模型</option>
          {models.map(model => <option key={modelValue(model)} value={modelValue(model)}>{model.provider} / {model.id}</option>)}
        </select></label>
        {pack.skills.filter(skill => role.skills.includes(skill.id)).map(skill => <SkillPreview key={skill.id} skill={skill} />)}
      </fieldset>)}</div>
      <footer className="team-actions">
        <button type="submit" className="primary" disabled={!connected || installing}>一键创建或打开实验组</button>
        {!models.length && <button type="button" onClick={event => onOpenProviders("models", event.currentTarget)}>配置模型</button>}
      </footer>
      {error && <p role="alert">{error}</p>}
    </form>
  </div>;
}

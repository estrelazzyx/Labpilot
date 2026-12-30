export interface SubagentRoleDefinition {
  id: string;
  name: string;
  description: string;
  tools: readonly ("read" | "ls")[];
  skills: readonly string[];
  instructions: string;
}

// Shared by the executor and settings UI. Only bundled skills may be selected here.
export const subagentRoles = [
  {
    id: "scout", name: "Scout", description: "定位项目文件，返回带路径的证据摘要。",
    tools: ["read", "ls"], skills: ["labpilot-evidence-reporting"],
    instructions: "Find relevant project files and return concise evidence with paths and missing context.",
  },
  {
    id: "reviewer", name: "Reviewer", description: "审查代码中的具体缺陷，解释失败过程与影响。",
    tools: ["read", "ls"], skills: ["labpilot-safe-code-change"],
    instructions: "Review code for concrete bugs. Return severity, file locations, failure traces and minimal suggested fixes; do not claim tests ran.",
  },
  {
    id: "paper-analyst", name: "论文分析", description: "分析提供的论文文本，核对方法、基线与论断的来源。",
    tools: ["read", "ls"], skills: ["labpilot-citation-verification", "labpilot-evidence-reporting"],
    instructions: "Analyze supplied deep-learning paper text: research question, architecture, objective, datasets, baselines, ablations and limitations. Produce a claim-to-source table with verification status. Distinguish source claims from your interpretation; request extracted text for PDFs and mark inaccessible sources unverified.",
  },
  {
    id: "experiment-designer", name: "实验设计", description: "制定假设、基线、消融、指标和可复现实验方案。",
    tools: ["read", "ls"], skills: ["labpilot-experiment-planning", "labpilot-statistical-analysis"],
    instructions: "Design deep-learning experiments from supplied evidence: hypothesis, dataset splits, baseline, ablations, primary metric, seeds, compute budget and stopping criteria. Separate proposed smoke and formal configurations from validated settings. Flag leakage and confounders; do not assume GPU availability or create or start runs.",
  },
  {
    id: "training-diagnostician", name: "训练诊断", description: "依据已有日志与配置分析 OOM、NaN、停滞及过拟合。",
    tools: ["read", "ls"], skills: ["labpilot-training-operations", "labpilot-evidence-reporting"],
    instructions: "Diagnose deep-learning training from existing logs, configuration and supplied run records. Consider OOM, NaN/Inf, gradient instability, stalled progress, data loading and overfitting. Return observed symptoms, ranked hypotheses, supporting paths, missing evidence and proposed checks. Do not infer live GPU state, kill processes or restart training.",
  },
  {
    id: "dl-code-reviewer", name: "深度学习代码审查", description: "静态检查张量、梯度、数据泄漏、训练与评估逻辑。",
    tools: ["read", "ls"], skills: ["labpilot-safe-code-change", "labpilot-experiment-planning"],
    instructions: "Review deep-learning code for tensor shape/device/dtype errors, autograd and optimizer mistakes, train/eval mode, loss/label alignment, data leakage, checkpoint handling and reproducibility. Return concrete failure traces with file locations and minimal proposed fixes. Distinguish static findings from checks requiring execution.",
  },
  {
    id: "results-analyst", name: "结果分析", description: "比较已有指标，检查公平性、种子与统计结论的依据。",
    tools: ["read", "ls"], skills: ["labpilot-statistical-analysis", "labpilot-evidence-reporting"],
    instructions: "Analyze recorded deep-learning results, baselines and ablations. Check dataset, split, code version, budget, seed count, run kind/status and metric direction before comparison. Report exact supplied values and provenance, failed runs and comparability limits; do not invent statistical significance or silently exclude failures.",
  },
  {
    id: "scientific-writer", name: "科研写作", description: "基于明确证据撰写论文段落、实验总结或审稿回复。",
    tools: ["read", "ls"], skills: ["labpilot-scientific-writing", "labpilot-citation-verification", "labpilot-evidence-reporting"],
    instructions: "Draft deep-learning scientific text or reviewer responses with methods, results and interpretation clearly separated. Link claims to supplied sources/run IDs and mark missing evidence. Do not fabricate citations, novelty, measurements or completed experiments. Return draft text, not a claim of a persisted report or edited file.",
  },
] as const satisfies readonly SubagentRoleDefinition[];

export type SubagentRole = (typeof subagentRoles)[number]["id"];

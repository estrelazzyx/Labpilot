import type { KnowledgeLibrary, KnowledgeSource, WorkflowEvidenceLink } from "./knowledge-wire";

export type TeamModel = { provider: string; id: string };
export type ModelProbeResult = { status: "passed" | "failed" | "timeout" | "missing"; elapsedMs: number };
export type ResearchSource = { id: string; creator: string; revision: string; license: string; url: string; licenseUrl: string };
export type TeamSkill = { id: string; title: string; version: string; text: string; sources: ResearchSource[] };
export type RoleCard = { title: string; fields: string[]; documents: string[] };
export type TeamHandoff = {
  ticket: string;
  payload: { id: string; name: string; text: string; kind: "message" | "deliverable"; title: string };
  recipients: { id: string; name: string; model: TeamModel }[];
};
export type ResearchPack = {
  id: string; version: string; title: string; library: string;
  roles: { id: string; name: string; duty: string; skills: string[]; roleCard?: RoleCard }[];
  documents: { file: string; title: string; sources: ResearchSource[] }[];
  skills: TeamSkill[];
};
export type TeamRole = { id: string; name: string; profile?: string; model: TeamModel; duty?: string; skillIds?: string[]; skillGuides?: TeamSkill[]; roleCard?: RoleCard };
export type TeamDraft = { name: string; main: TeamRole; roles: TeamRole[]; libraryId: string | null; rolePreset?: string; materialResearch?: MaterialResearchConfig };
export type Team = Omit<TeamDraft, "libraryId"> & { id: string; library: KnowledgeLibrary | null };
export type TeamChat = { id: string; role: string; private: boolean; title: string; pinned?: number; archived?: number };
export type TeamReportStatus = "completed" | "partial" | "failed" | "cancelled" | "interrupted";
export type TeamReport = { kind: "discussion" | "workflow"; status: TeamReportStatus; refs: { id: string; label: string }[] };
export type TeamReportAction = "ask" | "continue";
export type TeamReportActionPreview = {
  reportId: string; kind: TeamReport["kind"]; status: TeamReportStatus; author: string; text: string;
  conclusion: string; openIssue: string; nextStep: string;
  evidence?: { turn: string; links: WorkflowEvidenceLink[] };
  sources: { id: string; label: string; text: string }[];
};
export type ResearchOverview = {
  total: number; conflicts: number; conflictUnavailable?: number; insufficient: number; needsCheck: number; issues: number;
  lead?: { text: string; label: string; sourceIndex?: number };
};
export type TeamReportOpen = { chat: TeamChat & { teamId: string }; messageId: string;
  review?: TeamReportActionPreview & { team: string; created: number; overview?: ResearchOverview; workflowTurn?: string } };
export type TeamReportInboxState = { unread: number; entries: { id: string; turn: string; kind: TeamReport["kind"]; status: TeamReportStatus;
  created: number; seen: number | null; chatId: string; teamId: string; team: string; author: string; title?: string }[] };
export type TeamPatch = {
  id: string; path?: string; status: string; version?: number; parentId?: string; supersededBy?: string;
  files?: { path: string; original_sha256: string; proposed_sha256: string; validation: { valid: boolean; errors: { message: string }[] } }[];
  approvalId?: string; approvalSummary?: unknown; diff_text?: string; reason?: string;
  failure?: { phase: string; output?: string; paths?: string[] };
  recovery?: { restored: string[]; conflicts: { path: string; reason: string }[] };
};
export type TeamWebSource = { url: string; title: string; snippet: string };
export type TeamReply = { id: string; name: string; text: string; model?: string; roleId?: string; senderKind?: "user" };
export type WorkflowAction = "pause" | "resume" | "retry" | "cancel";
export type WorkflowEvent = { seq: number; at: number; kind: string; text: string; step?: string; name?: string; roleId?: string; model?: string };
export type MemorySource = { id: string; sourceChatId: string; sourceMessageId: string };
export type EvidenceReference = MemorySource & { citationId: string };
export type EvidenceStatus = { enabled: boolean; notes: (MemorySource & { enabled: 0 | 1; current: boolean; citation: KnowledgeSource & { citationId: string } })[] };
export type RoleMemory = MemorySource & { text: string; enabled: 0 | 1; sourceTitle: string; created: number };
export type MemoryPreview = { ticket: string; text: string; project: string; team: string; role: string; purpose: string };
export type TeamMessage = {
  workflowStage?: boolean;
  id: string; turn: string; kind: "user" | "progress" | "delegate" | "discussion" | "answer" | "error" | "search" | "stream" | "partial" | "report"; name: string; text: string;
  report?: TeamReport;
  reportAction?: { reportId: string; action: TeamReportAction; sourceIds: string[] };
  dialogueHandoff?: true;
  companion?: true;
  materialResearch?: true;
  evidenceRequest?: true; evidencePrivate?: true; evidenceContext?: true; evidenceState?: "saved" | "disabled" | "none" | "private"; evidenceCitation?: string; evidenceSources?: EvidenceReference[];
  memoryContext?: true; memorySources?: MemorySource[]; memoryExportBlocked?: true; webSearch?: true;
  streamStatus?: "failed" | "cancelled" | "interrupted"; roleId?: string; skills?: string[]; selectedSkills?: string[]; model?: string; mode?: "discussion" | "follow_up" | "workflow" | "handoff"; deliverable?: { title: string; fields: Record<string, string> }; recipient?: string; peer?: string; replyTo?: TeamReply; stage?: "opening" | "response" | "summary"; path?: string; paths?: string[]; revisionOf?: number; sources?: KnowledgeSource[]; webSources?: TeamWebSource[]; patch?: TeamPatch;
};
export type WorkflowTask = {
  id: string; roleId: string; title: string; brief: string; dependsOn: string[]; name: string; model: string;
  status: "waiting" | "running" | "done" | "failed" | "blocked" | "cancelled" | "interrupted";
  attempts: { round?: number; handoffs: { id: string; attempt: number }[]; result?: string; refs?: number[]; issue?: string }[];
  issue?: string;
};
export type MaterialAssignment = { roleId: string; name: string; provider: string; id: string; source: "manual" | "auto"; reason?: string };
export type MaterialModel = Pick<TeamModel, "id" | "provider"> & { price?: { currency: "USD"; inputPerMillion: number; outputPerMillion: number } };
export type MaterialResearchConfig = { autoRoleIds: string[]; models: MaterialModel[]; tieBreak?: "price" | "latency"; maxUsdPerMillion?: number };
export type MaterialEvidence = { suite: string; version?: string; transport?: string; costSource?: string; quality: number; samples: number; successful: number; failures: number; medianMs?: number | null; costUsd: number | null; testedAt: number };
export type MaterialDecision = { roleId: string; name: string; suite: string; version: string; margin: number; selected?: MaterialModel; rule?: string; blocked?: string;
  rows: Array<{ model: MaterialModel; evidence?: MaterialEvidence; excluded?: string; breakValue?: number }> };
export type MaterialRouting = { assignments: MaterialAssignment[]; decisions?: MaterialDecision[]; blocked?: string };
export type MaterialInspection = {
  highlights: { ref: number; start: number; end: number }[];
  cautions: ("association" | "denominator" | "sample" | "window" | "conflict")[];
  observation?: { metric: string; unit: "count" | "rate"; scope: string; window: string; numerator: number; denominator: number | null; causal: boolean };
  check?: { state: "fields_match" | "sample_scope" | "time_window" | "wrong_denominator" | "wrong_value" | "no_causal_basis" | "source_conflict" | "not_recorded"; refs: number[]; label: string };
};
export type ResearchWorkflow = {
  materialRouting?: MaterialRouting;
  overview?: ResearchOverview;
  materialBaseline?: { claims: NonNullable<ResearchWorkflow["materialClaims"]>; openIssues: string[] };
  groupModelCalls?: number;
  awaitingPublication?: boolean;
  coordinationStage?: { name: string; delivered: number; unsettled: number; directed: boolean };
  peerIssues?: Array<{ status: "pending" | "revising" | "awaiting" | "resolved" | "rejected" | "unresolved" | "unconfirmed";
    reviewer: string; author: string; objection: { id: string; ref: number; question: string; text?: string };
    lock?: { scope: { metric: string; scope: string; window: string; unit: string } };
    binding?: { v1Version: number; v2Version: number };
    receipt?: { reason: string; refs: number[] }; failure?: string;
  }>;
  researchExchange?: { taskId: string; author: string; reviewer: string; sourceRoleId?: string;
    original?: { version: number; text: string; refs: number[] };
    objection: { id: string; replyTo: string; ref: number; text: string; question?: string; requestedChange?: string };
    revision?: { replyTo: string; ref: number; verified: boolean; observation?: MaterialInspection["observation"]; unresolved?: string[] };
  };
  materialPending?: string;
  materialGateDecisions?: { claimIndex: number; outcome: "corrected" | "kept" | "pending" }[];
  materialClaims?: { claim: string; assessment: "traceable" | "insufficient" | "conflict"; refs: number[]; reason: string; reasonSource?: "system" | "model"; inspection?: MaterialInspection }[];
  handoff?: { title?: string; excerpt: string; requirements: string; material?: true; materialMode?: "single" | "team"; teamEvidenceGate?: number };
  turn: string; question: string; simulated: boolean;
  epoch?: number; executing?: boolean; resumable?: boolean; stopReason?: string;
  current?: { step: string; name: string; roleId: string; model: string };
  status: "queued" | "paused" | "planning" | "running" | "reviewing" | "reworking" | "summarizing" | "completed" | "partial" | "failed" | "cancelled" | "interrupted";
  reviewer: { id: string; name: string; model: string };
  tasks: WorkflowTask[]; reviews: { status: "accept" | "return" | "failed"; taskId?: string; notes: string[] }[];
  issues: string[]; sources: KnowledgeSource[]; evidence?: WorkflowEvidenceLink[]; summary?: string; report?: string;
};
export type WorkflowProgress = {
  materialRouting?: MaterialRouting;
  turn: string; status: ResearchWorkflow["status"]; resumable: boolean;
  current?: { name: string; roleId: string }; note?: string;
  tasks: (Pick<WorkflowTask, "id" | "title" | "roleId" | "name" | "status" | "dependsOn"> & {
    delivery?: { version: number; text?: string }; failure?: string;
  })[];
};
export type DialogueSnapshot = {
  turn: string; version: number; status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  updated: number; completed: number; expected: number; role?: string; draft?: TeamMessage;
};
export type TeamHistoryPage = { messages: TeamMessage[]; older: string | null; newer: string | null };
export type TeamSearchHit = { id: string; position: number; occurrence: number; total: number };
export type TeamSearchResult = TeamSearchHit | { total: 0 };
export type TeamHistory = TeamHistoryPage & { chat: TeamChat & { snapshot: Team }; active: boolean; patchStatusUnavailable?: boolean; workflow?: ResearchWorkflow; dialogue?: DialogueSnapshot };
export function describeTeamTurn(messages: TeamMessage[], active: boolean, acceptedTurn?: string) {
  const turn = acceptedTurn ?? messages.filter(message => message.kind === "user").at(-1)?.turn;
  if (!turn) return undefined;
  const entries = messages.filter(message => message.turn === turn && message.kind !== "report");
  const last = entries.at(-1);
  if (!last) return "已提交，等待会话记录。";
  if (active) {
    const progress = entries.filter(message => message.kind === "progress").at(-1);
    return progress ? progress.name + " · " + progress.text : "已提交，等待角色开始。";
  }
  const replies = entries.filter(message => ["answer", "discussion", "delegate"].includes(message.kind));
  if (last.kind === "error" && last.text.includes("用户已取消")) return "本轮已取消。";
  if (entries.some(message => message.kind === "error")) {
    return replies.length ? "已收到部分回复，部分调用失败。" : "本轮回复失败。";
  }
  if (replies.length) return "本轮已收到 " + replies.length + " 条回复。";
  return "本轮尚无回复，可查看最新消息或重试。";
}

export type TeamIndex = { teams: Team[]; researchPack?: ResearchPack; webSearchAvailable?: boolean; libraries: KnowledgeLibrary[]; profiles: { id: string; name: string; description: string }[] };

export type TeamCommand = { scope: string } & (
  | { type: "team_reports_list" }
  | { type: "team_report_open"; messageId: string; withReview?: true }
  | { type: "team_list" }
  | { type: "team_model_probe"; model: TeamModel; confirmed: true }
  | { type: "team_install_template"; templateId: string; models: { role: string; model: TeamModel }[] }
  | { type: "team_save"; teamId: string | null; config: TeamDraft }
  | { type: "team_chats"; teamId: string }
  | { type: "team_new_chat"; teamId: string; role: string; private?: true; models?: { role: string; model: TeamModel }[] }
  | ({ teamId: string; chatId: string } & (
    | { type: "team_history" }
    | { type: "team_history_page"; direction: "before" | "after" | "around"; cursor: string }
    | { type: "team_search_history"; query: string; position: number }
    | { type: "team_cancel"; turn?: string }
    | { type: "team_dialogue_stream"; turn?: string; version?: number }
    | { type: "team_chat_label"; operation: "rename" | "pin" | "archive"; value: string | boolean }
    | { type: "team_workflow"; text: string; workerIds: string[]; reviewerId: string; skills?: string[] }
    | { type: "team_workflow_detail" | "team_workflow_progress"; turn: string }
    | { type: "team_workflow_evidence"; turn: string; index: number }
    | { type: "team_workflow_events"; turn: string; after: number }
    | { type: "team_workflow_control"; turn: string; epoch: number; action: WorkflowAction }
    | { type: "team_evidence_list" }
    | { type: "team_evidence_settings"; enabled: boolean }
    | { type: "team_evidence_change"; evidenceId: string; action: "enable" | "disable" | "delete" }
    | { type: "team_memory_list" }
    | { type: "team_memory_preview"; messageId: string; text: string }
    | { type: "team_memory_save"; ticket: string; confirmed: true }
    | { type: "team_memory_change"; memoryId: string; action: "enable" | "disable" | "delete" }
    | { type: "team_report_action_preview"; reportId: string }
    | { type: "team_report_action"; ticket?: string; reportId: string; action: TeamReportAction; text: string; sourceIds: string[] }
    | { type: "team_handoff_preview"; messageId: string }
    | { type: "team_handoff"; ticket: string; recipientId: string; confirmed: true; text: string }
    | { type: "team_discuss"; text: string; skills?: string[]; webQuery?: string }
    | { type: "team_follow_up"; text: string; skills?: string[]; webQuery?: string; recipientId: string; peerId?: string; replyTo?: string; useRoleMemory?: true }
    | { type: "team_prompt"; text: string; evidence?: true; evidencePrivate?: true; skills?: string[]; webQuery?: string; delegate: boolean; paths: string[]; revisionId?: string; rebase: boolean; shareFile: boolean }
    | ({ patchId: string } & (
      | { type: "team_patch_preview" | "team_patch_prepare" }
      | { type: "team_patch_checks"; pythonPath: string; testPath: string; smokePath: string; confirmed: boolean }
      | { type: "team_patch_decide"; approvalId: string; approved: boolean }
    ))
  ))
);

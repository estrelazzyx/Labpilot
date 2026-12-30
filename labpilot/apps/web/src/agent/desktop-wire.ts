import type { MaterialAssignment, MaterialModel } from "./team-wire";
import type { KnowledgeSource, WorkflowEvidenceLink } from "./knowledge-wire";

export type DesktopView = { project: string } & (
  | { kind: "project" | "draft" | "team_home" }
  | { kind: "session"; session: string }
  | { kind: "team"; teamId: string; chatId?: string }
);
export type DesktopSpace = "dialogue" | "team";
export type DesktopLocations = { desktopView?: DesktopView; desktopDialogue?: DesktopView; desktopTeam?: DesktopView };
export const desktopSpace = (view?: DesktopView): DesktopSpace => view?.kind === "team" || view?.kind === "team_home" ? "team" : "dialogue";
export type DesktopEntry = DesktopView & { title: string; teamName?: string; modified: number; pinned?: boolean; archived?: boolean };
export type DesktopGroup = { project: string; title: string; entries: DesktopEntry[] };
export type GitSection = "staged" | "unstaged" | "untracked";
export type GitFile = { path: string; status: string; preview: boolean };
export type GitStatus = { kind: "not-git" } | ({ kind: "git"; branch: string; limited: boolean } & Record<GitSection, GitFile[]>);
export type GitDiff = { kind: "not-git" } | { kind: "text" | "binary"; text: string };
export type GitCommit = { id: string; parent: string; timestamp: number; title: string };
export type GitHistory = { kind: "not-git" } | { kind: "history"; commits: GitCommit[] };
export type GitCommitFiles = { kind: "not-git" } | { kind: "commit"; commit: GitCommit; limited: boolean; files: GitFile[] };
export type RunFilter = "running" | "attention" | "finished";
export type DesktopRun = {
  kind: "dialogue" | "workflow"; turn: string; title: string; status: string; updated: number;
  role?: string; progress: { done: number; total: number }; next?: string;
  view: DesktopView & { kind: "team"; chatId: string };
};
export type DialogueHandoffMode = "discussion" | "workflow";
export type DialogueHandoffPreview = { ticket: string; project: string; targets: {
  id: string; name: string; chats: { id: string; title: string; workflow?: boolean; evidenceLibrary?: string; recipients?: string[] }[];
}[] };
export type DialogueHandoffResult = { turn: string; messageId: string; view: DesktopView; mode?: DialogueHandoffMode };
export type TaskTemplate = { id: string; title: string; requirements: string; revision: number; updated: number };
export type DeliverableKey = { kind: "report" | "task"; chatId: string; turn: string; item: string };
export type ProjectDeliverable = {
  key: DeliverableKey; view: DesktopView & { kind: "team"; chatId: string };
  title: string; taskTitle: string; team: string; author: string; updated: number; status: string;
  version?: number; canContinue?: boolean; continuationReportId?: string; workflow?: boolean;
};
export type DeliverableDetail = ProjectDeliverable & { text: string; evidence?: WorkflowEvidenceLink[]; evidenceBlocked?: boolean };
export type CompanionMode = "loopback" | "tailscale" | "private_https";
export type MaterialTarget = { teamId: string; team: string; chat: string; routes: MaterialAssignment[]; blocked?: string; singleBlocked?: string; planner?: MaterialModel; automatic?: string[] };
export type MaterialDocument = { id: string; name: string; library: string; version: string; targets: MaterialTarget[] };
export type MaterialMode = "single" | "team";
export type MaterialPreview = { empty: true } | { ticket: string; question: string; sources: KnowledgeSource[]; target: MaterialTarget; mode: MaterialMode };
export type DesktopCommand =
  | { type: "desktop_material_options" }
  | { type: "desktop_material_preview"; teamId: string; documentId: string; question: string; mode?: MaterialMode }
  | { type: "desktop_material_plan" | "desktop_material_submit"; ticket: string }
  | { type: "desktop_material_benchmark"; teamId: string; model: Pick<MaterialModel, "id" | "provider">; confirmed: true }
  | { type: "desktop_companion_status" | "desktop_companion_revoke" | "desktop_companion_diagnostic"; scope: string; teamId: string; chatId: string }
  | { type: "desktop_companion_enable"; scope: string; teamId: string; chatId: string; origin: string; templateId: string; revision: number; alias?: string; mode?: CompanionMode; privateConfirmed?: boolean }
  | { type: "desktop_companion_pair_code"; scope: string; teamId: string; chatId: string; alias?: string }
  | { type: "desktop_companion_revoke_device"; scope: string; teamId: string; chatId: string; deviceId: string }
  | { type: "desktop_index" | "desktop_task_templates" | "desktop_deliverables" }
  | { type: "desktop_task_template_save"; templateId: string; title: string; requirements: string; revision: number }
  | { type: "desktop_deliverable_read"; key: DeliverableKey }
  | { type: "desktop_handoff_prepare"; sourceRef: string }
  | { type: "desktop_handoff_evidence"; ticket: string; teamId: string; chatId: string; query: string }
  | { type: "desktop_handoff_send"; ticket: string; teamId: string; chatId: string; excerpt: string } &
      ({ mode?: "discussion" } | { mode: "workflow"; requirements: string; taskTitle?: string; evidenceIds?: string[] })
  | { type: "desktop_space"; space: DesktopSpace; project?: string }
  | { type: "desktop_run_index"; filter: RunFilter }
  | { type: "desktop_open" | "desktop_visit"; view: DesktopView }
  | { type: "desktop_git_status"; project: string }
  | { type: "desktop_git_history"; project: string }
  | { type: "desktop_git_commit"; project: string; commit: string }
  | { type: "desktop_git_commit_diff"; project: string; commit: string; path: string }
  | { type: "desktop_git_diff"; project: string; section: GitSection; path: string };

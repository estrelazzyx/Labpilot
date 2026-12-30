export const evidenceUnavailable = "所选证据已更新、移除或失去访问权限。请重新选择；任务未发送新的模型请求。";

export function workflowEvidenceLibrary(store, knowledge, project, chat) {
  if (!knowledge || chat.private || !chat.snapshot.library) return;
  const current = store.team(project, chat.teamId).library;
  if (current?.id !== chat.snapshot.library.id) return;
  try { return knowledge.requireLibrary(project, current.id); }
  catch { return undefined; }
}

export function readWorkflowEvidence(store, knowledge, project, chat, reference) {
  const library = workflowEvidenceLibrary(store, knowledge, project, chat);
  if (library?.id !== reference.libraryId) return;
  return knowledge.resolveHandoffEvidence(project, reference);
}

export function workflowEvidenceLinks(store, knowledge, project, chat, run) {
  return (run?.handoff?.evidence ?? []).map((ref, index) => ({
    index, name: ref.name, from: ref.from, to: ref.to, version: ref.version,
    available: Boolean(readWorkflowEvidence(store, knowledge, project, chat, ref)),
  }));
}

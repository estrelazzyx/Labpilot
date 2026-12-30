export type PrivateDraft = {
  version: 1;
  text: string;
  explicitEvidence: boolean;
  keepEvidencePrivate: boolean;
  reviewRequired: boolean;
};

export const emptyPrivateDraft: PrivateDraft = {
  version: 1, text: "", explicitEvidence: false, keepEvidencePrivate: false, reviewRequired: false,
};

export function isPrivateDraft(value: unknown): value is PrivateDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<PrivateDraft>;
  return draft.version === 1 && typeof draft.text === "string" && draft.text.length <= 12_000 &&
    typeof draft.explicitEvidence === "boolean" && typeof draft.keepEvidencePrivate === "boolean" && typeof draft.reviewRequired === "boolean";
}

export function hasPrivateDraft(draft: PrivateDraft) {
  return !!(draft.text || draft.explicitEvidence || draft.keepEvidencePrivate || draft.reviewRequired);
}

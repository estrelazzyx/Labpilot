export interface KnowledgeLibrary {
  id: string;
  name: string;
}

export type WorkflowEvidenceLink = { index: number; name: string; version: string; from: number; to: number; available: boolean };
export type HandoffEvidenceCandidate = KnowledgeSource & { id: string };

export interface KnowledgeSource {
  name: string;
  version?: string;
  from: number;
  to: number;
  excerpt: string;
}

export interface KnowledgeQuestion {
  question: string;
  sources: KnowledgeSource[];
}

const prefix = "LABPILOT_KNOWLEDGE_V1\n";

export function encodeKnowledgeQuestion(question: KnowledgeQuestion): string {
  return prefix + JSON.stringify(question);
}

export function decodeKnowledgeQuestion(text: string): KnowledgeQuestion | undefined {
  if (!text.startsWith(prefix)) return undefined;
  try {
    const value = JSON.parse(text.slice(prefix.length)) as KnowledgeQuestion;
    if (typeof value?.question !== "string" || !Array.isArray(value.sources)) return undefined;
    if (!value.sources.every(source => typeof source?.name === "string" && Number.isInteger(source.from)
      && Number.isInteger(source.to) && typeof source.excerpt === "string")) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function validateKnowledgeDocument(name: string, text: string): void {
  if (!/^[\p{L}\p{N}][^/\\\p{Cc}]{0,155}\.(?:md|markdown|txt)$/iu.test(name)
    || /(?:^|[. _-])(?:credentials?|secrets?|passwords?|private[ _-]?key)(?:[. _-]|$)/i.test(name)) {
    throw new Error("请选择不含敏感信息的 .md、.markdown 或 .txt 文件。");
  }
  if (!text.trim() || /\0|\uFFFD/.test(text) || new TextEncoder().encode(text).length > 256 * 1024) {
    throw new Error("文档必须是非空的 UTF-8 文本，且不超过 256 KiB。");
  }
  if (/-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[\w-]{20,}|gh[pousr]_[\w]{20,}|xox[baprs]-[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b|^\s*(?:[\w-]*[_-])?(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)\s*[:=]\s*\S+/im.test(text)) {
    throw new Error("文档疑似含有密钥、令牌或密码。请先移除敏感信息。");
  }
}

export function stripUnknownCitations(text: string, count: number): string {
  return text.replace(/\[(\d+)\]/g, (citation, number: string) => Number(number) >= 1 && Number(number) <= count ? citation : "");
}

const credentialLabel = /(?:(?:^|[^\p{L}\p{N}_])(?:[a-z0-9]+[_-])*(?:api[ _-]?key|(?:(?:access|refresh|auth|session|id|personal[ _-]?access)[ _-]?)?token|(?:(?:client|api)[ _-]?)?secret(?:[ _-]?key)?|authorization|proxy[ _-]?authorization|cookie|set[ _-]?cookie|password|passwd|private[ _-]?key)|(?:密码|密钥|凭证|凭据|令牌|授权头))[`*_"']*\s*[:=]\s*[`"']?[^\s`"']/iu;
const bearerValue = /\bBearer[ \t]+[^\s"']+/iu;

export const handoffCredentialWarning = "回复或摘录疑似含有凭据，无法交给团队。请使用一条不含凭据的独立总结。";

export function handoffTextIssue(text: unknown): "unsupported" | "credential" | undefined {
  if (typeof text !== "string" || !text.trim() || /`{3}|[\p{Cf}]|\0|\uFFFD/u.test(text)
    || new TextEncoder().encode(text).length > 256 * 1024) return "unsupported";
  const normalized = text.normalize("NFKC");
  if (credentialLabel.test(normalized) || bearerValue.test(normalized)) return "credential";
  try { validateKnowledgeDocument("excerpt.txt", normalized); }
  catch { return "credential"; }
}

const evidenceStopTerms = new Set(["帮我", "给我", "找证", "证据", "出处", "来源", "一下", "找一", "请查", "查找", "文献", "这个", "一个", "确认", "有无", "是否", "支持", "研究", "实验", "结果", "数据", "方法", "the", "and", "for", "was", "how", "what", "please", "result", "evidence"]);

const searchOpening = /^(?:请\s*)?(?:你\s*)?(?:能不能|可以|麻烦)?\s*(?:帮我|给我)?\s*(?:找|查找|搜集|收集|检索|查一下|查一查|看看有无|看看有没有)/u;
const reportedSpeech = /(?:这句话|这一句|这句指令|这条指令|这项要求)[^。！？；\n]{0,16}(?:转述|引述|示例|举例|原话|说的|写的)|(?:只是|仅是|只是个|仅供)(?:转述|引述|示例|参考)|(?:这是|这是在)(?:转述|引述|举例)/u;
const negatedSearch = /^(?:请\s*)?(?:你\s*)?(?:不要|别|不用|不必|无需|先不|不需要)(?:再|帮我|给我)?\s*(?:找|查|搜|检索|收集)/u;

const quoted = /“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"\n]*)"|‘([^’]*)’/gu;
const adoption = /^(?:(?:但|不过|另外|还有|并且|以及|本轮|本次|这次|我(?:的)?|请|额外|附加|最后)\s*)*(?:(?:隐私|保密|附加)?要求|条件|补充说明|请遵守|请按这个要求|请确保)(?:\s*(?:就是|是|为|如下))?\s*[:：]?\s*$/u;
const quoteAsExample = /^(?:\s*[:：]?\s*)(?:是(?:别人|同事).*?(?:说|写)|(?:仅|只是|仅是)(?:示例|举例|引用|转述)|(?:这条|这句)(?:只是|仅是)?(?:示例|转述))/u;

function unquoted(text: string) {
  return text.replace(quoted, " ").trim();
}

export function isEvidenceRequest(text: string): boolean {
  const visible = unquoted(text);
  const opening = visible.split(/[。！？!?；;，,\n]/u, 1)[0];
  return !reportedSpeech.test(visible) && searchOpening.test(opening)
    && /(?:证据|出处|来源|文献|论文)/u.test(opening.slice(0, 120));
}

function privacyRestriction(text: string): boolean {
  return /仅此私聊/u.test(text)
    || /(?:只|仅)(?:在|限在|限于?|留在|发在|用于|供)(?:这里|私聊|此处|本会话|本次对话)/u.test(text)
    || /(?:只|仅)(?:能|可|限)?(?:给|供|让)我(?:一个人|自己|本人)?(?:查看|阅读|看)(?=[，,。！？!?；;、\s]|$)/u.test(text)
    || /(?:不要|别|不用|不必|无需|不许|请勿|不能|不想|不需要|不希望)\s*(?:再|自动|默认)?\s*(?:(?:发|贴|传|推送|公开|共享|扩散|转给)\s*(?:到|给|在|往|进|去)?\s*(?:群(?:聊|里|内|中)?|团队|大家|别人)(?:去)?|(?:往|在)(?:群聊|群里|群内|群中)\s*(?:发|贴|传))(?=[，,。！？!?；;、\s]|$)/u.test(text)
    || /(?:不要|别|不用|不必|无需|不许|请勿|不希望|不能|不想|不需要)\s*(?:把[^，,。！？!?；;\n]{1,22})?(?:再|自动|默认|对外|往群里|给群里|把它)?(?:保存|记住|记入|记录|同步|分享|转发|发送|带入|带到|传到|公开|复用|使用|引用)[^，,。！？!?；;\n]{0,12}(?:群聊|群里|群内|团队|记忆|证据|以后|之后|这条|这段|这次|起来|$)/u.test(text)
    || /(?:不要|别|不用|不必|无需|不许|请勿|不需要)(?:自动)?(?:保存|记住|记录|复用|分享|转发)(?=[，,。！？!?；;\s]|$)/u.test(text);
}

export function isPrivateEvidence(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200d\ufeff]/gu, "");
  const visible = unquoted(normalized);
  if (reportedSpeech.test(visible) || negatedSearch.test(visible) || privacyRestriction(visible)) return true;
  for (const match of normalized.matchAll(quoted)) {
    const before = normalized.slice(0, match.index).split(/[，,。！？!?；;\n]/u).at(-1) ?? "";
    const after = normalized.slice(match.index + match[0].length);
    const phrase = match.slice(1).find(part => part !== undefined) ?? "";
    if (adoption.test(before.trim()) && !quoteAsExample.test(after) && privacyRestriction(phrase.trim())) return true;
  }
  return false;
}

export function privateEvidenceOrigin(origin?: { text: string; evidenceRequest?: boolean; evidencePrivate?: boolean } | null): boolean {
  return !!origin?.evidenceRequest && (origin.evidencePrivate === true || isPrivateEvidence(origin.text));
}

export function canReuseEvidenceOrigin(text: string, explicit: boolean): boolean {
  // Older requests lack the explicit-mode flag. Short subjects sent via the old button remain valid.
  return !isPrivateEvidence(text) && (explicit || isEvidenceRequest(text) || !searchOpening.test(unquoted(text)));
}

export function evidenceTerms(text: string): Set<string> {
  const terms = new Set<string>();
  for (const token of text.toLowerCase().match(/[a-z][a-z0-9-]{2,}|\p{Script=Han}+/gu) ?? []) {
    if (/^[a-z]/.test(token)) {
      if (!evidenceStopTerms.has(token)) terms.add(token);
    }
    else {
      for (const part of token.split(/[的了是在与吗呢]/u)) {
        for (let i = 0; i < part.length - 1; i++) {
          const pair = part.slice(i, i + 2);
          if (!evidenceStopTerms.has(pair)) terms.add(pair);
        }
      }
    }
  }
  return terms;
}

export function evidenceScore(query: Set<string>, text: string): number {
  let score = 0;
  let sharedWord = false;
  for (const term of evidenceTerms(text)) {
    if (!query.has(term)) continue;
    score++;
    if (/^[a-z]/.test(term)) sharedWord = true;
  }
  return sharedWord || score >= 2 ? score : 0;
}

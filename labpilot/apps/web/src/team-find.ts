type FindPart = { text: string; match?: number };

export function teamFindMatches(messages: { id: string; text: string }[], query: string) {
  const term = query.trim();
  const byMessage = new Map<string, FindPart[]>();
  let count = 0;
  if (term) {
    const expression = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    for (const { id, text } of messages) {
      const parts: FindPart[] = [];
      let offset = 0;
      for (const match of text.matchAll(expression)) {
        parts.push({ text: text.slice(offset, match.index) }, { text: match[0], match: count++ });
        offset = match.index + match[0].length;
      }
      if (parts.length) {
        parts.push({ text: text.slice(offset) });
        byMessage.set(id, parts);
      }
    }
  }
  return { byMessage, count };
}

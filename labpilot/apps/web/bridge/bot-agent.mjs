import { knowledgeAgentArgs } from "./knowledge.mjs";
import { runPinnedAgent } from "./pinned-agent.mjs";
import { decodeKnowledgeQuestion, stripUnknownCitations } from "../src/agent/knowledge-wire.ts";

export async function askKnowledgeAgent({ knowledge, libraryId, question, ...runtime }) {
  const message = knowledge.prepareQuestion(runtime.project, libraryId, question);
  if (!message) return "知识库中没有匹配资料。";
  const sources = decodeKnowledgeQuestion(message).sources;
  const text = await runPinnedAgent({ ...runtime, message, agentArgs: knowledgeAgentArgs });
  const answer = stripUnknownCitations(text, sources.length);
  if (!answer.trim()) throw new Error("Pi did not complete the bot response.");
  const files = sources.map(({ name, from, to }, index) => "[" + (index + 1) + "] " + name + " · " + from + "–" + to).join("\n");
  return Array.from(answer).slice(0, 3000).join("") + "\n\n检索来源\n" + files;
}

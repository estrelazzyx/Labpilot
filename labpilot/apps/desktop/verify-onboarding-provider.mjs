import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const state = process.argv[2];
const calls = join(state, "onboarding-calls.jsonl");
const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const text = body.messages.findLast(message => message.role === "user")?.content;
    const prompt = typeof text === "string" ? text : text?.map(part => part.text).join("");
    appendFileSync(calls, JSON.stringify({ path: request.url, model: body.model, prompt }) + "\n");
    assert.equal(request.url, "/v1/chat/completions");
    assert.equal(body.model, "native-first-010");
    assert.match(prompt, /^(?:基线|首次|重开)模型验收-010$/u);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta, finish_reason = null) => response.write("data: " + JSON.stringify({
      id: "native-first-010", object: "chat.completion.chunk", created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    send({ role: "assistant", content: "本地首个模型已回复" });
    send({ content: " · " + prompt });
    send({}, "stop");
    response.end("data: [DONE]\n\n");
  } catch {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
});
server.listen(0, "127.0.0.1", () => writeFileSync(join(state, "mock-port"), String(server.address().port), { mode: 0o600 }));

const prompt = "Reply OK.";
const providerPattern = /^[\w][\w.-]{0,79}$/;
const modelPattern = /^[\w][\w:./-]{0,159}$/;

export function checkedProbeSelection(command) {
  const keys = new Set(["type", "id", "scope", "model", "confirmed"]);
  const model = command.model;
  if (command.confirmed !== true || Object.keys(command).some(key => !keys.has(key)) ||
      !model || Object.keys(model).length !== 2 || typeof model.provider !== "string" ||
      !providerPattern.test(model.provider) || typeof model.id !== "string" || !modelPattern.test(model.id)) {
    throw new Error("请确认测试一项已配置的厂商和模型。");
  }
  return { provider: model.provider, id: model.id };
}

export async function testConfiguredModel(selection, createRuntime, timeoutMs = 10_000) {
  const started = Date.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const result = status => ({ status, elapsedMs: Math.max(0, Date.now() - started) });
  try {
    const runtime = await createRuntime(signal);
    const catalog = await runtime.getAvailable(selection.provider, { signal });
    const model = catalog.find(candidate => candidate.provider === selection.provider && candidate.id === selection.id);
    signal.throwIfAborted();
    if (!model) return result("missing");
    const reply = await runtime.completeSimple(model, {
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    }, { maxTokens: 8, maxRetries: 0, signal });
    if (signal.aborted) return result("timeout");
    return result(reply.stopReason === "stop" || reply.stopReason === "length" ? "passed" : "failed");
  } catch {
    return result(signal.aborted ? "timeout" : "failed");
  }
}

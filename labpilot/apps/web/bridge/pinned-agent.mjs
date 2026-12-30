import { materialModelIdentity } from "./material-routing.mjs";
import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export function readOnlyAgentArgs(systemPrompt) {
  return ["--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files",
    "--system-prompt", systemPrompt, "--append-system-prompt", ""];
}

export async function runPinnedAgent({
  project, message, agentArgs, sessionDir, rpcEntry, modelProvider, modelId, modelIdentity,
  node = process.execPath, env = process.env, signal, onText, timeoutMs = 90000, singleTransport, noAutoRetry = false,
}) {
  const slotTaken = () => stat(singleTransport.ledger).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (singleTransport && await slotTaken()) {
    throw new Error("单次验收已占用发送额度，无法重新发送。上一次结果可能未知。");
  }
  const timeout = timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs);
  const lifetime = timeout && signal ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
  lifetime?.throwIfAborted();
  if (sessionDir) await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  lifetime?.throwIfAborted();
  const sessionArgs = sessionDir ? ["--session-dir", sessionDir, "--continue"] : ["--no-session"];
  const modelArgs = modelProvider && modelId ? ["--provider", modelProvider, "--model", modelId] : [];
  const preload = singleTransport
    ? ["--import", fileURLToPath(new URL("./single-transport-preload.mjs", import.meta.url))]
    : [];
  const child = spawn(node, [...preload, rpcEntry, ...sessionArgs, ...agentArgs, ...modelArgs], {
    cwd: project,
    env: { ...env, ...(timeoutMs === null ? { PI_RPC_DISABLE_MODEL_TIMEOUTS: "1" } : {}),
      ...(onText || singleTransport || noAutoRetry ? { PI_RPC_DISABLE_AUTO_RETRY: "1" } : {}),
      ...(singleTransport ? { LABPILOT_PINNED_SINGLE_TRANSPORT: JSON.stringify(singleTransport) } : {}) },
    stdio: ["pipe", "pipe", "ignore"], signal: lifetime,
  });
  const stopped = new Promise(resolve => child.once("close", resolve));
  child.stdin.on("error", () => {});
  child.on("error", () => {});
  const lines = createInterface({ input: child.stdout });
  // Stop waiting for RPC output even if the child ignores SIGTERM.
  const onAbort = () => lines.close();
  lifetime?.addEventListener("abort", onAbort, { once: true });
  let final;
  let verified = false;
  const unavailable = () => new Error("所配置模型不可用：" + (modelProvider || "") + "/" + (modelId || ""));
  const write = command => child.stdin.write(JSON.stringify(command) + "\n");
  try {
    write({ id: "pinned-state", type: "get_state" });
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === "response" && event.id === "pinned-state") {
        const model = event.data?.model;
        if (!event.success || !model || (modelProvider && model.provider !== modelProvider) || (modelId && model.id !== modelId) || (modelIdentity && materialModelIdentity(model) !== modelIdentity)) {
          throw unavailable();
        }
        verified = true;
        write({ id: "pinned-prompt", type: "prompt", message });
      }
      if (onText && verified && event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta"
        && typeof event.assistantMessageEvent.delta === "string") {
        lifetime?.throwIfAborted();
        onText(event.assistantMessageEvent.delta);
      }
      if (event.type === "response" && event.id === "pinned-prompt" && !event.success) {
        throw new Error("模型未能接收请求，请检查所选模型的配置与认证。");
      }
      if (event.type === "message_end" && event.message?.role === "assistant") final = event.message;
      if (event.type !== "agent_settled") continue;
      lifetime?.throwIfAborted();
      if (final?.stopReason === "toolUse") throw new Error("团队模型未获工具权限。");
      if (!final || ["error", "aborted"].includes(final.stopReason)) break;
      const text = final.content.filter(item => item.type === "text").map(item => item.text).join("");
      if (!text.trim()) break;
      return text;
    }
    lifetime?.throwIfAborted();
    if (!verified) throw unavailable();
    throw new Error("所选模型没有完成回复。");
  } catch (error) {
    if (singleTransport && !signal?.aborted) {
      throw new Error(await slotTaken()
        ? "单次验收已占用发送额度，但没有收到可用结果。请求可能已到达厂商，无法重新发送。"
        : "单次验收在发送前停止，未发出模型请求。", { cause: error });
    }
    throw error;
  } finally {
    lifetime?.removeEventListener("abort", onAbort);
    lines.close();
    child.kill();
    const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
    await stopped;
    clearTimeout(kill);
  }
}

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const providerAccountCommands = new Set([
  "get_provider_accounts", "start_provider_login", "respond_provider_login",
  "cancel_provider_login", "logout_provider_account",
]);

// One controller per authenticated connection. Runtime uses Pi's locked AuthStorage.
export async function createProviderAccounts({ agentDir, onEvent, runtime } = {}) {
  const models = runtime ?? await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"),
  });
  let disposed = false;
  const operations = new Map();
  const emit = event => { if (!disposed) onEvent?.(event); };
  const provider = id => {
    const value = models.getProvider(id);
    if (!value?.auth.oauth) throw new Error("Provider does not support account login.");
    return value;
  };
  const list = async () => {
    const stored = await models.listCredentials();
    return { accounts: await Promise.all(models.getProviders().filter(value => value.auth.oauth).map(async value => {
      const auth = await models.checkAuth(value.id);
      return { providerId: value.id, name: value.name, loginLabel: value.auth.oauth.loginLabel ?? value.auth.oauth.name,
        storedType: stored.find(entry => entry.providerId === value.id)?.type ?? null,
        configured: Boolean(auth), authType: auth?.type ?? null,
        operationId: [...operations.values()].find(operation => operation.providerId === value.id)?.id ?? null };
    })) };
  };
  const finish = async operation => {
    let status = "completed";
    try {
      await models.login(operation.providerId, "oauth", {
        signal: operation.abort.signal,
        notify: event => {
          operation.notices = [...operation.notices.slice(-9), event];
          emit({ type: "provider_account_event", operationId: operation.id, providerId: operation.providerId, event });
        },
        prompt: prompt => new Promise((resolve, reject) => {
          const id = randomUUID();
          const signal = prompt.signal ? AbortSignal.any([prompt.signal, operation.abort.signal]) : operation.abort.signal;
          const cancel = () => {
            operation.prompts.delete(id);
            reject(new Error("Login cancelled."));
            emit({ type: "provider_account_prompt_closed", operationId: operation.id, promptId: id });
          };
          if (signal.aborted) { cancel(); return; }
          signal.addEventListener("abort", cancel, { once: true });
          operation.prompts.set(id, { prompt, settle: value => {
            signal.removeEventListener("abort", cancel);
            operation.prompts.delete(id);
            resolve(value);
            emit({ type: "provider_account_prompt_closed", operationId: operation.id, promptId: id });
          }, cancel: () => { signal.removeEventListener("abort", cancel); cancel(); } });
          const { signal: _signal, ...description } = prompt;
          emit({ type: "provider_account_prompt", operationId: operation.id, providerId: operation.providerId, promptId: id, prompt: description });
        }),
      });
    } catch (error) {
      status = error?.name === "CredentialSynchronizationError" ? "saved_refresh_failed" : operation.abort.signal.aborted ? "cancelled" : "failed";
    } finally {
      for (const prompt of operation.prompts.values()) prompt.cancel();
      operations.delete(operation.id);
    }
    // Never expose provider errors, credentials, or synchronization-error payloads.
    emit({ type: "provider_account_finished", operationId: operation.id, providerId: operation.providerId, status });
  };
  return {
    async handle(command) {
      if (disposed) throw new Error("Account controller is closed.");
      if (!providerAccountCommands.has(command.type)) throw new Error("Unsupported account command.");
      if (command.type === "get_provider_accounts") {
        let result;
        try { result = await list(); } catch { throw new Error("Could not read provider account status."); }
        for (const operation of operations.values()) {
          for (const event of operation.notices) emit({ type: "provider_account_event", operationId: operation.id, providerId: operation.providerId, event });
          for (const [promptId, pending] of operation.prompts) {
            const { signal: _signal, ...prompt } = pending.prompt;
            emit({ type: "provider_account_prompt", operationId: operation.id, providerId: operation.providerId, promptId, prompt });
          }
        }
        return result;
      }
      if (command.type === "start_provider_login") {
        provider(command.providerId);
        if (operations.size) throw new Error("Login is already running on this connection.");
        const operation = { id: randomUUID(), providerId: command.providerId, abort: new AbortController(), prompts: new Map(), notices: [] };
        operations.set(operation.id, operation);
        // Schedule outside the command queue; prompt replies must remain processable.
        setImmediate(() => { if (!disposed) void finish(operation); });
        return { operationId: operation.id };
      }
      if (command.type === "logout_provider_account") {
        provider(command.providerId);
        if ([...operations.values()].some(value => value.providerId === command.providerId)) throw new Error("Cancel the running login first.");
        try { await models.logout(command.providerId); }
        catch (error) {
          if (error?.name === "CredentialSynchronizationError") return { status: "saved_refresh_failed" };
          throw new Error("Could not remove provider credentials.");
        }
        return { status: "completed" };
      }
      const operation = operations.get(command.operationId);
      if (!operation) throw new Error("No matching login operation.");
      if (command.type === "cancel_provider_login") { operation.abort.abort(); return { cancelled: true }; }
      const pending = operation.prompts.get(command.promptId);
      if (!pending || typeof command.value !== "string") throw new Error("No matching login prompt or invalid response.");
      if (pending.prompt.type === "select" && !pending.prompt.options.some(option => option.id === command.value)) throw new Error("Invalid login option.");
      pending.settle(command.value);
      return { accepted: true };
    },
    dispose() {
      disposed = true;
      for (const operation of operations.values()) operation.abort.abort();
      operations.clear();
    },
  };
}

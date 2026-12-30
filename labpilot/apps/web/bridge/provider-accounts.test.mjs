import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import { createProviderAccounts } from "./provider-accounts.mjs";

const provider = { id: "example", name: "Example", auth: { oauth: { name: "Connect Example" } } };
function fakeRuntime(login) {
  return {
    getProvider: id => id === provider.id ? provider : undefined,
    getProviders: () => [provider, { id: "key-only", auth: {} }],
    listCredentials: async () => [{ providerId: "example", type: "oauth", access: "SECRET" }],
    checkAuth: async () => ({ type: "oauth", source: "SECRET" }),
    login,
    logout: async () => {},
  };
}

test("discovers OAuth providers and exposes only status metadata", async () => {
  const controller = await createProviderAccounts({ runtime: fakeRuntime() });
  const result = await controller.handle({ type: "get_provider_accounts" });
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].storedType, "oauth");
  assert.equal(result.accounts[0].configured, true);
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  await assert.rejects(controller.handle({ type: "start_provider_login", providerId: "unknown" }));
  controller.dispose();
});

test("login returns before prompt response and never returns credentials", async () => {
  const events = [];
  const runtime = fakeRuntime(async (id, type, interaction) => {
    assert.equal(id, "example");
    assert.equal(type, "oauth");
    interaction.notify({ type: "device_code", userCode: "ABCD", verificationUri: "https://example.com/device" });
    const result = await interaction.prompt({ type: "select", message: "Method", options: [{ id: "device", label: "Device" }] });
    assert.equal(result, "device");
    return { type: "oauth", access: "SECRET", refresh: "SECRET" };
  });
  const controller = await createProviderAccounts({ runtime, onEvent: event => events.push(event) });
  const start = await controller.handle({ type: "start_provider_login", providerId: "example" });
  assert.deepEqual(Object.keys(start), ["operationId"]);
  await tick();
  const prompt = events.find(event => event.type === "provider_account_prompt");
  assert.ok(prompt);
  await assert.rejects(controller.handle({ type: "start_provider_login", providerId: "example" }));
  await assert.rejects(controller.handle({ type: "respond_provider_login", operationId: start.operationId, promptId: prompt.promptId, value: "invalid" }));
  const reply = await controller.handle({ type: "respond_provider_login", operationId: start.operationId, promptId: prompt.promptId, value: "device" });
  assert.deepEqual(reply, { accepted: true });
  await tick();
  assert.equal(events.at(-1).status, "completed");
  assert.ok(!JSON.stringify(events).includes("SECRET"));
  await assert.rejects(controller.handle({ type: "respond_provider_login", operationId: start.operationId, promptId: prompt.promptId, value: "device" }));
  controller.dispose();
});

test("cancellation aborts a pending prompt and logout is blocked until settlement", async () => {
  const events = [];
  const controller = await createProviderAccounts({ runtime: fakeRuntime(async (_id, _type, interaction) => interaction.prompt({ type: "secret", message: "Code" })), onEvent: event => events.push(event) });
  const { operationId } = await controller.handle({ type: "start_provider_login", providerId: "example" });
  await tick();
  await assert.rejects(controller.handle({ type: "logout_provider_account", providerId: "example" }));
  await controller.handle({ type: "cancel_provider_login", operationId });
  await tick();
  assert.equal(events.at(-1).status, "cancelled");
  assert.ok(events.some(event => event.type === "provider_account_prompt_closed"));
  assert.deepEqual(await controller.handle({ type: "logout_provider_account", providerId: "example" }), { status: "completed" });
  controller.dispose();
});

test("provider callback can cancel manual prompt without cancelling login", async () => {
  const events = [];
  const controller = await createProviderAccounts({ runtime: fakeRuntime(async (_id, _type, interaction) => {
    const abort = new AbortController();
    const pending = interaction.prompt({ type: "manual_code", message: "Code", signal: abort.signal });
    abort.abort();
    await assert.rejects(pending);
    return { access: "SECRET" };
  }), onEvent: event => events.push(event) });
  await controller.handle({ type: "start_provider_login", providerId: "example" });
  await tick();
  assert.ok(events.some(event => event.type === "provider_account_prompt_closed"));
  assert.equal(events.at(-1).status, "completed");
  controller.dispose();
});

test("errors are redacted, including committed credential synchronization failures", async () => {
  for (const name of ["Error", "CredentialSynchronizationError"]) {
    const events = [];
    const runtime = fakeRuntime(async () => { throw Object.assign(new Error("SECRET"), { name, credential: { access: "SECRET" } }); });
    const controller = await createProviderAccounts({ runtime, onEvent: event => events.push(event) });
    await controller.handle({ type: "start_provider_login", providerId: "example" });
    await tick();
    assert.equal(events.at(-1).status, name === "Error" ? "failed" : "saved_refresh_failed");
    assert.ok(!JSON.stringify(events).includes("SECRET"));
    runtime.logout = runtime.login;
    if (name === "Error") await assert.rejects(controller.handle({ type: "logout_provider_account", providerId: "example" }), { message: "Could not remove provider credentials." });
    else assert.deepEqual(await controller.handle({ type: "logout_provider_account", providerId: "example" }), { status: "saved_refresh_failed" });
    controller.dispose();
  }
});

test("dispose aborts login and suppresses subsequent events", async () => {
  const events = [];
  let signal;
  const controller = await createProviderAccounts({ runtime: fakeRuntime(async (_id, _type, interaction) => {
    signal = interaction.signal;
    return interaction.prompt({ type: "text", message: "Domain" });
  }), onEvent: event => events.push(event) });
  await controller.handle({ type: "start_provider_login", providerId: "example" });
  await tick();
  const count = events.length;
  controller.dispose();
  await tick();
  assert.equal(signal.aborted, true);
  assert.equal(events.length, count);
  await assert.rejects(controller.handle({ type: "get_provider_accounts" }));
});

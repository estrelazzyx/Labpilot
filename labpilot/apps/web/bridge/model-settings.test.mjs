import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelSettingsStore } from "./model-settings.mjs";

const validProvider = {
  id: "local-openai",
  name: "Local OpenAI",
  baseUrl: "http://127.0.0.1:11434/v1",
  api: "openai-completions",
  authHeader: true,
  apiKey: "secret-value",
  models: [{
    id: "qwen3",
    name: "Qwen 3",
    reasoning: true,
    imageInput: false,
    contextWindow: 32768,
    maxTokens: 8192,
  }],
};

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "labpilot-model-settings-"));
  return { directory, store: new ModelSettingsStore(directory) };
}

test("stores providers and credentials without returning secrets", async () => {
  const { directory, store } = await fixture();
  try {
    const result = await store.upsert(validProvider);
    assert.equal(result.providers[0].credential, "stored");
    assert.equal(JSON.stringify(result).includes("secret-value"), false);
    const auth = JSON.parse(await readFile(join(directory, "auth.json"), "utf8"));
    assert.equal(auth["local-openai"].key, "secret-value");
    assert.equal((await stat(join(directory, "auth.json"))).mode & 0o777, 0o600);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("preserves unknown provider fields while updating managed fields", async () => {
  const { directory, store } = await fixture();
  try {
    await writeFile(join(directory, "models.json"), JSON.stringify({ providers: { "local-openai": { headers: { "x-test": "yes" }, models: [{ id: "qwen3", samplingParams: { temperature: 0.7 } }] } } }));
    await store.upsert({ ...validProvider, apiKey: "" });
    const config = JSON.parse(await readFile(join(directory, "models.json"), "utf8"));
    assert.deepEqual(config.providers["local-openai"].headers, { "x-test": "yes" });
    assert.deepEqual(config.providers["local-openai"].models[0].samplingParams, { temperature: 0.7 });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("supports environment references and deletes provider credentials", async () => {
  const { directory, store } = await fixture();
  try {
    await store.upsert({ ...validProvider, apiKey: "", environmentVariable: "LOCAL_AI_KEY" });
    const auth = JSON.parse(await readFile(join(directory, "auth.json"), "utf8"));
    assert.equal(auth["local-openai"].key, "$LOCAL_AI_KEY");
    const result = await store.delete("local-openai");
    assert.deepEqual(result.providers, []);
    const finalAuth = JSON.parse(await readFile(join(directory, "auth.json"), "utf8"));
    assert.equal("local-openai" in finalAuth, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("reads Pi JSONC files with comments and trailing commas", async () => {
  const { directory, store } = await fixture();
  try {
    await writeFile(join(directory, "models.json"), `{
      // Local provider
      "providers": {
        "local-openai": {
          "name": "Local OpenAI",
          "baseUrl": "http://127.0.0.1:11434/v1",
          "api": "openai-completions",
          "models": [{ "id": "qwen3", }],
        },
      },
    }`);
    const result = await store.list();
    assert.equal(result.providers[0].models[0].id, "qwen3");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("rejects unsafe credentials and invalid model settings before writing", async () => {
  const { directory, store } = await fixture();
  try {
    await assert.rejects(() => store.upsert({ ...validProvider, apiKey: "!read-secret" }), /literal value/);
    await assert.rejects(() => store.upsert({ ...validProvider, baseUrl: "file:///tmp/provider" }), /HTTP or HTTPS/);
    await assert.rejects(() => store.upsert({ ...validProvider, models: [{ ...validProvider.models[0], contextWindow: 0 }] }), /positive integer/);
    await assert.rejects(() => readFile(join(directory, "models.json")), /ENOENT/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("defaults a blank display name and a first-time save cannot replace an existing provider", async () => {
  const { directory, store } = await fixture();
  try {
    const [first, duplicate] = await Promise.allSettled([
      store.upsert({ ...validProvider, name: "   " }, { createOnly: true }),
      store.upsert({ ...validProvider, name: "Unexpected", apiKey: "different" }, { createOnly: true }),
    ]);
    assert.equal(first.status, "fulfilled");
    assert.equal(duplicate.status, "rejected");
    assert.equal(first.value.providers[0].name, "127.0.0.1");
    const saved = await store.list();
    assert.equal(saved.providers[0].name, "127.0.0.1");
    assert.doesNotMatch(JSON.stringify(saved), /secret-value|different/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a first-time save with unreadable credential metadata leaves model settings untouched", async () => {
  const { directory, store } = await fixture();
  try {
    await writeFile(join(directory, "auth.json"), "{ malformed");
    await assert.rejects(() => store.upsert(validProvider, { createOnly: true }), /invalid JSONC/);
    await assert.rejects(() => readFile(join(directory, "models.json")), /ENOENT/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

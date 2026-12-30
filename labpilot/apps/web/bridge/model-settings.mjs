import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse, printParseErrorCode } from "jsonc-parser";

const supportedApis = new Set([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
]);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readObject(path, fallback) {
  try {
    const errors = [];
    const parsed = parse(await readFile(path, "utf8"), errors, { allowTrailingComma: true });
    if (errors.length) throw new Error(`${basename(path)} contains invalid JSONC (${printParseErrorCode(errors[0].error)}).`);
    if (!isRecord(parsed)) throw new Error(`${basename(path)} must contain a JSON object.`);
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(path, value, mode) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode, flag: "wx" });
    await rename(temporary, path);
    await chmod(path, mode);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function normalizeProvider(input) {
  if (!isRecord(input)) throw new Error("Provider configuration is required.");
  const id = String(input.id ?? "").trim();
  const name = String(input.name ?? "").trim();
  const baseUrl = String(input.baseUrl ?? "").trim().replace(/\/$/, "");
  const api = String(input.api ?? "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) throw new Error("Provider ID may contain only letters, numbers, dots, underscores, and hyphens.");
  if (!supportedApis.has(api)) throw new Error("Unsupported provider API type.");
  let parsedUrl;
  try { parsedUrl = new URL(baseUrl); } catch { throw new Error("Base URL must be a valid URL."); }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error("Base URL must use HTTP or HTTPS.");
  if (!Array.isArray(input.models) || input.models.length === 0) throw new Error("Add at least one model.");
  const seen = new Set();
  const models = input.models.map(value => {
    if (!isRecord(value)) throw new Error("Invalid model configuration.");
    const modelId = String(value.id ?? "").trim();
    const modelName = String(value.name ?? "").trim();
    const contextWindow = Number(value.contextWindow);
    const maxTokens = Number(value.maxTokens);
    if (!modelId) throw new Error("Every model needs an ID.");
    if (seen.has(modelId)) throw new Error(`Duplicate model ID: ${modelId}`);
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) throw new Error(`Context window for ${modelId} must be a positive integer.`);
    if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error(`Max output for ${modelId} must be a positive integer.`);
    seen.add(modelId);
    return {
      id: modelId,
      ...(modelName && modelName !== modelId ? { name: modelName } : {}),
      reasoning: Boolean(value.reasoning),
      input: value.imageInput ? ["text", "image"] : ["text"],
      contextWindow,
      maxTokens,
    };
  });
  return { id, provider: { name: name || parsedUrl.hostname, baseUrl, api, authHeader: Boolean(input.authHeader), models } };
}

function credentialStatus(credential, provider) {
  if (isRecord(credential) && credential.type === "oauth") return "oauth";
  if (isRecord(credential) && credential.type === "api_key") return "stored";
  if (typeof provider.apiKey === "string" && provider.apiKey) return "models.json";
  return "missing";
}

export class ModelSettingsStore {
  constructor(agentDir) {
    this.modelsPath = join(agentDir, "models.json");
    this.authPath = join(agentDir, "auth.json");
    this.writes = Promise.resolve();
  }

  async list() {
    const modelsConfig = await readObject(this.modelsPath, { providers: {} });
    const authConfig = await readObject(this.authPath, {});
    const providers = isRecord(modelsConfig.providers) ? modelsConfig.providers : {};
    return {
      configPath: this.modelsPath,
      providers: Object.entries(providers).flatMap(([id, value]) => {
        if (!isRecord(value)) return [];
        return [{
          id,
          name: typeof value.name === "string" ? value.name : id,
          baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : "",
          api: typeof value.api === "string" ? value.api : "openai-completions",
          authHeader: value.authHeader === true,
          credential: credentialStatus(authConfig[id], value),
          models: Array.isArray(value.models) ? value.models.flatMap(model => {
            if (!isRecord(model) || typeof model.id !== "string") return [];
            return [{
              id: model.id,
              name: typeof model.name === "string" ? model.name : model.id,
              reasoning: model.reasoning === true,
              imageInput: Array.isArray(model.input) && model.input.includes("image"),
              contextWindow: Number.isInteger(model.contextWindow) ? model.contextWindow : 128000,
              maxTokens: Number.isInteger(model.maxTokens) ? model.maxTokens : 16384,
            }];
          }) : [],
        }];
      }),
    };
  }

  upsert(input, { createOnly = false } = {}) {
    return this.enqueue(() => this.saveProvider(input, createOnly));
  }

  enqueue(write) {
    const operation = this.writes.then(write);
    this.writes = operation.catch(() => {});
    return operation;
  }

  async saveProvider(input, createOnly) {
    const { id, provider } = normalizeProvider(input);
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    const environmentVariable = typeof input.environmentVariable === "string" ? input.environmentVariable.trim() : "";
    if (apiKey && (apiKey.startsWith("!") || apiKey.includes("$"))) {
      throw new Error("API key must be a literal value. Use the environment variable field for references.");
    }
    if (environmentVariable && !/^[A-Z_][A-Z0-9_]*$/.test(environmentVariable)) {
      throw new Error("Environment variable must use uppercase letters, numbers, and underscores.");
    }

    const modelsConfig = await readObject(this.modelsPath, { providers: {} });
    const providers = isRecord(modelsConfig.providers) ? modelsConfig.providers : {};
    if (createOnly && Object.hasOwn(providers, id)) throw new Error("该供应商已存在，请在模型设置中编辑。");
    const authConfig = apiKey || environmentVariable ? await readObject(this.authPath, {}) : undefined;
    const existingProvider = isRecord(providers[id]) ? providers[id] : {};
    const existingModels = Array.isArray(existingProvider.models) ? existingProvider.models : [];
    const mergedModels = provider.models.map(model => {
      const existingModel = existingModels.find(value => isRecord(value) && value.id === model.id);
      return isRecord(existingModel) ? { ...existingModel, ...model } : model;
    });
    await writeJsonAtomic(this.modelsPath, { ...modelsConfig, providers: { ...providers, [id]: { ...existingProvider, ...provider, models: mergedModels } } }, 0o600);

    if (authConfig) await writeJsonAtomic(this.authPath, {
      ...authConfig, [id]: { type: "api_key", key: apiKey || `$${environmentVariable}` },
    }, 0o600);
    return this.list();
  }

  delete(id) {
    return this.enqueue(() => this.deleteProvider(id));
  }

  async deleteProvider(id) {
    if (typeof id !== "string" || !id) throw new Error("Provider ID is required.");
    const modelsConfig = await readObject(this.modelsPath, { providers: {} });
    const providers = isRecord(modelsConfig.providers) ? { ...modelsConfig.providers } : {};
    delete providers[id];
    await writeJsonAtomic(this.modelsPath, { ...modelsConfig, providers }, 0o600);
    const authConfig = await readObject(this.authPath, {});
    if (id in authConfig) {
      const nextAuth = { ...authConfig };
      delete nextAuth[id];
      await writeJsonAtomic(this.authPath, nextAuth, 0o600);
    }
    return this.list();
  }
}

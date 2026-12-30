import type { ModelProviderDraft, ProviderApi } from "./types";

export const modelApis: { value: ProviderApi; label: string }[] = [
  { value: "openai-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
  { value: "google-generative-ai", label: "Google Generative AI" },
];

export interface FirstModelFields {
  address: string;
  model: string;
  api: ProviderApi;
  apiKey: string;
}

export function validateFirstModel(fields: FirstModelFields) {
  const errors: Partial<Record<"address" | "model" | "apiKey", string>> = {};
  let url: URL | undefined;
  try {
    url = new URL(fields.address.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      fields.address.includes("?") || fields.address.includes("#")) {
      errors.address = "请填写 HTTP 或 HTTPS 基础地址。密钥应填在下方。";
    } else if (/\/(chat\/completions|responses|messages|models)\/*$/i.test(url.pathname)) {
      errors.address = "请填写基础地址，例如以 /v1 结尾的地址。";
    }
  } catch {
    errors.address = "请填写带有 http:// 或 https:// 的服务地址。";
  }
  const modelId = fields.model.trim();
  if (!modelId) errors.model = "请输入服务商提供的模型 ID。";
  else if (modelId.length > 256 || /\s|\p{Cc}/u.test(modelId) || modelId.includes("://")) {
    errors.model = "请输入完整模型 ID，允许斜线，不包含网址、空格或控制字符。";
  }
  const apiKey = fields.apiKey.trim();
  if (apiKey.startsWith("!") || apiKey.includes("$")) errors.apiKey = "请填入密钥本身。环境变量可在模型设置中配置。";
  return { errors, url, modelId, apiKey };
}

export function firstModelProvider(fields: FirstModelFields, providerId: string): ModelProviderDraft | undefined {
  const { errors, url, modelId, apiKey } = validateFirstModel(fields);
  if (!url || Object.keys(errors).length) return undefined;
  return {
    id: providerId,
    name: url.hostname,
    baseUrl: url.href.replace(/\/+$/, ""),
    api: fields.api,
    authHeader: Boolean(apiKey) && fields.api.startsWith("openai-"),
    ...(apiKey ? { apiKey } : {}),
    models: [{ id: modelId, name: modelId, reasoning: false, imageInput: false, contextWindow: 128000, maxTokens: 16384 }],
  };
}

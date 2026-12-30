import { timingSafeEqual } from "node:crypto";

export function secureEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const candidate = Buffer.from(left);
  const expected = Buffer.from(right);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export const textId = value => typeof value === "string" && /^[\w.-]{1,120}$/.test(value);

export function freshSeconds(timestamp, now) {
  return typeof timestamp === "string" && /^\d{1,13}$/.test(timestamp)
    && Math.abs(Math.floor(now / 1000) - Number(timestamp)) <= 300;
}

export function decodeBase64(value) {
  if (typeof value !== "string" || !value.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
  const buffer = Buffer.from(value, "base64");
  if (buffer.toString("base64") === value) return buffer;
}

export async function platformRequest(fetcher, url, { method = "POST", body, headers } = {}) {
  const response = await fetcher(url, {
    method, headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Platform request failed.");
  return response;
}

export function cachedPlatformToken(cache, config, load) {
  const existing = cache.get(config);
  if (existing && (existing.promise || existing.expiresAt > Date.now())) {
    return existing.promise ?? Promise.resolve(existing.token);
  }
  const promise = load().then(({ token, expiresIn }) => {
    if (typeof token !== "string" || !token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error("Platform did not provide a usable token.");
    }
    cache.set(config, { token, expiresAt: Date.now() + (expiresIn - 60) * 1000 });
    return token;
  }).catch(error => {
    cache.delete(config);
    throw error;
  });
  cache.set(config, { promise });
  return promise;
}

export function limitReply(text, maxBytes) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const marker = "\n\n检索来源\n";
  const split = text.lastIndexOf(marker);
  const footer = split >= 0 ? text.slice(split) : "";
  const suffix = Buffer.byteLength(footer) < maxBytes / 2 ? footer : "";
  const budget = maxBytes - Buffer.byteLength(suffix) - Buffer.byteLength("…");
  let size = 0;
  let head = "";
  for (const character of text) {
    size += Buffer.byteLength(character);
    if (size > budget) break;
    head += character;
  }
  return head.trimEnd() + "…" + suffix;
}

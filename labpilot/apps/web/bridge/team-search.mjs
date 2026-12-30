import { isIP } from "node:net";

const maxResults = 5;
const maxBytes = 32 * 1024;
const privateSuffix = /(?:^|\.)(?:localhost|localdomain|local|internal|lan|home|corp|intranet|private|invalid|test|onion|example|arpa)$/i;

export function publicSearchQuery(value) {
  if (value === undefined) return undefined;
  const query = typeof value === "string" ? value.normalize("NFKC").trim() : "";
  if (query.length < 2 || query.length > 120 || !/^[\p{L}\p{M}\p{N} .,'’()\-]+$/u.test(query)
    || /\b(?:api[ -]?key|password|secret|bearer|token|credential|authorization)\b|密码|口令|密钥|凭据|访问令牌/i.test(query)
    || /[a-z\d_-]{20,}|(?:[a-z\d-]+\.)+[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(query)) {
    throw new Error("网页搜索仅接受 2 至 120 字的公开关键词。请移除链接、路径、账号或凭据。");
  }
  return query;
}

function sourceURL(value) {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/\.$/, "");
    if (url.protocol === "https:" && !url.username && !url.password && !url.port
      && hostname.includes(".") && !hostname.startsWith("[") && !isIP(hostname) && !privateSuffix.test(hostname)) {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

function safeText(value, max) {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, max) : "";
}

async function readResults(response) {
  if (!response.ok || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("Invalid search response");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error("Search response exceeded size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const results = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.results;
  if (!Array.isArray(results) || results.length > 40) throw new Error("Invalid search results");
  const seen = new Set();
  const sources = [];
  for (const item of results) {
    const url = sourceURL(item?.url);
    const title = safeText(item?.title, 160);
    const snippet = safeText(item?.snippet, 500);
    if (!url || !title || !snippet || seen.has(url)) continue;
    seen.add(url);
    sources.push({ url, title, snippet });
    if (sources.length === maxResults) break;
  }
  return sources;
}

export function createTeamSearch(value) {
  if (!value) return null;
  let endpoint;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.search || url.hash
      || !url.port || url.pathname !== "/search") return null;
    endpoint = url.href;
  } catch {
    return null;
  }
  return async (query, signal) => {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: publicSearchQuery(query), limit: maxResults }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    return readResults(response);
  };
}

export const stripUnknownWebCitations = (text, count) => text.replace(/\[W(\d+)\]/gi,
  (label, number) => number === String(Number(number)) && Number(number) > 0 && Number(number) <= count ? label : "");

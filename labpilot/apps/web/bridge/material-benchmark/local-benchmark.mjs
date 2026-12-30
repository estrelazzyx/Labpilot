import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { benchmarkCases, benchmarkEvidence } from "./benchmark.mjs";

function endpoint(input) {
  const url = new URL(input);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/v1/chat/completions") {
    throw new Error("此测评入口只支持 127.0.0.1 的本机模拟服务和固定接口。");
  }
  return url;
}

async function boundedBody(response) {
  const limit = 32_000;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("模拟响应超过限制。");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

export async function measureLocal({ url, model, suite, signal }) {
  const target = endpoint(url);
  if (typeof model !== "string" || !/^[\w][\w:./-]{0,159}$/.test(model)) throw new Error("请指定有效的模拟模型 ID。");
  const benchmark = benchmarkCases(suite);
  const rows = [];
  for (const sample of benchmark.samples) {
    signal?.throwIfAborted();
    const started = performance.now();
    try {
      const deadline = AbortSignal.timeout(5000);
      const response = await fetch(target, {
        method: "POST", redirect: "error", headers: { "content-type": "application/json" },
        signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
        body: JSON.stringify({ model, messages: sample.messages, max_tokens: 256, temperature: 0, stream: false }),
      });
      if (!response.ok) throw new Error("模拟模型未完成样本。");
      const body = await boundedBody(response);
      rows.push({ id: sample.id, text: body.choices?.[0]?.message?.content, durationMs: performance.now() - started });
    } catch {
      signal?.throwIfAborted();
      rows.push({ id: sample.id, durationMs: performance.now() - started });
    }
  }
  const report = benchmarkEvidence(suite, rows, { transport: "local_mock" });
  return { model, ...report };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [url, model, suite, ...extra] = process.argv.slice(2);
    if (!url || !model || !suite || extra.length) throw new Error("用法：node local-benchmark.mjs <本机模拟接口> <模型ID> <citations|audit>");
    const report = await measureLocal({ url, model, suite });
    console.log(JSON.stringify(report, null, 2));
    if (!report.successful) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

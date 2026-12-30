import assert from "node:assert/strict";
import test from "node:test";
import { aggregateUsage } from "./usage-stats.mjs";

const day = (date, hour = 12) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00`).getTime();

function assistantEntry(date, totalTokens, provider = "glm", model = "GLM-5.3") {
  return JSON.stringify({
    type: "message",
    timestamp: day(date),
    message: {
      role: "assistant",
      provider,
      model,
      usage: { totalTokens, cost: { total: totalTokens / 1_000_000 } },
    },
  });
}

test("aggregates sessions, tokens, streaks, and per-model usage", () => {
  const now = day("2026-09-10");
  const files = [
    {
      mtimeMs: day("2026-09-09"),
      text: [
        JSON.stringify({ type: "session_info", name: "Chat" }),
        JSON.stringify({ type: "message", timestamp: day("2026-09-08"), message: { role: "user", content: "hi" } }),
        assistantEntry("2026-09-08", 1000),
        assistantEntry("2026-09-08", 500, "openai", "gpt-5.6-sol"),
      ].join("\n"),
    },
    {
      mtimeMs: day("2026-09-10"),
      text: [
        JSON.stringify({ type: "message", timestamp: day("2026-09-09"), message: { role: "user", content: "go" } }),
        assistantEntry("2026-09-09", 2000),
      ].join("\n"),
    },
    { mtimeMs: day("2026-09-01"), text: "" },
  ];
  const stats = aggregateUsage(files, now);
  assert.equal(stats.totals.sessions, 2);
  assert.equal(stats.totals.messages, 5);
  assert.equal(stats.totals.tokens, 3500);
  assert.equal(stats.totals.costUsd, 0.0035);
  assert.deepEqual(stats.models.map(model => model.key), ["glm/GLM-5.3", "openai/gpt-5.6-sol"]);
  assert.equal(stats.models[0].messages, 2);
  assert.equal(stats.peakDayTokens, 2000);
  assert.equal(stats.currentStreakDays, 2);
  assert.equal(stats.longestStreakDays, 2);
  assert.deepEqual(stats.days.map(bucket => bucket.day), ["2026-09-08", "2026-09-09"]);
  assert.equal(stats.days[0].byModel["glm/GLM-5.3"], 1000);
});

test("reports an ended streak and skips malformed lines", () => {
  const now = day("2026-09-10");
  const files = [{
    mtimeMs: day("2026-09-05"),
    text: ["not json", assistantEntry("2026-09-05", 100)].join("\n"),
  }];
  const stats = aggregateUsage(files, now);
  assert.equal(stats.totals.tokens, 100);
  assert.equal(stats.currentStreakDays, 0);
  assert.equal(stats.longestStreakDays, 1);
  assert.equal(stats.totals.sessions, 1);
});

test("uses actual JSONL dates across midnight instead of the file modification date", () => {
  const start = new Date(2026, 11, 21, 23, 55).getTime();
  const end = start + 10 * 60_000;
  const mtimeMs = day("2026-12-30");
  const message = (timestamp, tokens) => JSON.stringify({
    type: "message", timestamp: new Date(timestamp).toISOString(),
    message: { role: "assistant", usage: { totalTokens: tokens } },
  });
  const stats = aggregateUsage([{ mtimeMs, text: [
    JSON.stringify({ type: "session", timestamp: new Date(2026, 11, 20).toISOString() }),
    message(start, 410), message(end, 190),
    JSON.stringify({ type: "session_info", name: "renamed", timestamp: new Date(mtimeMs).toISOString() }),
  ].join("\n") }], mtimeMs);
  assert.deepEqual(stats.days.map(d => [d.day, d.tokens]), [["2026-12-21", 410], ["2026-12-22", 190]]);
  assert.equal(stats.peakDayTokens, 410);
  assert.equal(stats.longestChatMinutes, 10);
  assert.equal(stats.currentStreakDays, 0);
  assert.equal(stats.longestStreakDays, 2);
});

test("falls back to message time, then file time, and ignores non-message metadata", () => {
  const mtimeMs = day("2026-10-09");
  const stats = aggregateUsage([{ mtimeMs, text: [
    "null", JSON.stringify({ type: "session_info", timestamp: 1 }),
    JSON.stringify({ type: "message", timestamp: "invalid", message: { role: "assistant", timestamp: day("2026-10-08") } }),
    JSON.stringify({ type: "message", timestamp: "invalid", message: { role: "assistant" } }),
  ].join("\n") }], mtimeMs);
  assert.deepEqual(stats.days.map(d => d.day), ["2026-10-08", "2026-10-09"]);
  assert.equal(stats.longestChatMinutes, 24 * 60);
});

test("measures streaks in local calendar days through both daylight saving changes", () => {
  const saved = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    for (const [first, second, today] of [
      ["2026-03-08", "2026-03-09", "2026-03-10"], ["2026-11-01", "2026-11-02", "2026-11-03"],
    ]) {
      const files = [{ mtimeMs: day(today), text: [assistantEntry(first, 20), assistantEntry(second, 30)].join("\n") }];
      const stats = aggregateUsage(files, day(today));
      assert.equal(stats.longestStreakDays, 2);
      assert.equal(stats.currentStreakDays, 2);
      assert.equal(aggregateUsage([{ mtimeMs: day(today), text: assistantEntry(first, 20) }], day(second)).currentStreakDays, 1);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

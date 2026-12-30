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

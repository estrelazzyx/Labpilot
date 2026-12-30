function dayKey(timestamp) {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Treat local date labels as ordinals. Adjacent local midnights can be 23 or 25 hours apart.
function dayNumber(day) {
  return Date.parse(day + "T00:00:00Z") / 86_400_000;
}

function messageTime(value) {
  const ms = typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : value;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : undefined;
}

function addStreakDays(days) {
  let longest = 0;
  let currentRun = 0;
  let previous;
  for (const day of days) {
    if (previous !== undefined && day - previous === 1) {
      currentRun += 1;
    } else {
      currentRun = 1;
    }
    longest = Math.max(longest, currentRun);
    previous = day;
  }
  return { longest, currentRun };
}

/**
 * Aggregates real Pi session JSONL content into workspace usage statistics.
 * files: [{ mtimeMs, text }] — one entry per session file.
 */
export function aggregateUsage(files, nowMs = Date.now()) {
  let sessions = 0;
  let messages = 0;
  let tokens = 0;
  let costUsd = 0;
  let longestChatMinutes = 0;
  const perModel = new Map();
  const perDay = new Map();

  for (const file of files) {
    let firstTimestamp;
    let lastTimestamp;
    let fileMessages = 0;
    sessions += 1;
    for (const line of file.text.split("\n")) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type !== "message" || !entry.message) continue;
      const timestamp = messageTime(entry.timestamp) ?? messageTime(entry.message.timestamp) ?? file.mtimeMs;
      if (firstTimestamp === undefined || timestamp < firstTimestamp) firstTimestamp = timestamp;
      if (lastTimestamp === undefined || timestamp > lastTimestamp) lastTimestamp = timestamp;
      fileMessages += 1;
      messages += 1;
      if (entry.message.role !== "assistant") continue;
      const usage = entry.message.usage;
      const entryTokens = usage && Number.isFinite(usage.totalTokens) ? usage.totalTokens : 0;
      const entryCost = usage?.cost && Number.isFinite(usage.cost.total) ? usage.cost.total : 0;
      tokens += entryTokens;
      costUsd += entryCost;
      const modelKey = `${entry.message.provider ?? "unknown"}/${entry.message.model ?? "unknown"}`;
      const model = perModel.get(modelKey) ?? { key: modelKey, tokens: 0, messages: 0 };
      model.tokens += entryTokens;
      model.messages += 1;
      perModel.set(modelKey, model);
      const day = dayKey(timestamp);
      const bucket = perDay.get(day) ?? { day, tokens: 0, messages: 0, byModel: {} };
      bucket.tokens += entryTokens;
      bucket.messages += 1;
      bucket.byModel[modelKey] = (bucket.byModel[modelKey] ?? 0) + entryTokens;
      perDay.set(day, bucket);
    }
    if (firstTimestamp !== undefined && lastTimestamp > firstTimestamp) {
      longestChatMinutes = Math.max(longestChatMinutes, Math.round((lastTimestamp - firstTimestamp) / 60_000));
    }
    if (fileMessages === 0) sessions -= 1;
  }

  const activeDays = [...perDay.keys()].sort();
  const today = dayNumber(dayKey(nowMs));
  const dates = activeDays.map(dayNumber).filter(day => day <= today);
  const { longest, currentRun } = addStreakDays(dates);
  const currentStreak = dates.length && today - dates.at(-1) <= 1 ? currentRun : 0;

  const days = [...perDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const peakDayTokens = days.reduce((peak, bucket) => Math.max(peak, bucket.tokens), 0);
  return {
    totals: { sessions, messages, tokens, costUsd: Number(costUsd.toFixed(4)) },
    longestChatMinutes,
    peakDayTokens,
    currentStreakDays: currentStreak,
    longestStreakDays: longest,
    models: [...perModel.values()].sort((a, b) => b.tokens - a.tokens),
    days,
  };
}

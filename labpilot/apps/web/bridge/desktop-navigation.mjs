import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";

const PROJECT_DETAIL_LIMIT = 40;
const SESSION_LIMIT = 40;

export function ordinarySessionDir(storage, project) {
  return join(storage, createHash("sha256").update(project).digest("hex"));
}

export async function checkedSession(storage, project, name) {
  if (typeof name !== "string" || name.length > 240 || name !== basename(name)
    || /[\\/\p{Cc}]/u.test(name) || !name.endsWith(".jsonl")) throw new Error("当前项目没有此会话。");
  const dir = ordinarySessionDir(storage, project);
  const path = join(dir, name);
  const info = await lstat(path);
  if (!info.isFile() || await realpath(path) !== path) throw new Error("当前项目没有此会话。");
  return { path, info };
}

async function sessionTitle(path, fallback) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return fallback;
    const prefix = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    let first;
    let title;
    for (const line of prefix.subarray(0, bytesRead).toString().split("\n")) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === "session_info") title = entry.name;
        if (!first && entry.type === "message" && entry.message?.role === "user") {
          const content = entry.message.content;
          if (typeof content === "string") first = content.trim();
          else if (Array.isArray(content)) {
            first = content.find(part => part?.type === "text" && typeof part.text === "string" && part.text.trim())?.text;
            const images = content.filter(part => part?.type === "image").length;
            if (!first && images) first = "图片对话（" + images + " 张）";
          }
        }
      } catch { /* Ignore truncated or invalid lines. */ }
    }
    return [title, first].find(text => typeof text === "string" && text.trim())?.trim().slice(0, 100) ?? fallback;
  } finally { await file.close(); }
}

export async function desktopIndex(storage, projectRegistry, store, dialogue) {
  const grouped = [];
  const projects = [...projectRegistry];
  const activeIndex = projects.indexOf(dialogue?.project);
  const prefixLength = activeIndex >= PROJECT_DETAIL_LIMIT ? PROJECT_DETAIL_LIMIT - 1 : PROJECT_DETAIL_LIMIT;
  for (const [index, project] of projects.entries()) {
    // Keep every registered project searchable, but reserve a detailed index for the active one.
    const title = basename(project) || "/";
    if (index >= prefixLength && index !== activeIndex) {
      grouped.push({ project, title, entries: [] });
      continue;
    }
    const sessions = [];
    try {
      const directory = ordinarySessionDir(storage, project);
      if (await realpath(directory) !== directory) throw new Error("Invalid session directory");
      const entries = (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith(".jsonl"));
      // File names reflect creation time. Check metadata in batches before reading the most recent titles.
      const candidates = [];
      for (let i = 0; i < entries.length; i += SESSION_LIMIT) {
        await Promise.all(entries.slice(i, i + SESSION_LIMIT).map(async ({ name }) => {
          try {
            const { path, info } = await checkedSession(storage, project, name);
            candidates.push({ name, path, modified: info.mtimeMs });
          } catch { /* Skip missing or invalid sessions. */ }
        }));
      }
      candidates.sort((a, b) => b.modified - a.modified || b.name.localeCompare(a.name));
      let currentIndex = dialogue?.kind === "session" && dialogue.project === project
        ? candidates.findIndex(candidate => candidate.name === dialogue.session) : -1;
      for (let i = 0; i < candidates.length && sessions.length < SESSION_LIMIT; i++) {
        // Reserve the last visible slot for a restored conversation, counting only readable titles.
        if (sessions.length === SESSION_LIMIT - 1 && currentIndex > i) {
          const [current] = candidates.splice(currentIndex, 1);
          candidates.splice(i, 0, current);
          currentIndex = -1;
        }
        const { name, path, modified } = candidates[i];
        try {
          sessions.push({ kind: "session", project, session: name, title: await sessionTitle(path, "未命名会话"), modified });
        } catch { /* A removed or unreadable file cannot be navigated to. */ }
      }
    } catch { /* Empty projects do not have a session directory yet. */ }
    const teams = store.list(project);
    const teamEntries = store.desktopChats(project, 60).flatMap(chat => {
      const team = teams.find(item => item.id === chat.team);
      if (!team) return [];
      const member = [team.main, ...team.roles].find(role => role.id === chat.role);
      const title = chat.private ? "私聊 · " + (member?.name ?? "历史角色") : chat.title;
      return [{ kind: "team", project, teamId: team.id, chatId: chat.id, title, teamName: team.name, modified: chat.updated,
        pinned: Boolean(chat.pinned), archived: Boolean(chat.archived) }];
    });
    const teamLinks = teams.map(team => ({ kind: "team", project, teamId: team.id, title: team.name, teamName: team.name, modified: 0 }));
    grouped.push({ project, title, entries: [...sessions, ...teamEntries, ...teamLinks].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.modified - a.modified) });
  }
  return grouped;
}

export async function checkedDesktopView(storage, registry, store, input) {
  if (!input || !registry.has(input.project) || await realpath(input.project) !== input.project) {
    throw new Error("此项目未登记或已移动。");
  }
  const { project } = input;
  if (input.kind === "project" || input.kind === "draft" || input.kind === "team_home") return { kind: input.kind, project };
  if (input.kind === "session") {
    await checkedSession(storage, project, input.session);
    return { kind: "session", project, session: input.session };
  }
  if (input.kind === "team") {
    if (input.chatId) store.chat(project, input.teamId, input.chatId);
    else store.team(project, input.teamId);
    return { kind: "team", project, teamId: input.teamId, ...(input.chatId ? { chatId: input.chatId } : {}) };
  }
  throw new Error("不支持的桌面导航目标。");
}

import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse } from "node:path";

/** Browse the bridge host's filesystem; hidden directories remain accessible by explicit path. */
export async function browseDirectories(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid directory request.");
  const requested = input.path === undefined ? homedir() : input.path;
  if (typeof requested !== "string" || !requested || requested.includes("\0") || !isAbsolute(requested)) {
    throw new Error("Directory path must be an absolute path.");
  }
  const path = await realpath(requested);
  if (!(await stat(path)).isDirectory()) throw new Error("Path is not a directory.");
  const entries = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const child = join(path, entry.name);
    if (entry.isDirectory()) entries.push({ name: entry.name, path: child });
    else if (entry.isSymbolicLink()) {
      try {
        if ((await stat(child)).isDirectory()) entries.push({ name: entry.name, path: child });
      } catch { /* Ignore dangling or inaccessible links. */ }
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
  const parent = dirname(path);
  return {
    path,
    parent: parent === path ? null : parent,
    entries,
    roots: [{ name: "主目录", path: homedir() }, { name: "文件系统", path: parse(path).root }],
  };
}

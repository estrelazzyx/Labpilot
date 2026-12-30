import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const objectId = /^[a-f0-9]{40}$/;
const maxFile = 128 * 1024;
const maxChanges = 150;
const maxTracked = 500;
const invalid = () => new Error("文件不在授权仓库内，或使用了不支持的符号链接。");
const baseEnv = { PATH: "/usr/bin:/bin", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_LITERAL_PATHSPECS: "1" };

function relativePath(path) {
  if (typeof path !== "string" || path.length > 768 || /[\p{Cc}\p{Cf}\\\uFFFD]/u.test(path)
    || path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) throw invalid();
  return path;
}

async function contained(root, path, metadata = false) {
  if (!metadata) relativePath(path);
  let current = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const item = await lstat(current);
    if (item.isSymbolicLink() || (index < parts.length - 1 && !item.isDirectory())) throw invalid();
  }
  if (await realpath(current) !== current) throw invalid();
  return current;
}

async function bytes(root, relative, budget = maxFile, metadata = false) {
  const path = await contained(root, relative, metadata);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > budget) throw new Error("文件不是常规文件，或超出只读比较限制。");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await file.stat();
    if (!actual.isFile() || actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size > budget
      || await contained(root, relative, metadata) !== path) throw invalid();
    const buffer = Buffer.alloc(actual.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== actual.size) throw new Error("文件在比较时发生变化，请刷新。");
    return { content: buffer.subarray(0, bytesRead), mode: actual.mode & 0o111 ? "100755" : "100644" };
  } finally {
    await file.close();
  }
}

async function verifyObjects(root) {
  const folders = [root];
  let count = 0;
  while (folders.length) {
    for await (const item of await opendir(folders.pop())) {
      if (++count > 35000) throw new Error("Git 对象目录超出检查限制。");
      if (item.isSymbolicLink() || item.name === "alternates" || item.name === "http-alternates") throw invalid();
      if (item.isDirectory()) folders.push(join(item.parentPath, item.name));
      else if (!item.isFile()) throw invalid();
    }
  }
}

async function metadataFile(root, path, budget) {
  try { return (await bytes(root, path, budget, true)).content.toString("utf8").trim(); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
}

async function workspace(project, operation) {
  if (await realpath(project) !== project) throw invalid();
  try { await contained(project, ".git", true); }
  catch (error) { if (error.code === "ENOENT") return { kind: "not-git" }; throw error; }
  const gitDir = join(project, ".git");
  if (!(await lstat(gitDir)).isDirectory()) throw new Error("此版本只支持 Git 元数据位于当前项目内的独立仓库。");
  const objectDir = await contained(gitDir, "objects", true);
  await verifyObjects(objectDir);
  const head = await metadataFile(gitDir, "HEAD", 2048);
  const ref = head.startsWith("ref: ") ? head.slice(5) : "";
  if (ref && (!/^refs\/heads\/[\w./-]+$/.test(ref) || ref.split("/").some(part => !part || part === "." || part === ".."))) {
    throw new Error("Git 分支格式不受支持。");
  }
  let revision = ref ? await metadataFile(gitDir, ref, 2048) : head;
  if (ref && !revision) {
    const packed = await metadataFile(gitDir, "packed-refs", 256 * 1024);
    revision = packed.split("\n").find(line => line.endsWith(" " + ref))?.split(" ")[0] ?? "";
  }
  if ((!ref && !revision) || (revision && !objectId.test(revision))) throw new Error("Git 对象格式不受支持。");
  const scratch = await mkdtemp(join(tmpdir(), "labpilot-git-"));
  try {
    await mkdir(join(scratch, "objects"));
    await mkdir(join(scratch, "refs"));
    await writeFile(join(scratch, "HEAD"), (revision || "ref: refs/heads/empty") + "\n");
    try {
      const index = await bytes(gitDir, "index", 4 * 1024 * 1024, true);
      await writeFile(join(scratch, "index"), index.content);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const env = { ...baseEnv, HOME: scratch, GIT_OBJECT_DIRECTORY: objectDir };
    const git = async (args, maxBuffer = 512 * 1024) => (await exec("/usr/bin/git", [
      "--no-pager", "--git-dir=" + scratch, "--work-tree=" + project, ...args,
    ], { cwd: project, env, encoding: "buffer", maxBuffer, timeout: 3000 })).stdout;
    return await operation({ branch: ref ? ref.slice(11) : "分离 HEAD · " + revision.slice(0, 8), revision, git, scratch });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function changes(project, { revision, git }) {
  const head = new Map();
  const index = new Map();
  const conflicted = new Set();
  let limited = false;
  function entries(buffer, pattern, add) {
    for (const entry of buffer.toString("utf8").split("\0").filter(Boolean)) {
      const match = entry.match(pattern);
      if (!match) { limited = true; continue; }
      const [, mode, oid, stage, path] = match;
      try { relativePath(path); } catch { limited = true; continue; }
      add(path, { mode, oid }, stage);
    }
  }
  if (revision) entries(await git(["ls-tree", "-r", "-z", "HEAD"]), /^(\d+) (?:blob|commit) ([a-f0-9]{40})()\t(.+)$/s,
    (path, entry) => head.set(path, entry));
  entries(await git(["ls-files", "--stage", "-z"]), /^(\d+) ([a-f0-9]{40}) ([0-3])\t(.+)$/s, (path, entry, stage) => {
    if (stage === "0") index.set(path, entry);
    else conflicted.add(path);
  });
  const staged = [];
  const unstaged = [];
  const untracked = [];
  const push = (section, value) => {
    if (section.length < maxChanges) section.push(value);
    else limited = true;
  };
  let compared = 0;
  let budget = 12 * 1024 * 1024;
  for (const path of new Set([...head.keys(), ...index.keys(), ...conflicted])) {
    const before = head.get(path);
    const after = index.get(path);
    const special = [before, after].some(entry => entry && !/^100(?:644|755)$/.test(entry.mode));
    if (conflicted.has(path)) { push(unstaged, { path, status: "冲突", preview: false }); continue; }
    if (before?.oid !== after?.oid || before?.mode !== after?.mode) {
      push(staged, { path, status: !before ? "新增" : !after ? "删除" : "修改", preview: !special });
    }
    if (!after) continue;
    if (special) { limited = true; continue; }
    if (++compared > maxTracked || budget <= 0) { limited = true; continue; }
    try {
      const file = await bytes(project, path, Math.min(budget, maxFile));
      budget -= file.content.length;
      const oid = createHash("sha1").update("blob " + file.content.length + "\0").update(file.content).digest("hex");
      if (oid !== after.oid || file.mode !== after.mode) push(unstaged, { path, status: "修改", preview: true });
    } catch (error) {
      if (error.code === "ENOENT") push(unstaged, { path, status: "删除", preview: true });
      else limited = true;
    }
  }
  for (const path of (await git(["ls-files", "--others", "--exclude-per-directory=.gitignore", "-z"])).toString("utf8").split("\0").filter(Boolean)) {
    try {
      const file = await lstat(await contained(project, path));
      push(untracked, { path, status: "未跟踪", preview: file.isFile() && file.size <= maxFile });
    } catch { limited = true; }
  }
  return { staged, unstaged, untracked, limited, head, index };
}

export function desktopGitStatus(project) {
  return workspace(project, async context => {
    const { staged, unstaged, untracked, limited } = await changes(project, context);
    return { kind: "git", branch: context.branch, staged, unstaged, untracked, limited };
  });
}

export function desktopGitDiff(project, section, path) {
  relativePath(path);
  if (!["staged", "unstaged", "untracked"].includes(section)) throw invalid();
  return workspace(project, async context => {
    const snapshot = await changes(project, context);
    const selected = snapshot[section].find(entry => entry.path === path && entry.preview);
    if (!selected) throw new Error("所选文件已变化或无法预览，请刷新。");
    const beforeEntry = section === "staged" ? snapshot.head.get(path) : section === "unstaged" ? snapshot.index.get(path) : null;
    const afterEntry = section === "staged" ? snapshot.index.get(path) : null;
    const before = await readBlob(context, beforeEntry);
    const after = section === "staged" ? await readBlob(context, afterEntry)
      : selected.status === "删除" ? Buffer.alloc(0) : (await bytes(project, path)).content;
    return renderDiff(context, path, before, after);
  });
}

async function readBlob(context, entry) {
  if (!entry) return Buffer.alloc(0);
  const size = Number((await context.git(["cat-file", "-s", entry.oid], 128)).toString());
  if (!Number.isInteger(size) || size < 0 || size > maxFile) throw new Error("Git 文件超出差异预览限制。");
  return context.git(["cat-file", "blob", entry.oid], maxFile);
}

async function renderDiff(context, path, before, after) {
  if (before.includes(0) || after.includes(0)) return { kind: "binary", text: "" };
  const left = join(context.scratch, "before.diff");
  const right = join(context.scratch, "after.diff");
  await Promise.all([writeFile(left, before), writeFile(right, after)]);
  try {
    await exec("/usr/bin/diff", ["-u", "-L", "a/" + path, "-L", "b/" + path, left, right],
      { cwd: dirname(left), env: baseEnv, maxBuffer: 256 * 1024, timeout: 3000 });
    return { kind: "text", text: "文本内容相同。此变更可能只涉及文件模式或空文件。" };
  } catch (error) {
    if (error.code === 1) return { kind: "text", text: error.stdout };
    throw new Error("差异预览超出限制。");
  }
}

async function recentCommits(context) {
  if (!context.revision) return [];
  const data = await context.git(["log", "--first-parent", "-n", "30", "-z", "--format=%H%x00%P%x00%ct%x00%s", "HEAD"], 128 * 1024);
  const parts = data.toString("utf8").split("\0");
  const commits = [];
  for (let i = 0; i + 3 < parts.length; i += 4) {
    const [id, parents, timestamp, title] = parts.slice(i, i + 4);
    const parent = parents.split(" ")[0];
    if (!objectId.test(id) || (parent && !objectId.test(parent))) throw new Error("Git 历史格式不受支持。");
    commits.push({ id, parent, timestamp: Number(timestamp), title: title.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 160) });
  }
  return commits;
}

async function commitFiles(context, id) {
  const commit = (await recentCommits(context)).find(item => item.id === id);
  if (!commit) throw new Error("此提交不在当前仓库的最近历史中。");
  const args = ["diff-tree", "-r", "--raw", "-z", "--no-abbrev", "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv"];
  if (commit.parent) args.push(commit.parent, commit.id);
  else args.push("--root", commit.id);
  const parts = (await context.git(args)).toString("utf8").split("\0");
  const files = [];
  for (let i = 0; i + 1 < parts.length && files.length < maxChanges; i += 2) {
    const match = parts[i].match(/^:(\d{6}) (\d{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AMDT])$/);
    const path = parts[i + 1];
    if (!match) continue;
    try { relativePath(path); } catch { continue; }
    const [, previousMode, nextMode, previous, next, status] = match;
    files.push({ path, status: { A: "新增", M: "修改", D: "删除", T: "类型变化" }[status],
      preview: [previousMode, nextMode].every(mode => /^(000000|100644|100755)$/.test(mode)),
      before: previousMode !== "000000" ? { oid: previous } : null,
      after: nextMode !== "000000" ? { oid: next } : null });
  }
  return { commit, files, limited: parts.length > maxChanges * 2 + 1 };
}

export function desktopGitHistory(project) {
  return workspace(project, async context => ({ kind: "history", commits: await recentCommits(context) }));
}

export function desktopGitCommit(project, id) {
  return workspace(project, async context => {
    const { commit, files, limited } = await commitFiles(context, id);
    return { kind: "commit", commit, limited, files: files.map(({ path, status, preview }) => ({ path, status, preview })) };
  });
}

export function desktopGitCommitDiff(project, id, path) {
  relativePath(path);
  return workspace(project, async context => {
    const { files } = await commitFiles(context, id);
    const entry = files.find(item => item.path === path && item.preview);
    if (!entry) throw new Error("此提交的所选文件无法查看。");
    return renderDiff(context, path, await readBlob(context, entry.before), await readBlob(context, entry.after));
  });
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { desktopGitDiff, desktopGitStatus, desktopGitHistory, desktopGitCommit, desktopGitCommitDiff } from "./desktop-git.mjs";

test("desktop Git shows isolated index, worktree and untracked content without executing repository config", async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "desktop-git-test-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "first");
  await mkdir(project);
  assert.deepEqual(await desktopGitStatus(project), { kind: "not-git" });
  const run = (...args) => execFileSync("/usr/bin/git", args, {
    cwd: project, env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe",
  });
  const file = (name, value) => writeFile(join(project, name), value);
  run("init", "-b", "fixture");
  await file("mixed.txt", "head\n");
  await file("old.txt", "rename\n");
  run("add", "--", "mixed.txt", "old.txt");
  run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  let status = await desktopGitStatus(project);
  assert.equal(status.kind, "git");
  assert.equal(status.branch, "fixture");
  assert.deepEqual(status.staged, []);
  assert.deepEqual(status.unstaged, []);
  assert.deepEqual(status.untracked, []);
  await file("mixed.txt", "staged\n");
  await rename(join(project, "old.txt"), join(project, "new.txt"));
  run("add", "--", "mixed.txt", "old.txt", "new.txt");
  run("config", "filter.fixture.clean", "/usr/bin/touch " + join(dir, "executed"));
  run("config", "diff.external", "/usr/bin/touch " + join(dir, "executed"));
  await file(".gitattributes", "mixed.txt filter=fixture\n");
  await file("mixed.txt", "unstaged\n");
  await file("untracked.txt", "new work\n");
  await writeFile(join(dir, "outside.txt"), "outside private");
  await symlink(join(dir, "outside.txt"), join(project, "link.txt"));
  status = await desktopGitStatus(project);
  assert.deepEqual(status.staged.map(item => item.path).sort(), ["mixed.txt", "new.txt", "old.txt"]);
  assert.deepEqual(status.unstaged.map(item => item.path), ["mixed.txt"]);
  assert.ok(status.untracked.some(item => item.path === "untracked.txt"));
  assert.equal(status.limited, true);
  assert.match((await desktopGitDiff(project, "staged", "mixed.txt")).text, /-head\n\+staged/);
  assert.match((await desktopGitDiff(project, "unstaged", "mixed.txt")).text, /-staged\n\+unstaged/);
  assert.match((await desktopGitDiff(project, "untracked", "untracked.txt")).text, /\+new work/);
  await assert.rejects(desktopGitDiff(project, "untracked", "link.txt"), /无法预览/);
  assert.throws(() => desktopGitDiff(project, "untracked", "../outside.txt"), /授权仓库/);
  assert.throws(() => desktopGitDiff(project, "unstaged", ".git/config"), /授权仓库/);
  assert.throws(() => run("cat-file", "blob", "HEAD:outside.txt"));
  await assert.rejects(access(join(dir, "executed")), { code: "ENOENT" });
});

test("Git commit previews follow the local parent and refuse inaccessible IDs and paths", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-git-history-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("/usr/bin/git", args, {
    cwd: root, env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe",
  });
  git("init", "-b", "fixtures");
  for (const [title, value] of [["Initial", "one"], ["Second", "two"]]) {
    await writeFile(join(root, "notes.txt"), value + "\n");
    git("add", "--", "notes.txt");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", title);
  }
  const { commits } = await desktopGitHistory(root);
  assert.deepEqual(commits.map(item => item.title), ["Second", "Initial"]);
  assert.equal(commits[0].parent, commits[1].id);
  assert.deepEqual((await desktopGitCommit(root, commits[0].id)).files.map(item => item.path), ["notes.txt"]);
  assert.match((await desktopGitCommitDiff(root, commits[0].id, "notes.txt")).text, /-one\n\+two/);
  assert.match((await desktopGitCommitDiff(root, commits[1].id, "notes.txt")).text, /\+one/);
  await assert.rejects(desktopGitCommit(root, "0".repeat(40)), /最近历史/);
  await assert.rejects(desktopGitCommitDiff(root, commits[0].id, "other.txt"), /无法查看/);
});

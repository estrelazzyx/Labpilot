import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import test from "node:test";
import { desktopIndex, ordinarySessionDir } from "./desktop-navigation.mjs";
import { browseDirectories } from "./project-files.mjs";

test("desktop session index keeps the 40 most recently modified conversations, including reopened old files", async t => {
  const storage = await realpath(await mkdtemp(join(tmpdir(), "desktop-sessions-")));
  t.after(() => rm(storage, { recursive: true, force: true }));
  const project = join(storage, "project");
  const directory = ordinarySessionDir(storage, project);
  await mkdir(project);
  await mkdir(directory);
  const names = Array.from({ length: 41 }, (_, index) => String(index).padStart(2, "0") + ".jsonl");
  const start = 1_700_000_000;
  for (const [index, name] of names.entries()) {
    const path = join(directory, name);
    await writeFile(path, JSON.stringify({ type: "session_info", name: "Session " + index }) + "\n");
    await utimes(path, start + index, start + index);
  }
  await utimes(join(directory, names[0]), start + 60, start + 60);
  const [group] = await desktopIndex(storage, new Set([project]), { list: () => [], desktopChats: () => [] });
  assert.equal(group.entries.length, 40);
  assert.equal(group.entries[0].title, "Session 0");
  assert.deepEqual(group.entries.map(entry => entry.session), [names[0], ...names.slice(2).reverse()]);
});

test("lists sorted directories and directory links, excludes files and hidden children", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-browser-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(["folder10", "folder2", ".hidden"].map(name => mkdir(join(root, name))));
  await writeFile(join(root, "file.txt"), "content");
  await symlink(join(root, "folder2"), join(root, "linked"));
  await symlink(join(root, "missing"), join(root, "broken"));
  await symlink(join(root, "file.txt"), join(root, "file-link"));
  const result = await browseDirectories({ path: root });
  assert.equal(result.path, await realpath(root));
  assert.deepEqual(result.entries.map(entry => entry.name), ["folder2", "folder10", "linked"]);
  assert.ok(result.entries.every(entry => entry.path === join(result.path, entry.name)));
  assert.equal((await browseDirectories({ path: join(root, "linked") })).path, await realpath(join(root, "folder2")));
  assert.deepEqual((await browseDirectories({ path: join(root, ".hidden") })).entries, []);
  await assert.rejects(browseDirectories({ path: join(root, "file.txt") }), /not a directory/);
  await assert.rejects(browseDirectories({ path: join(root, "missing") }), /ENOENT/);
});

test("defaults to home and stops at filesystem root", async () => {
  assert.equal((await browseDirectories()).path, await realpath(homedir()));
  const result = await browseDirectories({ path: parse(homedir()).root });
  assert.equal(result.parent, null);
  assert.ok(result.roots.some(root => root.path === homedir()));
});

test("rejects invalid and relative paths without silently browsing home", async () => {
  for (const path of ["", "relative", "~/project", 42, null, "/tmp/\0bad"]) {
    await assert.rejects(browseDirectories({ path }), /absolute path/);
  }
  for (const input of [null, [], "path"]) await assert.rejects(browseDirectories(input), /Invalid directory request/);
});

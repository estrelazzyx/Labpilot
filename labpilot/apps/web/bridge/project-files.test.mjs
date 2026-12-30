import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import test from "node:test";
import { browseDirectories } from "./project-files.mjs";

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

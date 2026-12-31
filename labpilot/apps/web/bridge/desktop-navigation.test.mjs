import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkedDesktopView, desktopIndex, ordinarySessionDir } from "./desktop-navigation.mjs";

test("desktop index keeps the restored dialogue visible only in its own project without changing recency", async t => {
  const storage = await realpath(await mkdtemp(join(tmpdir(), "desktop-history-")));
  t.after(() => rm(storage, { recursive: true, force: true }));
  const projects = ["A", "B"].map(name => join(storage, name));
  const registry = new Set(projects);
  const store = { list: () => [], desktopChats: () => [] };
  const names = Array.from({ length: 42 }, (_, i) => String(i).padStart(2, "0") + ".jsonl");
  for (const project of projects) {
    await mkdir(project);
    const directory = ordinarySessionDir(storage, project);
    await mkdir(directory);
    for (const [i, name] of names.entries()) {
      const path = join(directory, name);
      await writeFile(path, JSON.stringify({ type: "session_info", name: "Session " + i }) + "\n");
      await utimes(path, 1_700_000_000 + i, 1_700_000_000 + i);
    }
  }
  const active = await checkedDesktopView(storage, registry, store, { kind: "session", project: projects[0], session: names[0] });
  const [first, second] = await desktopIndex(storage, registry, store, active);
  const latest = names.slice(-40).reverse();
  const sessions = group => group.entries.map(entry => entry.session);
  assert.deepEqual(sessions(first), [...latest.slice(0, 39), active.session]);
  assert.equal(first.entries.at(-1).title, "Session 0");
  assert.equal(first.entries.at(-1).modified, 1_700_000_000_000);
  assert.deepEqual(sessions(second), latest);

  const inRange = { ...active, session: names[7] };
  const draft = { kind: "draft", project: active.project };
  for (const view of [inRange, draft]) {
    const [group] = await desktopIndex(storage, registry, store, view);
    assert.deepEqual(sessions(group), latest);
  }

  // A previously validated view must not bypass the normal file checks on refresh.
  const path = join(ordinarySessionDir(storage, active.project), active.session);
  await rm(path);
  await symlink(join(ordinarySessionDir(storage, projects[1]), active.session), path);
  const [stale] = await desktopIndex(storage, registry, store, active);
  assert.deepEqual(sessions(stale), latest);
});
